// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId, PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";

import {IRebalanceXAuthorization, LiquidityAction, LiquidityOperation} from "./interfaces/IRebalanceXAuthorization.sol";
import {IPortfolioRegistry} from "./interfaces/IPortfolioRegistry.sol";
import {PortfolioTypes} from "./portfolio/PortfolioTypes.sol";

/// @notice V2 authorization registry: a registered portfolio opens one execution context listing
///         every liquidity leg it is about to submit, across any number of supported pools, and the
///         hook approves exactly those legs for that execution id.
/// @dev Replay protection is structural:
///      - an execution context is single-use: `closeExecution` clears it, so the same id and legs are
///        rejected afterwards;
///      - every callback must match a declared leg exactly (pool, ticks, signed liquidity delta) and
///        only the declared action direction is allowed by the hook;
///      - legs must be unique, so two identical legs cannot be declared.
///      This registry deliberately holds no funds and performs no external calls.
contract PortfolioAuthorizationRegistry is IPortfolioRegistry, IRebalanceXAuthorization {
    using PoolIdLibrary for PoolKey;

    /// @dev Gas-bounded: four positions per plan (see docs/adr-0001-portfolio-architecture.md §10).
    uint8 public constant MAX_LEGS = 4;

    struct Execution {
        bytes32 executionId;
        LiquidityAction action;
        bool open;
        uint8 legCount;
    }

    address public admin;
    address public override factory;
    address public override hook;
    address public override positionManager;
    address public override permit2;
    uint8 public override maxPositions;

    bool public vaultCreationPaused;
    bool private _hookLocked;

    mapping(bytes32 => address) private _vaults;
    mapping(address => bytes32) private _portfolios;
    mapping(PoolId => bool) private _supportedPools;

    mapping(address => Execution) private _executions;
    mapping(address => mapping(uint256 => PortfolioTypes.Leg)) private _legs;
    mapping(address => uint32) private _nonces;
    /// @dev Owner-scoped discovery. Ownership itself is fixed by the factory at creation.
    mapping(address => bytes32[]) private _portfoliosOf;

    event HookUpdated(address indexed hook);
    event ExecutionOpened(
        address indexed portfolio, bytes32 indexed executionId, LiquidityAction action, uint8 legCount
    );

    error NotPortfolio(address caller);
    error ExecutionAlreadyOpen(address portfolio);
    error ExecutionNotOpen(address portfolio);
    error TooManyLegs(uint256 count, uint256 maximum);
    error DuplicateLeg(uint256 index);
    error InvalidExecutionContext(address portfolio, bytes32 executionId);

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    /// @dev The hook is set once, before any pool is supported: the registry address is embedded in
    ///      the hook's constructor, so the two cannot be deployed in one step without CREATE2.
    constructor(address admin_, address positionManager_, address permit2_, uint8 maxPositions_) {
        if (admin_ == address(0) || positionManager_ == address(0) || permit2_ == address(0)) {
            revert InvalidConfiguration();
        }
        if (maxPositions_ == 0 || maxPositions_ > MAX_LEGS) revert InvalidConfiguration();
        admin = admin_;
        positionManager = positionManager_;
        permit2 = permit2_;
        maxPositions = maxPositions_;
    }

    /// @notice Set the V2 hook before the first pool is supported. Locked afterwards.
    function setHook(address hook_) external onlyAdmin {
        if (_hookLocked) revert InvalidConfiguration();
        if (hook_ == address(0)) revert InvalidConfiguration();
        hook = hook_;
        emit HookUpdated(hook_);
    }

    // ------------------------------------------------------------------ registration

    /// @notice Set the factory exactly once. Every registration must come from it afterwards.
    function setFactory(address factory_) external override onlyAdmin {
        if (factory != address(0)) revert FactoryAlreadySet();
        if (factory_ == address(0)) revert InvalidConfiguration();
        factory = factory_;
        emit FactoryUpdated(factory_);
    }

    function registerPortfolio(bytes32 portfolioId, address vault, address owner, bytes32 mandateId)
        external
        override
    {
        if (factory == address(0)) revert FactoryNotSet();
        if (msg.sender != factory) revert Unauthorized();
        if (vaultCreationPaused) revert VaultCreationPaused();
        if (portfolioId == bytes32(0) || vault == address(0) || owner == address(0) || mandateId == bytes32(0)) {
            revert InvalidConfiguration();
        }
        if (_vaults[portfolioId] != address(0) || _portfolios[vault] != bytes32(0)) {
            revert PortfolioAlreadyRegistered(portfolioId);
        }
        _vaults[portfolioId] = vault;
        _portfolios[vault] = portfolioId;
        _portfoliosOf[owner].push(portfolioId);
        emit PortfolioRegistered(portfolioId, owner, vault, mandateId);
    }

    function setPoolSupport(PoolKey calldata key, bool supported) external override onlyAdmin {
        if (supported && (hook == address(0) || address(key.hooks) != hook)) {
            revert UnsupportedHook(address(key.hooks));
        }
        if (supported) _hookLocked = true;
        _supportedPools[key.toId()] = supported;
        emit PoolSupportUpdated(key.toId(), supported);
    }

    function setVaultCreationPaused(bool paused) external override onlyAdmin {
        vaultCreationPaused = paused;
    }

    function setAdmin(address admin_) external onlyAdmin {
        if (admin_ == address(0)) revert InvalidConfiguration();
        admin = admin_;
        emit AdminUpdated(admin_);
    }

    // ------------------------------------------------------------------ execution context

    /// @notice Open the single execution context for `msg.sender`. Callable only by a registered
    ///         portfolio, immediately before its PositionManager batch.
    /// @dev Declared legs must be unique and every pool must be supported. The returned id is what
    ///      the vault embeds in the hook data.
    function openExecution(LiquidityAction action, PortfolioTypes.Leg[] calldata legs)
        external
        returns (bytes32 executionId)
    {
        if (_portfolios[msg.sender] == bytes32(0)) revert NotPortfolio(msg.sender);
        Execution storage execution = _executions[msg.sender];
        if (execution.open) revert ExecutionAlreadyOpen(msg.sender);
        uint256 count = legs.length;
        if (count == 0 || count > MAX_LEGS) revert TooManyLegs(count, MAX_LEGS);

        for (uint256 i; i < count; ++i) {
            if (!_supportedPools[legs[i].poolId]) revert UnsupportedPool(legs[i].poolId);
            for (uint256 j; j < i; ++j) {
                if (_sameLeg(legs[i], legs[j])) revert DuplicateLeg(i);
            }
        }

        uint32 nonce = _nonces[msg.sender]++;
        executionId = keccak256(abi.encode(msg.sender, action, nonce, block.chainid));
        execution.executionId = executionId;
        execution.action = action;
        execution.open = true;
        execution.legCount = uint8(count);
        for (uint256 i; i < count; ++i) {
            _legs[msg.sender][i] = legs[i];
        }

        emit ExecutionOpened(msg.sender, executionId, action, uint8(count));
    }

    /// @notice Close the context after the batch. A replay of the same execution id is then rejected.
    function closeExecution() external {
        if (_portfolios[msg.sender] == bytes32(0)) revert NotPortfolio(msg.sender);
        Execution storage execution = _executions[msg.sender];
        if (!execution.open) revert ExecutionNotOpen(msg.sender);
        bytes32 executionId = execution.executionId;
        execution.open = false;
        execution.executionId = bytes32(0);
        execution.legCount = 0;
        emit ExecutionClosed(msg.sender, executionId);
    }

    event ExecutionClosed(address indexed portfolio, bytes32 indexed executionId);

    /// @notice Current context, for the UI and tests.
    function executionOf(address portfolio) external view returns (Execution memory) {
        return _executions[portfolio];
    }

    /// @notice Declared leg at `index` of the currently open context.
    function legOf(address portfolio, uint256 index) external view returns (PortfolioTypes.Leg memory) {
        return _legs[portfolio][index];
    }

    // ------------------------------------------------------------------ hook surface

    function isSupportedPool(PoolId poolId)
        external
        view
        override(IPortfolioRegistry, IRebalanceXAuthorization)
        returns (bool)
    {
        return _supportedPools[poolId];
    }

    function isRegisteredVault(address vault) external view override returns (bool) {
        return _portfolios[vault] != bytes32(0);
    }

    function isLiquidityOperationAuthorized(LiquidityOperation calldata operation)
        external
        view
        override
        returns (bool)
    {
        if (!_supportedPools[operation.poolId]) return false;
        if (_portfolios[operation.vault] == bytes32(0)) return false;
        Execution storage execution = _executions[operation.vault];
        if (!execution.open) return false;
        if (execution.executionId != operation.executionId) return false;
        if (execution.action != operation.action) return false;

        uint256 count = execution.legCount;
        for (uint256 i; i < count; ++i) {
            PortfolioTypes.Leg storage leg = _legs[operation.vault][i];
            if (
                PoolId.unwrap(leg.poolId) == PoolId.unwrap(operation.poolId) && leg.tickLower == operation.tickLower
                    && leg.tickUpper == operation.tickUpper && leg.liquidityDelta == operation.liquidityDelta
            ) {
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------ registry views

    function isPortfolio(bytes32 portfolioId) external view override returns (bool) {
        return _vaults[portfolioId] != address(0);
    }

    function vaultOf(bytes32 portfolioId) external view override returns (address) {
        return _vaults[portfolioId];
    }

    function portfolioOf(address vault) external view override returns (bytes32) {
        return _portfolios[vault];
    }

    function portfoliosOf(address owner) external view override returns (bytes32[] memory) {
        return _portfoliosOf[owner];
    }

    function portfolioCountOf(address owner) external view override returns (uint256) {
        return _portfoliosOf[owner].length;
    }

    function portfolioAt(address owner, uint256 index) external view override returns (bytes32) {
        if (index >= _portfoliosOf[owner].length) return bytes32(0);
        return _portfoliosOf[owner][index];
    }

    function portfolioView(bytes32 portfolioId)
        external
        view
        override
        returns (PortfolioTypes.PortfolioView memory view_)
    {
        address vault = _vaults[portfolioId];
        if (vault != address(0)) {
            view_.portfolioId = portfolioId;
            view_.owner = IPortfolioVaultView(vault).owner();
            view_.mandateId = IPortfolioVaultView(vault).mandateId();
            view_.status = IPortfolioVaultView(vault).status();
            view_.positionCount = IPortfolioVaultView(vault).positionCount();
        }
    }

    function _sameLeg(PortfolioTypes.Leg calldata a, PortfolioTypes.Leg calldata b) private pure returns (bool) {
        return PoolId.unwrap(a.poolId) == PoolId.unwrap(b.poolId) && a.tickLower == b.tickLower
            && a.tickUpper == b.tickUpper && a.liquidityDelta == b.liquidityDelta;
    }
}

    /// @dev Minimal read surface used by the registry snapshot; avoids importing the full vault.
    interface IPortfolioVaultView {
        function owner() external view returns (address);
        function mandateId() external view returns (bytes32);
        function status() external view returns (PortfolioTypes.Status);
        function positionCount() external view returns (uint8);
    }
