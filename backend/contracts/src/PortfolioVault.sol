// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";

import {IPortfolioVault} from "./interfaces/IPortfolioVault.sol";
import {IPortfolioRegistry} from "./interfaces/IPortfolioRegistry.sol";
import {IPositionVault, IPositionVaultFactory} from "./interfaces/IPositionVault.sol";
import {PortfolioAuthorizationRegistry} from "./PortfolioAuthorizationRegistry.sol";
import {PortfolioTypes} from "./portfolio/PortfolioTypes.sol";
import {LiquidityAction, LiquidityOperation} from "./interfaces/IRebalanceXAuthorization.sol";

/// @dev Minimal PositionManager surface used by custody.
interface IPositionManagerPortfolioCalls {
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;
    function nextTokenId() external view returns (uint256);
    function ownerOf(uint256 tokenId) external view returns (address);
}

/// @dev Minimal Permit2 allowance surface.
interface IAllowanceTransferPortfolio {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}

/// @dev Minimal ERC20 surface with checked return semantics.
interface IERC20Portfolio {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title PortfolioVault
/// @notice V2 Phase 1 custody: one LP-owned contract that holds N single-pool PositionManager NFTs and
///         executes their liquidity actions as one batch.
/// @dev Deliberate boundaries:
///      - The LP owns the vault; the vault owns every NFT; the only outbound ERC20 path is
///        `withdraw` to the owner after `Closed`.
///      - The vault never takes a recipient, target or calldata from a caller: it calls exactly the
///        configured PositionManager with actions it builds itself.
///      - Every liquidity modification runs inside a single-use execution context in
///        `PortfolioAuthorizationRegistry`, which the hook consults.
///      - Portfolio rounds, scoring and keeper execution are Phase 2; `executePlan` reverts
///        `NotImplemented` until the coordinator exists.
contract PortfolioVault is IPortfolioVault {
    using PoolIdLibrary for PoolKey;

    /// @dev Four positions is the gas-measured cap (four mints ≈ 865k, ADR-0001 §10).
    uint8 public constant MAX_POSITIONS = 4;
    uint64 public constant MAX_DEADLINE_WINDOW = 30 minutes;
    uint16 private constant MAX_WEIGHT_BPS = 10_000;

    address public override owner;
    bytes32 public override portfolioId;
    bytes32 public override mandateId;
    address public override authorizationRegistry;
    address public override childVaultFactory;
    address public positionManager;
    address public permit2;

    IPortfolioRegistry private _registry;
    bool private _initialized;

    PortfolioTypes.Status private _status;
    uint32 private _version;
    uint64 private _createdAt;
    uint32 private _membershipVersion;
    bytes32 private _membershipHash;
    uint256 private _activeRoundId;
    address private _coordinator;

    PortfolioTypes.Position[] private _positions;
    address[] private _childVaults;
    mapping(address => bool) private _isChildVault;
    PortfolioTypes.Allocation private _allocation;
    PortfolioTypes.RiskBudget private _riskBudget;
    PortfolioTypes.Competition private _competition;

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyCoordinator() {
        if (_coordinator == address(0) || msg.sender != _coordinator) revert Unauthorized();
        _;
    }

    modifier idle() {
        if (_activeRoundId != 0) revert MembershipLocked();
        if (_status != PortfolioTypes.Status.Active && _status != PortfolioTypes.Status.Paused) revert InvalidStatus();
        _;
    }

    /// @dev The deployed implementation is locked: a clone runs `initialize` instead.
    constructor() {
        _initialized = true;
    }

    /// @notice Initialize a factory clone exactly once.
    /// @dev Callable only by the registry's factory, so a clone cannot be claimed after creation.
    function initialize(
        address owner_,
        address registry_,
        bytes32 mandateId_,
        bytes32 portfolioId_,
        address childVaultFactory_
    ) external {
        if (_initialized) revert Unauthorized();
        if (owner_ == address(0) || registry_ == address(0) || childVaultFactory_ == address(0)) revert Unauthorized();
        if (mandateId_ == bytes32(0) || portfolioId_ == bytes32(0)) revert InvalidStatus();
        if (msg.sender != IPortfolioRegistry(registry_).factory()) revert Unauthorized();
        _initialized = true;

        owner = owner_;
        portfolioId = portfolioId_;
        mandateId = mandateId_;
        authorizationRegistry = registry_;
        childVaultFactory = childVaultFactory_;
        _registry = IPortfolioRegistry(registry_);
        positionManager = _registry.positionManager();
        permit2 = _registry.permit2();
        if (positionManager == address(0) || permit2 == address(0)) revert PositionManagerNotSet();

        _status = PortfolioTypes.Status.Active;
        _version = 1;
        _createdAt = uint64(block.timestamp);
        _membershipVersion = 1;

        _riskBudget = PortfolioTypes.RiskBudget({
            maxAmount0PerPosition: type(uint128).max,
            maxAmount1PerPosition: type(uint128).max,
            maxPortfolioAmount0: type(uint256).max,
            maxPortfolioAmount1: type(uint256).max,
            maxTurnoverBps: MAX_WEIGHT_BPS,
            maxWeightDeviationBps: MAX_WEIGHT_BPS,
            maxPositions: MAX_POSITIONS
        });
        _competition = PortfolioTypes.Competition({
            proposalWindowSeconds: 45,
            cooldownSeconds: 60,
            widthWeight: 250_000,
            centerWeight: 250_000,
            rewardWeight: 500_000,
            maxKeeperReward: 1 ether
        });

        emit PortfolioStatusChanged(portfolioId, PortfolioTypes.Status.Active);
    }

    // ------------------------------------------------------------------ identity views

    function status() external view override returns (PortfolioTypes.Status) {
        return _status;
    }

    function version() external view override returns (uint32) {
        return _version;
    }

    function createdAt() external view override returns (uint64) {
        return _createdAt;
    }

    function activeRoundId() external view override returns (uint256) {
        return _activeRoundId;
    }

    function competition() external view override returns (PortfolioTypes.Competition memory) {
        return _competition;
    }

    function portfolioView() external view override returns (PortfolioTypes.PortfolioView memory view_) {
        view_ = PortfolioTypes.PortfolioView({
            portfolioId: portfolioId,
            owner: owner,
            mandateId: mandateId,
            status: _status,
            version: _version,
            membershipVersion: _membershipVersion,
            membershipHash: _membershipHash,
            createdAt: _createdAt,
            updatedAt: uint64(block.timestamp),
            activeRoundId: _activeRoundId,
            positionCount: uint8(_positions.length)
        });
    }

    // ------------------------------------------------------------------ membership views

    function positionCount() external view override returns (uint8) {
        return uint8(_positions.length);
    }

    function positionAt(uint8 slot) external view override returns (PortfolioTypes.Position memory) {
        if (slot >= _positions.length) revert InvalidPosition(slot);
        return _positions[slot];
    }

    function positions() external view override returns (PortfolioTypes.Position[] memory) {
        return _positions;
    }

    function membershipHash() external view override returns (bytes32) {
        return _membershipHash;
    }

    function membershipVersion() external view override returns (uint32) {
        return _membershipVersion;
    }

    function computeMembershipHash() public view override returns (bytes32) {
        uint256 count = _positions.length;
        bytes32[] memory poolIds = new bytes32[](count);
        uint256[] memory tokenIds = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            poolIds[i] = PoolId.unwrap(_positions[i].poolId);
            tokenIds[i] = _positions[i].tokenId;
        }
        return keccak256(abi.encode(poolIds, tokenIds, _childVaults));
    }

    // ------------------------------------------------------------------ child-vault membership

    function childVaultCount() external view override returns (uint8) {
        return uint8(_childVaults.length);
    }

    function childVaultAt(uint8 index) external view override returns (address) {
        if (index >= _childVaults.length) revert InvalidPosition(index);
        return _childVaults[index];
    }

    function childVaults() external view override returns (address[] memory) {
        return _childVaults;
    }

    function isChildVault(address vault) external view override returns (bool) {
        return _isChildVault[vault];
    }

    /// @notice Add a registered, active, owner-matching, pair-compatible child vault.
    /// @dev The portfolio gains a coordination relationship only: custody and transfer rights stay
    ///      with the child vault's LP. Cross-owner and duplicate membership are rejected.
    function addChildVault(address childVault) external override onlyOwner {
        if (_status != PortfolioTypes.Status.Active) revert InvalidStatus();
        if (_activeRoundId != 0) revert MembershipLocked();
        uint256 count = _childVaults.length;
        if (count >= _riskBudget.maxPositions) revert ChildVaultLimitReached(_riskBudget.maxPositions);
        if (childVault == address(0)) revert ChildVaultNotRegistered(childVault);
        if (_isChildVault[childVault]) revert ChildVaultAlreadyMember(childVault);
        if (!IPositionVaultFactory(childVaultFactory).isRegisteredVault(childVault)) {
            revert ChildVaultNotRegistered(childVault);
        }
        if (IPositionVault(childVault).owner() != owner) revert ChildVaultNotOwned(childVault, owner);
        if (IPositionVault(childVault).status() != IPositionVault.Status.Active) {
            revert ChildVaultNotActive(childVault);
        }

        (address pair0, address pair1) = tokenPair();
        if (pair0 != address(0)) {
            PoolKey memory key = IPositionVault(childVault).poolKey();
            if (Currency.unwrap(key.currency0) != pair0 || Currency.unwrap(key.currency1) != pair1) {
                revert ChildVaultPairMismatch(childVault);
            }
        }

        _childVaults.push(childVault);
        _isChildVault[childVault] = true;
        _membershipVersion += 1;
        _membershipHash = computeMembershipHash();
        emit ChildVaultAdded(portfolioId, childVault, uint8(count));
    }

    /// @notice Remove a child vault. Custody stays with that vault; only the relationship changes.
    function removeChildVault(address childVault) external override onlyOwner {
        if (_status != PortfolioTypes.Status.Active) revert InvalidStatus();
        if (_activeRoundId != 0) revert MembershipLocked();
        if (!_isChildVault[childVault]) revert ChildVaultNotMember(childVault);

        uint256 last = _childVaults.length - 1;
        uint256 index;
        for (uint256 i; i <= last; ++i) {
            if (_childVaults[i] == childVault) {
                index = i;
                break;
            }
        }
        if (index != last) _childVaults[index] = _childVaults[last];
        _childVaults.pop();
        _isChildVault[childVault] = false;
        _membershipVersion += 1;
        _membershipHash = computeMembershipHash();
        emit ChildVaultRemoved(portfolioId, childVault, uint8(index));
    }

    /// @notice The portfolio's canonical token pair, from its first position or first child vault.
    function tokenPair() public view override returns (address currency0, address currency1) {
        if (_positions.length > 0) {
            return (_positions[0].currency0, _positions[0].currency1);
        }
        if (_childVaults.length > 0) {
            PoolKey memory key = IPositionVault(_childVaults[0]).poolKey();
            return (Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        }
        return (address(0), address(0));
    }

    // ------------------------------------------------------------------ allocation / budgets

    function allocation() external view override returns (PortfolioTypes.Allocation memory) {
        return _allocation;
    }

    function targetWeightBps(uint8 slot) external view override returns (uint16) {
        if (slot >= _allocation.targetWeightBps.length) return 0;
        return _allocation.targetWeightBps[slot];
    }

    function riskBudget() external view override returns (PortfolioTypes.RiskBudget memory) {
        return _riskBudget;
    }

    function setAllocation(uint16[] calldata targetWeightBps_, uint16 maxWeightDeviationBps_)
        external
        override
        onlyOwner
        idle
    {
        if (targetWeightBps_.length != _positions.length) {
            revert AllocationLengthMismatch(_positions.length, targetWeightBps_.length);
        }
        if (maxWeightDeviationBps_ > MAX_WEIGHT_BPS) revert InvalidAllocation();
        uint256 sum;
        for (uint256 i; i < targetWeightBps_.length; ++i) {
            sum += targetWeightBps_[i];
        }
        if (sum != MAX_WEIGHT_BPS) revert InvalidAllocation();

        _allocation.targetWeightBps = targetWeightBps_;
        _allocation.maxWeightDeviationBps = maxWeightDeviationBps_;
        _allocation.updatedAt = uint32(block.timestamp);
        _version += 1;

        emit AllocationUpdated(portfolioId, targetWeightBps_, maxWeightDeviationBps_);
    }

    function setRiskBudget(PortfolioTypes.RiskBudget calldata budget) external override onlyOwner idle {
        if (budget.maxPositions == 0 || budget.maxPositions > _registry.maxPositions()) revert InvalidRiskBudget();
        if (budget.maxWeightDeviationBps > MAX_WEIGHT_BPS || budget.maxTurnoverBps > MAX_WEIGHT_BPS) {
            revert InvalidRiskBudget();
        }
        if (
            budget.maxAmount0PerPosition == 0 || budget.maxAmount1PerPosition == 0 || budget.maxPortfolioAmount0 == 0
                || budget.maxPortfolioAmount1 == 0
        ) revert InvalidRiskBudget();

        _riskBudget = budget;
        _version += 1;
        emit RiskBudgetUpdated(portfolioId, budget);
    }

    function setCompetition(PortfolioTypes.Competition calldata competition_) external override onlyOwner idle {
        uint256 weightSum = uint256(competition_.widthWeight) + competition_.centerWeight + competition_.rewardWeight;
        if (weightSum != 1_000_000) revert InvalidCompetition();
        if (competition_.proposalWindowSeconds == 0) revert InvalidCompetition();
        if (
            competition_.widthWeight > 800_000 || competition_.centerWeight > 800_000
                || competition_.rewardWeight > 800_000
        ) revert InvalidCompetition();
        _competition = competition_;
        _version += 1;
        emit CompetitionUpdated(portfolioId, competition_);
    }

    function setCoordinator(address coordinator_) external override onlyOwner idle {
        if (_coordinator != address(0) || coordinator_ == address(0)) revert Unauthorized();
        _coordinator = coordinator_;
        emit CoordinatorUpdated(portfolioId, coordinator_);
    }

    // ------------------------------------------------------------------ custody

    function deposit(address currency, uint256 amount) external override onlyOwner {
        if (_status != PortfolioTypes.Status.Active && _status != PortfolioTypes.Status.Paused) revert InvalidStatus();
        if (currency == address(0) || amount == 0) revert UnsupportedCurrency(currency);
        _safeTransferFrom(currency, owner, address(this), amount);
        emit Deposited(portfolioId, currency, amount);
    }

    function withdraw(address currency, uint256 amount) external override onlyOwner {
        if (_status != PortfolioTypes.Status.Closed) revert InvalidStatus();
        if (currency == address(0) || amount == 0) revert UnsupportedCurrency(currency);
        _safeTransfer(currency, owner, amount);
        emit Withdrawn(portfolioId, currency, amount);
    }

    /// @notice Mint one position per entry in a single PositionManager batch.
    /// @dev The batch is one liquidity execution: every leg is declared to the authorization
    ///      registry before the call and the context is closed afterwards, so hook approvals cannot be
    ///      replayed.
    function addPositions(PortfolioTypes.MintRequest calldata request, uint64 deadline)
        external
        override
        onlyOwner
        idle
        returns (uint256[] memory tokenIds)
    {
        if (_status != PortfolioTypes.Status.Active) revert InvalidStatus();
        uint256 count = request.keys.length;
        if (count == 0 || count > MAX_POSITIONS) revert PositionLimitReached(MAX_POSITIONS);
        if (_positions.length + count > _riskBudget.maxPositions) {
            revert PositionLimitReached(_riskBudget.maxPositions);
        }
        if (
            request.tickLower.length != count || request.tickUpper.length != count || request.liquidity.length != count
                || request.amount0Max.length != count || request.amount1Max.length != count
        ) revert LengthMismatch();
        if (deadline > block.timestamp + MAX_DEADLINE_WINDOW) revert DeadlineTooLong();

        bytes32 executionId = _openInitialMint(request);
        uint256 firstTokenId = IPositionManagerPortfolioCalls(positionManager).nextTokenId();
        _executeMintBatch(request, executionId, deadline);
        tokenIds = _recordPositions(request, firstTokenId);

        PortfolioAuthorizationRegistry(authorizationRegistry).closeExecution();
        _membershipVersion += 1;
        _membershipHash = computeMembershipHash();
        emit ExecutionClosed(portfolioId, executionId);
    }

    /// @dev Every position in a portfolio must be the same token pair, in canonical v4 order. The
    ///      pair comes from the first existing position or child vault, so later batches can never
    ///      silently mix pairs; an empty portfolio takes the pair from its first requested key.
    ///      Pools must also still use the registered hook and be supported.
    function _openInitialMint(PortfolioTypes.MintRequest calldata request) private returns (bytes32 executionId) {
        uint256 count = request.keys.length;
        (address pair0, address pair1) = tokenPair();
        bool pairKnown = pair0 != address(0);
        address expectedHook = _registry.hook();
        PortfolioTypes.Leg[] memory legs = new PortfolioTypes.Leg[](count);
        for (uint256 i; i < count; ++i) {
            PoolKey calldata key = request.keys[i];
            address currency0 = Currency.unwrap(key.currency0);
            address currency1 = Currency.unwrap(key.currency1);
            if (currency0 == address(0) || currency1 == address(0) || currency0 >= currency1) {
                revert InvalidPoolKey(uint8(i));
            }
            if (pairKnown) {
                if (currency0 != pair0 || currency1 != pair1) revert TokenPairMismatch(uint8(i));
            } else {
                pair0 = currency0;
                pair1 = currency1;
                pairKnown = true;
            }
            if (address(key.hooks) != expectedHook) revert UnsupportedHook(address(key.hooks));
            PoolId poolId = key.toId();
            if (!_registry.isSupportedPool(poolId)) revert PoolNotSupported(PoolId.unwrap(poolId));
            if (request.tickLower[i] >= request.tickUpper[i]) revert InvalidPosition(uint8(i));
            if (request.liquidity[i] == 0) revert InvalidPosition(uint8(i));
            _approveCurrency(currency0);
            _approveCurrency(currency1);
            legs[i] = PortfolioTypes.Leg({
                poolId: poolId,
                tickLower: request.tickLower[i],
                tickUpper: request.tickUpper[i],
                liquidityDelta: int256(uint256(request.liquidity[i]))
            });
        }
        executionId =
            PortfolioAuthorizationRegistry(authorizationRegistry).openExecution(LiquidityAction.InitialMint, legs);
    }

    function _executeMintBatch(PortfolioTypes.MintRequest calldata request, bytes32 executionId, uint64 deadline)
        private
    {
        uint256 count = request.keys.length;
        bytes memory hookData = abi.encode(address(this), executionId, uint8(LiquidityAction.InitialMint));
        bytes memory actions;
        bytes[] memory params = new bytes[](count * 3);
        for (uint256 i; i < count; ++i) {
            actions = abi.encodePacked(actions, uint8(0x02)); // MINT_POSITION
        }
        for (uint256 i; i < count; ++i) {
            actions = abi.encodePacked(actions, uint8(0x12), uint8(0x12)); // CLOSE_CURRENCY per currency
        }
        uint256 cursor;
        for (uint256 i; i < count; ++i) {
            params[cursor++] = abi.encode(
                request.keys[i],
                request.tickLower[i],
                request.tickUpper[i],
                uint256(request.liquidity[i]),
                request.amount0Max[i],
                request.amount1Max[i],
                address(this),
                hookData
            );
        }
        for (uint256 i; i < count; ++i) {
            params[cursor++] = abi.encode(request.keys[i].currency0);
            params[cursor++] = abi.encode(request.keys[i].currency1);
        }
        IPositionManagerPortfolioCalls(positionManager).modifyLiquidities(abi.encode(actions, params), deadline);
    }

    function _recordPositions(PortfolioTypes.MintRequest calldata request, uint256 firstTokenId)
        private
        returns (uint256[] memory tokenIds)
    {
        uint256 count = request.keys.length;
        uint256 firstIndex = _positions.length;
        tokenIds = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            uint256 tokenId = firstTokenId + i;
            if (IPositionManagerPortfolioCalls(positionManager).ownerOf(tokenId) != address(this)) {
                revert PositionManagerCallFailed();
            }
            tokenIds[i] = tokenId;
            PoolId poolId = request.keys[i].toId();
            _positions.push(
                PortfolioTypes.Position({
                    positionId: keccak256(abi.encode(portfolioId, poolId, tokenId)),
                    vault: address(this),
                    mandateId: mandateId,
                    poolId: poolId,
                    currency0: Currency.unwrap(request.keys[i].currency0),
                    currency1: Currency.unwrap(request.keys[i].currency1),
                    tokenId: tokenId,
                    tickLower: request.tickLower[i],
                    tickUpper: request.tickUpper[i],
                    liquidity: request.liquidity[i],
                    epoch: 1,
                    targetWeightBps: 0
                })
            );
            emit PositionAdded(
                portfolioId,
                uint8(firstIndex + i),
                _positions[firstIndex + i].positionId,
                poolId,
                tokenId,
                request.tickLower[i],
                request.tickUpper[i]
            );
        }
    }

    /// @notice Close every position and keep the assets in the vault. Owner-only, available paused.
    function exitAll(uint128[] calldata amount0Min, uint128[] calldata amount1Min, uint64 deadline)
        external
        override
        onlyOwner
    {
        if (_status != PortfolioTypes.Status.Active && _status != PortfolioTypes.Status.Paused) {
            revert InvalidStatus();
        }
        uint256 count = _positions.length;
        if (amount0Min.length != count || amount1Min.length != count) revert LengthMismatch();
        if (deadline > block.timestamp + MAX_DEADLINE_WINDOW) revert DeadlineTooLong();
        if (count == 0) {
            _status = PortfolioTypes.Status.Closed;
            emit PortfolioStatusChanged(portfolioId, _status);
            return;
        }

        PortfolioTypes.Leg[] memory legs = new PortfolioTypes.Leg[](count);
        for (uint256 i; i < count; ++i) {
            PortfolioTypes.Position storage position = _positions[i];
            legs[i] = PortfolioTypes.Leg({
                poolId: position.poolId,
                tickLower: position.tickLower,
                tickUpper: position.tickUpper,
                liquidityDelta: -int256(uint256(position.liquidity))
            });
        }

        bytes32 executionId =
            PortfolioAuthorizationRegistry(authorizationRegistry).openExecution(LiquidityAction.Exit, legs);
        bytes memory hookData = abi.encode(address(this), executionId, uint8(LiquidityAction.Exit));

        bytes memory actions;
        for (uint256 i; i < count; ++i) {
            actions = abi.encodePacked(actions, uint8(0x01), uint8(0x03)); // DECREASE_LIQUIDITY + BURN_POSITION
        }
        for (uint256 i; i < count; ++i) {
            actions = abi.encodePacked(actions, uint8(0x12), uint8(0x12));
        }

        bytes[] memory params = new bytes[](count * 4);
        uint256 cursor;
        for (uint256 i; i < count; ++i) {
            PortfolioTypes.Position storage position = _positions[i];
            params[cursor++] =
                abi.encode(position.tokenId, uint256(position.liquidity), amount0Min[i], amount1Min[i], hookData);
            params[cursor++] = abi.encode(position.tokenId, uint128(0), uint128(0), bytes(""));
        }
        for (uint256 i; i < count; ++i) {
            params[cursor++] = abi.encode(_positions[i].currency0);
            params[cursor++] = abi.encode(_positions[i].currency1);
        }

        IPositionManagerPortfolioCalls(positionManager).modifyLiquidities(abi.encode(actions, params), deadline);
        PortfolioAuthorizationRegistry(authorizationRegistry).closeExecution();

        _status = PortfolioTypes.Status.Closed;
        emit EmergencyExited(portfolioId, uint8(count));
        emit PortfolioStatusChanged(portfolioId, _status);
    }

    function pauseManagement() external override onlyOwner {
        if (_status != PortfolioTypes.Status.Active) revert InvalidStatus();
        _status = PortfolioTypes.Status.Paused;
        emit PortfolioStatusChanged(portfolioId, _status);
        emit ManagementPaused(portfolioId, owner);
    }

    function resumeManagement() external override onlyOwner {
        if (_status != PortfolioTypes.Status.Paused) revert InvalidStatus();
        _status = PortfolioTypes.Status.Active;
        emit PortfolioStatusChanged(portfolioId, _status);
        emit ManagementResumed(portfolioId, owner);
    }

    /// @notice Phase 2: execute a validated portfolio plan. Reverts until the coordinator exists.
    function executePlan(PortfolioTypes.PortfolioPlan calldata, uint64)
        external
        override
        onlyCoordinator
        returns (bytes32)
    {
        revert NotImplemented();
    }

    // ------------------------------------------------------------------ internals

    function _approveCurrency(address token) private {
        if (token == address(0)) revert UnsupportedCurrency(token);
        _safeApprove(token, permit2, type(uint256).max);
        IAllowanceTransferPortfolio(permit2).approve(token, positionManager, type(uint160).max, type(uint48).max);
    }

    function _safeTransfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Portfolio.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert PositionManagerCallFailed();
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Portfolio.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert PositionManagerCallFailed();
    }

    function _safeApprove(address token, address spender, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Portfolio.approve, (spender, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert PositionManagerCallFailed();
    }
}
