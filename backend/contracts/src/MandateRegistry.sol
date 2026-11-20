// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";

import {IMandateRegistry} from "./interfaces/IMandateRegistry.sol";
import {IPositionVault, IPositionVaultFactory} from "./interfaces/IPositionVault.sol";

/// @title MandateRegistry
/// @notice Stores one LP's constraints per PositionVault and answers the coordinator's eligibility
///         questions: is this range allowed, is this version still current, can a round open.
/// @dev The registry is a rulebook, not a custody contract. It never moves tokens and never calls
///      PositionManager. Every rule the coordinator must recheck in-transaction is available as a
///      view here; the hook reads only the vault's execution context.
///
///      Binding: a mandate can only be created for a vault deployed by the RebalanceX factory, by
///      the vault's own LP, and its id is the vault's immutable mandate id. That makes the mapping
///      one-to-one with custody, so a mandate can never describe a position the LP does not own.
contract MandateRegistry is IMandateRegistry {
    error Unauthorized();
    error InvalidMandate();
    error MandateAlreadyExists(bytes32 mandateId);
    error MandateNotFound(bytes32 mandateId);
    error MandateInactive(bytes32 mandateId);
    error MandateAlreadyClosed(bytes32 mandateId);
    error NoChange();
    error VaultExecutionActive(address vault);
    error InvalidVault(address vault);
    error TickSpacingMismatch(int24 tickSpacing);

    event MandateCreated(bytes32 indexed mandateId, address indexed owner, address vault, bytes32 poolId);
    event MandateUpdated(bytes32 indexed mandateId, uint32 version);
    event MandatePaused(bytes32 indexed mandateId);
    event MandateResumed(bytes32 indexed mandateId);
    event MandateClosed(bytes32 indexed mandateId);
    event ExecutionRecorded(bytes32 indexed mandateId, uint64 executedAt);

    /// @dev Width / drift ceilings are bounded by the addressable tick range.
    uint256 private constant MAX_WIDTH = uint256(int256(TickMath.MAX_TICK) - int256(TickMath.MIN_TICK));
    uint256 private constant MAX_DEVIATION = 500_000;
    uint16 private constant MAX_SLIPPAGE_BPS = 10_000;
    /// @dev Must match RebalanceCoordinator.WEIGHT_SCALE / MAX_WEIGHT; the coordinator revalidates.
    uint32 private constant WEIGHT_SCALE = 1_000_000;
    uint32 private constant MAX_WEIGHT = 800_000;

    IPositionVaultFactory public immutable FACTORY;

    mapping(bytes32 => Mandate) private _mandates;
    mapping(address => bytes32) private _vaultMandate;

    constructor(address factory) {
        if (factory == address(0)) revert InvalidVault(address(0));
        FACTORY = IPositionVaultFactory(factory);
    }

    // ------------------------------------------------------------------ creation

    /// @notice Create the mandate for `vault`. Only the vault's LP may call it.
    /// @dev poolId, tick spacing and mandate id are read from the vault, so the stored mandate cannot
    ///      disagree with the custody contract.
    function createMandate(address vault, MandateParams calldata params) external returns (bytes32 mandateId) {
        if (vault == address(0) || !FACTORY.isRegisteredVault(vault)) revert InvalidVault(vault);

        IPositionVault positionVault = IPositionVault(vault);
        if (msg.sender != positionVault.owner()) revert Unauthorized();
        if (_vaultMandate[vault] != bytes32(0)) revert MandateAlreadyExists(positionVault.mandateId());

        mandateId = positionVault.mandateId();
        _validateParams(params, positionVault.poolKey().tickSpacing);

        Mandate storage mandate = _mandates[mandateId];
        mandate.mandateId = mandateId;
        mandate.owner = msg.sender;
        mandate.vault = vault;
        mandate.poolId = PoolId.unwrap(positionVault.poolId());
        mandate.tickSpacing = positionVault.poolKey().tickSpacing;
        _writeParams(mandate, params);
        mandate.version = 1;
        mandate.status = MandateStatus.Active;
        mandate.createdAt = uint64(block.timestamp);
        mandate.updatedAt = uint64(block.timestamp);

        _vaultMandate[vault] = mandateId;

        emit MandateCreated(mandateId, msg.sender, vault, mandate.poolId);
    }

    // ------------------------------------------------------------------ LP controls

    /// @notice Replace the mandate's constraints. Material changes increment the version, which
    ///         invalidates every proposal bound to the previous one.
    function updateMandate(bytes32 mandateId, MandateParams calldata params) external {
        Mandate storage mandate = _requireOwner(mandateId);
        if (mandate.status == MandateStatus.Closed) revert MandateAlreadyClosed(mandateId);
        _requireIdleVault(mandate.vault);

        _validateParams(params, mandate.tickSpacing);
        if (_isSameParams(mandate, params)) revert NoChange();

        _writeParams(mandate, params);
        mandate.version += 1;
        mandate.updatedAt = uint64(block.timestamp);

        emit MandateUpdated(mandateId, mandate.version);
    }

    /// @notice Stop new rounds and new proposals. Does not move funds and does not block LP exit.
    function pauseMandate(bytes32 mandateId) external {
        Mandate storage mandate = _requireOwner(mandateId);
        if (mandate.status != MandateStatus.Active) revert MandateInactive(mandateId);
        _requireIdleVault(mandate.vault);

        mandate.status = MandateStatus.Paused;
        mandate.updatedAt = uint64(block.timestamp);
        emit MandatePaused(mandateId);
    }

    function resumeMandate(bytes32 mandateId) external {
        Mandate storage mandate = _requireOwner(mandateId);
        if (mandate.status != MandateStatus.Paused) revert MandateInactive(mandateId);
        _requireIdleVault(mandate.vault);

        mandate.status = MandateStatus.Active;
        mandate.updatedAt = uint64(block.timestamp);
        emit MandateResumed(mandateId);
    }

    /// @notice Terminate the mandate. Closed is terminal: no resume, no new rounds, no updates.
    /// @dev The LP can still exit the vault after closing, because the exit path never consults the
    ///      mandate.
    function closeMandate(bytes32 mandateId) external {
        Mandate storage mandate = _requireOwner(mandateId);
        if (mandate.status == MandateStatus.Closed) revert MandateAlreadyClosed(mandateId);
        _requireIdleVault(mandate.vault);

        mandate.status = MandateStatus.Closed;
        mandate.updatedAt = uint64(block.timestamp);
        emit MandateClosed(mandateId);
    }

    /// @notice Record a successful execution so the cooldown can be enforced onchain.
    /// @dev Only the vault's coordinator can report an execution.
    function recordExecution(bytes32 mandateId) external {
        Mandate storage mandate = _requireMandate(mandateId);
        if (msg.sender != IPositionVault(mandate.vault).coordinator()) revert Unauthorized();
        if (mandate.status != MandateStatus.Active) revert MandateInactive(mandateId);

        mandate.lastExecutedAt = uint64(block.timestamp);
        emit ExecutionRecorded(mandateId, uint64(block.timestamp));
    }

    // ------------------------------------------------------------------ reads

    function getMandate(bytes32 mandateId) external view returns (Mandate memory) {
        return _requireMandateView(mandateId);
    }

    /// @notice Mandate id owned by a vault, zero when none exists.
    function mandateForVault(address vault) external view returns (bytes32) {
        return _vaultMandate[vault];
    }

    /// @notice Whether a range fits the mandate at the round's reference tick.
    /// @dev Returns false for paused, closed and unknown mandates, misaligned ticks, out-of-bounds
    ///      ticks, widths outside [minWidth, maxWidth] and centres beyond maxCenterDeviation.
    function isRangeAllowed(bytes32 mandateId, int24 referenceTick, int24 tickLower, int24 tickUpper)
        public
        view
        returns (bool)
    {
        Mandate storage mandate = _mandates[mandateId];
        if (mandate.status != MandateStatus.Active) return false;
        return _rangeAllowed(mandate, referenceTick, tickLower, tickUpper);
    }

    /// @notice Whether a vault's first range fits the mandate's static rules.
    /// @dev Bounds, spacing and width only; centre deviation and containment need a round reference
    ///      tick and are enforced on proposals instead.
    function isInitialRangeAllowed(bytes32 mandateId, int24 tickLower, int24 tickUpper) public view returns (bool) {
        Mandate storage mandate = _mandates[mandateId];
        if (mandate.status != MandateStatus.Active) return false;
        if (tickLower >= tickUpper) return false;
        if (tickLower < TickMath.MIN_TICK || tickUpper > TickMath.MAX_TICK) return false;

        int24 spacing = mandate.tickSpacing;
        if (tickLower % spacing != 0 || tickUpper % spacing != 0) return false;

        int256 width = int256(tickUpper) - int256(tickLower);
        return width >= int256(uint256(mandate.minWidth)) && width <= int256(uint256(mandate.maxWidth));
    }

    /// @notice Whether a proposal bound to `version` may still execute.
    /// @dev Material updates and the initial creation are the only writers of `version`, so a stale
    ///      proposal is rejected here without the coordinator storing version history.
    function isVersionCurrent(bytes32 mandateId, uint32 version) public view returns (bool) {
        Mandate storage mandate = _mandates[mandateId];
        return mandate.status == MandateStatus.Active && mandate.version == version && version != 0;
    }

    /// @notice Whether a new round may be opened: active mandate and no in-flight vault execution.
    function canOpenRound(bytes32 mandateId) public view returns (bool) {
        Mandate storage mandate = _mandates[mandateId];
        if (mandate.status != MandateStatus.Active) return false;
        return IPositionVault(mandate.vault).activeExecutionId() == bytes32(0);
    }

    /// @notice Whether the mandate's cooldown is still running.
    function isCooldownActive(bytes32 mandateId) public view returns (bool) {
        Mandate storage mandate = _mandates[mandateId];
        if (mandate.lastExecutedAt == 0 || mandate.cooldownSeconds == 0) return false;
        return block.timestamp < uint256(mandate.lastExecutedAt) + mandate.cooldownSeconds;
    }

    /// @notice Absolute deadline for proposals submitted to a round opened at `openedAt`.
    function proposalDeadline(bytes32 mandateId, uint64 openedAt) public view returns (uint64) {
        return openedAt + _mandates[mandateId].proposalWindowSeconds;
    }

    /// @notice Whether a round opened at `openedAt` still accepts proposals.
    function isProposalWindowOpen(bytes32 mandateId, uint64 openedAt) public view returns (bool) {
        Mandate storage mandate = _mandates[mandateId];
        if (mandate.status != MandateStatus.Active) return false;
        return block.timestamp <= uint256(openedAt) + mandate.proposalWindowSeconds;
    }

    // ------------------------------------------------------------------ internals

    function _requireMandate(bytes32 mandateId) private view returns (Mandate storage mandate) {
        mandate = _mandates[mandateId];
        if (mandate.owner == address(0)) revert MandateNotFound(mandateId);
    }

    function _requireMandateView(bytes32 mandateId) private view returns (Mandate memory mandate) {
        mandate = _mandates[mandateId];
        if (mandate.owner == address(0)) revert MandateNotFound(mandateId);
    }

    function _requireOwner(bytes32 mandateId) private view returns (Mandate storage mandate) {
        mandate = _requireMandate(mandateId);
        if (msg.sender != mandate.owner) revert Unauthorized();
    }

    function _requireIdleVault(address vault) private view {
        if (IPositionVault(vault).activeExecutionId() != bytes32(0)) revert VaultExecutionActive(vault);
    }

    function _validateParams(MandateParams calldata params, int24 tickSpacing) private pure {
        if (tickSpacing <= 0) revert TickSpacingMismatch(tickSpacing);
        if (params.minWidth == 0 || params.maxWidth == 0) revert InvalidMandate();
        if (params.minWidth > params.maxWidth) revert InvalidMandate();
        if (params.targetWidth < params.minWidth || params.targetWidth > params.maxWidth) revert InvalidMandate();
        if (params.maxWidth > MAX_WIDTH) revert InvalidMandate();
        if (params.maxCenterDeviation > MAX_DEVIATION) revert InvalidMandate();
        if (params.maxTickDrift > MAX_WIDTH) revert InvalidMandate();
        if (params.maxSlippageBps > MAX_SLIPPAGE_BPS) revert InvalidMandate();
        if (params.maxAmount0 == 0 && params.maxAmount1 == 0) revert InvalidMandate();
        if (params.proposalWindowSeconds == 0) revert InvalidMandate();
        if (params.widthWeight > MAX_WEIGHT || params.centerWeight > MAX_WEIGHT || params.rewardWeight > MAX_WEIGHT) {
            revert InvalidMandate();
        }
        if (uint256(params.widthWeight) + params.centerWeight + params.rewardWeight != WEIGHT_SCALE) {
            revert InvalidMandate();
        }
    }

    function _rangeAllowed(Mandate storage mandate, int24 referenceTick, int24 tickLower, int24 tickUpper)
        private
        view
        returns (bool)
    {
        if (tickLower >= tickUpper) return false;
        if (tickLower < TickMath.MIN_TICK || tickUpper > TickMath.MAX_TICK) return false;

        int24 spacing = mandate.tickSpacing;
        if (tickLower % spacing != 0 || tickUpper % spacing != 0) return false;

        int256 width = int256(tickUpper) - int256(tickLower);
        if (width < int256(uint256(mandate.minWidth)) || width > int256(uint256(mandate.maxWidth))) return false;

        int256 center = (int256(tickLower) + int256(tickUpper)) / 2;
        int256 deviation = center - int256(referenceTick);
        if (deviation < 0) deviation = -deviation;
        if (deviation > int256(uint256(mandate.maxCenterDeviation))) return false;

        return true;
    }

    function _writeParams(Mandate storage mandate, MandateParams calldata params) private {
        mandate.requireTickContainment = params.requireTickContainment;
        mandate.targetWidth = params.targetWidth;
        mandate.minWidth = params.minWidth;
        mandate.maxWidth = params.maxWidth;
        mandate.maxCenterDeviation = params.maxCenterDeviation;
        mandate.triggerBufferTicks = params.triggerBufferTicks;
        mandate.maxTickDrift = params.maxTickDrift;
        mandate.maxSlippageBps = params.maxSlippageBps;
        mandate.maxAmount0 = params.maxAmount0;
        mandate.maxAmount1 = params.maxAmount1;
        mandate.maxKeeperReward = params.maxKeeperReward;
        mandate.cooldownSeconds = params.cooldownSeconds;
        mandate.proposalWindowSeconds = params.proposalWindowSeconds;
        mandate.widthWeight = params.widthWeight;
        mandate.centerWeight = params.centerWeight;
        mandate.rewardWeight = params.rewardWeight;
    }

    function _isSameParams(Mandate storage mandate, MandateParams calldata params) private view returns (bool) {
        return mandate.requireTickContainment == params.requireTickContainment
            && mandate.targetWidth == params.targetWidth && mandate.minWidth == params.minWidth
            && mandate.maxWidth == params.maxWidth && mandate.maxCenterDeviation == params.maxCenterDeviation
            && mandate.triggerBufferTicks == params.triggerBufferTicks && mandate.maxTickDrift == params.maxTickDrift
            && mandate.maxSlippageBps == params.maxSlippageBps && mandate.maxAmount0 == params.maxAmount0
            && mandate.maxAmount1 == params.maxAmount1 && mandate.maxKeeperReward == params.maxKeeperReward
            && mandate.cooldownSeconds == params.cooldownSeconds
            && mandate.proposalWindowSeconds == params.proposalWindowSeconds
            && mandate.widthWeight == params.widthWeight && mandate.centerWeight == params.centerWeight
            && mandate.rewardWeight == params.rewardWeight;
    }
}
