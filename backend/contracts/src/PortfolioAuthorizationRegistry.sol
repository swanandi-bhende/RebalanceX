// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId, PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";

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
///      The registry is also the supported-pool configuration layer: only complete, initialized
///      PoolKeys built on the canonical PoolManager, PositionManager and hook can be registered,
///      and only registered pools that stay enabled can receive portfolio liquidity.
///      This registry deliberately holds no funds.
contract PortfolioAuthorizationRegistry is IPortfolioRegistry, IRebalanceXAuthorization {
    using PoolIdLibrary for PoolKey;

    /// @dev Gas-bounded: four positions per plan (see docs/adr-0001-portfolio-architecture.md §10).
    ///      A plan execution declares one decreasing leg per funded slot and one mint leg per target
    ///      slot, so four positions changing range need eight legs.
    uint8 public constant MAX_LEGS = 8;

    struct Execution {
        bytes32 executionId;
        LiquidityAction action;
        bool open;
        uint8 legCount;
    }

    /// @dev The hook's permission footprint is fixed by its deployed address. V2 requires exactly
    ///      these callback bits and no delta-returning or swap bits.
    uint160 private constant REQUIRED_HOOK_FLAGS = Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG;

    address public admin;
    address public override factory;
    address public override hook;
    address public override positionManager;
    address public override poolManager;
    address public override permit2;
    uint8 public override maxPositions;

    bool public vaultCreationPaused;
    bool private _hookLocked;

    mapping(bytes32 => address) private _vaults;
    mapping(address => bytes32) private _portfolios;
    mapping(PoolId => PortfolioTypes.PoolConfig) private _poolConfigs;
    PoolId[] private _registeredPools;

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
    constructor(address admin_, address poolManager_, address positionManager_, address permit2_, uint8 maxPositions_) {
        if (
            admin_ == address(0) || poolManager_ == address(0) || positionManager_ == address(0)
                || permit2_ == address(0)
        ) revert InvalidConfiguration();
        if (maxPositions_ == 0 || maxPositions_ > MAX_LEGS) revert InvalidConfiguration();
        admin = admin_;
        poolManager = poolManager_;
        positionManager = positionManager_;
        permit2 = permit2_;
        maxPositions = maxPositions_;
    }

    /// @notice Set the V2 hook before the first pool is registered. Locked afterwards.
    /// @dev The hook address must already encode exactly the before-add and before-remove
    ///      permission bits; anything else is a different hook contract at that address.
    function setHook(address hook_) external onlyAdmin {
        if (_hookLocked) revert InvalidConfiguration();
        if (hook_ == address(0)) revert InvalidConfiguration();
        if ((uint160(hook_) & Hooks.ALL_HOOK_MASK) != REQUIRED_HOOK_FLAGS) {
            revert InvalidHookPermissions(hook_);
        }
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

    function registerPortfolio(bytes32 portfolioId, address vault, address owner, bytes32 mandateId) external override {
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

    /// @notice Register an initialized pool. The full key is retained and validated.
    function registerPool(PoolKey calldata key) external override onlyAdmin {
        PoolId poolId = key.toId();
        if (_poolConfigs[poolId].registeredAt != 0) revert PoolAlreadyRegistered(poolId);

        _validatePoolKey(key);
        _requireProtocolCompatibility(key);
        _requireInitialized(poolId);

        _hookLocked = true;
        _poolConfigs[poolId] = PortfolioTypes.PoolConfig({
            key: key,
            supported: true,
            initialized: true,
            registeredAt: uint64(block.timestamp),
            updatedAt: uint64(block.timestamp)
        });
        _registeredPools.push(poolId);

        emit PoolRegistered(
            poolId,
            Currency.unwrap(key.currency0),
            Currency.unwrap(key.currency1),
            key.fee,
            key.tickSpacing,
            address(key.hooks)
        );
    }

    /// @notice Enable or disable a registered pool. New liquidity is blocked while disabled.
    function setPoolSupport(PoolKey calldata key, bool supported) external override onlyAdmin {
        PoolId poolId = key.toId();
        PortfolioTypes.PoolConfig storage config = _poolConfigs[poolId];
        if (config.registeredAt == 0) revert PoolNotRegistered(poolId);
        if (supported && address(key.hooks) != hook) revert UnsupportedHook(address(key.hooks));

        config.supported = supported;
        config.updatedAt = uint64(block.timestamp);
        emit PoolSupportUpdated(poolId, supported);
    }

    function _validatePoolKey(PoolKey calldata key) private pure {
        address currency0 = Currency.unwrap(key.currency0);
        address currency1 = Currency.unwrap(key.currency1);
        // v4 canonical ordering: native ETH (zero) sorts first, but V2 custody is ERC20-only and
        // rejects it; equal or inverted pairs describe a different pool than the key claims.
        if (currency0 == address(0) || currency1 == address(0) || currency0 >= currency1) revert InvalidPoolKey();
        if (LPFeeLibrary.isDynamicFee(key.fee) || !LPFeeLibrary.isValid(key.fee)) revert UnsupportedFee(key.fee);
        if (key.tickSpacing <= 0 || key.tickSpacing > TickMath.MAX_TICK_SPACING) {
            revert InvalidTickSpacing(key.tickSpacing);
        }
    }

    /// @dev Pool id commits to the whole key, so requiring the canonical hook here is what prevents
    ///      a hook retrofit: a pool initialized with another hook has a different id, and this id
    ///      cannot be re-initialized with a different hook.
    function _requireProtocolCompatibility(PoolKey calldata key) private view {
        if (hook == address(0)) revert InvalidConfiguration();
        if (address(key.hooks) != hook) revert UnsupportedHook(address(key.hooks));

        if (_readAddress(positionManager, abi.encodeWithSignature("poolManager()")) != poolManager) {
            revert IncompatiblePositionManager(positionManager);
        }
        if (_readAddress(hook, abi.encodeWithSignature("POOL_MANAGER()")) != poolManager) {
            revert IncompatiblePoolManager(poolManager);
        }
        if (_readAddress(hook, abi.encodeWithSignature("POSITION_MANAGER()")) != positionManager) {
            revert IncompatiblePositionManager(positionManager);
        }
        if (_readAddress(hook, abi.encodeWithSignature("AUTHORIZATION()")) != address(this)) {
            revert IncompatibleHook(hook);
        }
    }

    /// @dev Reads PoolManager storage directly. An uninitialized pool has a zero sqrt price (and
    ///      an unknown id reads as zero too), so this proves the exact key was initialized here.
    function _requireInitialized(PoolId poolId) private view {
        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(IPoolManager(poolManager), poolId);
        if (sqrtPriceX96 == 0) revert PoolNotInitialized(poolId);
    }

    function _readAddress(address target, bytes memory callData) private view returns (address value) {
        (bool ok, bytes memory data) = target.staticcall(callData);
        if (!ok || data.length != 32) return address(0);
        value = abi.decode(data, (address));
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
            if (_poolConfigs[legs[i].poolId].registeredAt == 0) revert UnsupportedPool(legs[i].poolId);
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

    /// @dev Registration is permanent so the hook always allows exits; `isPoolEnabled` is the
    ///      forward-looking flag used to gate new liquidity.
    function isSupportedPool(PoolId poolId)
        external
        view
        override(IPortfolioRegistry, IRebalanceXAuthorization)
        returns (bool)
    {
        return _poolConfigs[poolId].registeredAt != 0;
    }

    function isPoolEnabled(PoolId poolId) external view override returns (bool) {
        return _poolConfigs[poolId].supported;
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
        if (_poolConfigs[operation.poolId].registeredAt == 0) return false;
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

    function poolConfig(PoolId poolId) external view override returns (PortfolioTypes.PoolConfig memory) {
        return _poolConfigs[poolId];
    }

    function poolCount() external view override returns (uint256) {
        return _registeredPools.length;
    }

    function poolIdAt(uint256 index) external view override returns (PoolId) {
        if (index >= _registeredPools.length) revert IndexOutOfRange(index);
        return _registeredPools[index];
    }

    function poolIds() external view override returns (PoolId[] memory) {
        return _registeredPools;
    }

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
            IPortfolioVaultView portfolio = IPortfolioVaultView(vault);
            view_.portfolioId = portfolioId;
            view_.owner = portfolio.owner();
            view_.mandateId = portfolio.mandateId();
            view_.status = portfolio.status();
            view_.version = portfolio.version();
            view_.membershipVersion = portfolio.membershipVersion();
            view_.membershipHash = portfolio.membershipHash();
            view_.createdAt = portfolio.createdAt();
            view_.updatedAt = uint64(block.timestamp);
            view_.activeRoundId = portfolio.activeRoundId();
            view_.positionCount = portfolio.positionCount();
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
        function version() external view returns (uint32);
        function membershipVersion() external view returns (uint32);
        function membershipHash() external view returns (bytes32);
        function createdAt() external view returns (uint64);
        function activeRoundId() external view returns (uint256);
        function positionCount() external view returns (uint8);
    }
