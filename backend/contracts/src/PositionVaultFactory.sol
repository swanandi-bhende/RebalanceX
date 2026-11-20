// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {Currency} from "v4-core/src/types/Currency.sol";

import {IRebalanceXAuthorization, LiquidityOperation} from "./interfaces/IRebalanceXAuthorization.sol";
import {IPositionVault, IPositionVaultFactory} from "./interfaces/IPositionVault.sol";
import {PositionVault} from "./PositionVault.sol";

/// @title PositionVaultFactory
/// @notice Creates exactly one PositionVault per LP mandate and is the registry the RebalanceX hook
///         consults.
/// @dev Responsibilities:
///      - `createVault` is the only way a vault can exist, so the registry is authoritative;
///      - a mandate id is globally consumed, and `getVault` is keyed by both owner and mandate id,
///        so an address can never enumerate or claim somebody else's vault;
///      - `isSupportedPool` / `isRegisteredVault` / `isLiquidityOperationAuthorized` implement the
///        hook's IRebalanceXAuthorization surface, delegating the final decision to the vault.
contract PositionVaultFactory is IPositionVaultFactory, IRebalanceXAuthorization {
    error Unauthorized();
    error InvalidConfiguration();
    error InvalidMandate();
    error MandateAlreadyUsed(bytes32 mandateId);
    error UnsupportedPool(PoolId poolId);
    error UnsupportedHook(address hook);
    error HookAlreadySet();
    error MandateRegistryNotSet();
    error MandateRegistryAlreadySet();
    error VaultCreationPaused();

    event VaultCreated(bytes32 indexed mandateId, address indexed owner, address vault);
    event PoolSupportUpdated(PoolId indexed poolId, bool supported);
    event HookUpdated(address indexed hook);
    event MandateRegistryUpdated(address indexed registry);
    event CreationPausedUpdated(bool paused);
    event AdminUpdated(address indexed admin);

    address public admin;
    /// @notice The RebalanceXHook every managed pool must carry.
    address public hook;
    /// @notice The mandate rulebook vaults consult when minting their initial range.
    address public override mandateRegistry;
    address public immutable poolManager;
    address public immutable positionManager;
    address public immutable permit2;

    bool public creationPaused;

    mapping(bytes32 => bool) private _supportedPools;
    mapping(address => bool) private _registeredVaults;
    /// @dev mandateId is globally unique, so it cannot be replayed under another owner.
    mapping(bytes32 => address) private _mandateVault;
    /// @dev Owner-scoped lookup: another account's mandate id resolves to zero.
    mapping(address => mapping(bytes32 => address)) private _ownerMandateVault;
    mapping(address => address[]) private _vaultsOf;
    address[] private _allVaults;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    constructor(address poolManager_, address positionManager_, address permit2_) {
        if (poolManager_ == address(0) || positionManager_ == address(0) || permit2_ == address(0)) {
            revert InvalidConfiguration();
        }

        admin = msg.sender;
        poolManager = poolManager_;
        positionManager = positionManager_;
        permit2 = permit2_;
    }

    // ------------------------------------------------------------------ vault creation

    /// @notice Create the single vault for `msg.sender`'s mandate on one supported pool.
    /// @param key The supported pool the vault will manage a position in.
    /// @param mandateId Caller-chosen identifier; globally unique.
    /// @param coordinator The only address allowed to request rebalances for this vault.
    function createVault(PoolKey calldata key, bytes32 mandateId, address coordinator)
        external
        returns (PositionVault vault)
    {
        if (creationPaused) revert VaultCreationPaused();
        if (mandateId == bytes32(0) || coordinator == address(0)) revert InvalidMandate();
        // No vault can exist without a rulebook, so the initial-range check can never be skipped.
        if (mandateRegistry == address(0)) revert MandateRegistryNotSet();
        if (_mandateVault[mandateId] != address(0)) revert MandateAlreadyUsed(mandateId);
        if (!_supportedPools[PoolId.unwrap(key.toId())]) revert UnsupportedPool(key.toId());
        if (hook == address(0) || address(key.hooks) != hook) revert UnsupportedHook(address(key.hooks));
        if (Currency.unwrap(key.currency0) >= Currency.unwrap(key.currency1)) revert InvalidConfiguration();

        vault = new PositionVault(address(this), positionManager, permit2, msg.sender, coordinator, mandateId, key);

        _mandateVault[mandateId] = address(vault);
        _ownerMandateVault[msg.sender][mandateId] = address(vault);
        _registeredVaults[address(vault)] = true;
        _allVaults.push(address(vault));
        _vaultsOf[msg.sender].push(address(vault));

        emit VaultCreated(mandateId, msg.sender, address(vault));
    }

    // ------------------------------------------------------------------ registry views

    /// @notice Owner-scoped vault lookup. Returns zero when `owner` has no vault for `mandateId`,
    ///         including when the mandate belongs to someone else.
    function getVault(address owner, bytes32 mandateId) external view returns (address) {
        return _ownerMandateVault[owner][mandateId];
    }

    /// @notice Globally unique mandate lookup.
    function vaultForMandate(bytes32 mandateId) external view returns (address) {
        return _mandateVault[mandateId];
    }

    function isRegisteredVault(address vault)
        public
        view
        override(IPositionVaultFactory, IRebalanceXAuthorization)
        returns (bool)
    {
        return _registeredVaults[vault];
    }

    function isSupportedPool(PoolId poolId)
        public
        view
        override(IPositionVaultFactory, IRebalanceXAuthorization)
        returns (bool)
    {
        return _supportedPools[PoolId.unwrap(poolId)];
    }

    function vaultCount() external view returns (uint256) {
        return _allVaults.length;
    }

    function vaultAt(uint256 index) external view returns (address) {
        return _allVaults[index];
    }

    function vaultsOf(address owner) external view returns (address[] memory) {
        return _vaultsOf[owner];
    }

    // ------------------------------------------------------------------ hook authorization surface

    /// @inheritdoc IRebalanceXAuthorization
    function isLiquidityOperationAuthorized(LiquidityOperation calldata operation)
        external
        view
        override
        returns (bool)
    {
        if (!_registeredVaults[operation.vault]) return false;
        if (!_supportedPools[PoolId.unwrap(operation.poolId)]) return false;
        return IPositionVault(operation.vault).isOperationAuthorized(operation);
    }

    // ------------------------------------------------------------------ administration

    /// @notice Set the RebalanceXHook address once, before any pool is supported.
    function setHook(address hook_) external onlyAdmin {
        if (hook_ == address(0)) revert InvalidConfiguration();
        if (hook != address(0)) revert HookAlreadySet();
        hook = hook_;
        emit HookUpdated(hook_);
    }

    /// @notice Enable or disable management on a pool that carries the factory's hook.
    function setPoolSupport(PoolKey calldata key, bool supported) external onlyAdmin {
        if (supported && (hook == address(0) || address(key.hooks) != hook)) {
            revert UnsupportedHook(address(key.hooks));
        }
        _supportedPools[PoolId.unwrap(key.toId())] = supported;
        emit PoolSupportUpdated(key.toId(), supported);
    }

    /// @notice Set the mandate registry once, before any vault is created, so every vault validates
    ///         its initial range against the LP's rulebook.
    /// @dev `createVault` reverts until this is set; there is no zero-registry deployment mode.
    function setMandateRegistry(address registry_) external onlyAdmin {
        if (registry_ == address(0)) revert InvalidConfiguration();
        if (mandateRegistry != address(0)) revert MandateRegistryAlreadySet();
        mandateRegistry = registry_;
        emit MandateRegistryUpdated(registry_);
    }

    /// @notice Emergency stop for new vault creation. Never touches existing custody.
    function setCreationPaused(bool paused) external onlyAdmin {
        creationPaused = paused;
        emit CreationPausedUpdated(paused);
    }

    function setAdmin(address admin_) external onlyAdmin {
        if (admin_ == address(0)) revert InvalidConfiguration();
        admin = admin_;
        emit AdminUpdated(admin_);
    }
}
