// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";

import {IPortfolioFactory} from "./interfaces/IPortfolioFactory.sol";
import {IPortfolioRegistry} from "./interfaces/IPortfolioRegistry.sol";
import {PortfolioVault} from "./PortfolioVault.sol";

/// @title PortfolioFactory
/// @notice The only source of registered V2 portfolios.
/// @dev Ownership is fixed at creation: the vault's owner is `msg.sender`, the registry records it,
///      and owner-scoped lookup is keyed by that address. A portfolio id includes the creator and a
///      per-creator nonce, so nobody can pre-claim or reproduce another LP's id.
///      Vaults are EIP-1167 clones of one implementation, keeping this factory (and each portfolio)
///      deployable under the 24 KB contract-size limit.
contract PortfolioFactory is IPortfolioFactory {
    address public immutable override registry;
    address public immutable override childVaultFactory;
    /// @notice Vault implementation cloned for every portfolio.
    address public immutable implementation;
    address public admin;
    bool public override creationPaused;

    mapping(address => uint32) private _nonces;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    constructor(address registry_, address childVaultFactory_) {
        if (registry_ == address(0) || childVaultFactory_ == address(0)) revert InvalidConfiguration();
        registry = registry_;
        childVaultFactory = childVaultFactory_;
        implementation = address(new PortfolioVault());
        admin = msg.sender;
    }

    // ------------------------------------------------------------------ creation

    function createPortfolio(bytes32 mandateId) external override returns (address vault, bytes32 portfolioId) {
        if (creationPaused) revert CreationPaused();
        if (mandateId == bytes32(0)) revert InvalidMandate();
        if (childVaultFactory == address(0)) revert ChildVaultFactoryNotSet();
        if (IPortfolioRegistry(registry).factory() != address(this)) revert RegistryNotReady();

        uint32 nonce = _nonces[msg.sender]++;
        portfolioId = keccak256(abi.encode(msg.sender, mandateId, nonce));
        vault = _clone(implementation);
        PortfolioVault(vault).initialize(msg.sender, registry, mandateId, portfolioId, childVaultFactory);
        IPortfolioRegistry(registry).registerPortfolio(portfolioId, vault, msg.sender, mandateId);

        emit PortfolioCreated(portfolioId, msg.sender, vault, mandateId, nonce);
    }

    function setCreationPaused(bool paused) external override onlyAdmin {
        creationPaused = paused;
        emit CreationPausedUpdated(paused);
    }

    function setAdmin(address admin_) external onlyAdmin {
        if (admin_ == address(0)) revert InvalidConfiguration();
        admin = admin_;
        emit AdminUpdated(admin_);
    }

    // ------------------------------------------------------------------ owner-scoped views

    function portfolioCountOf(address owner) external view override returns (uint256) {
        return IPortfolioRegistry(registry).portfolioCountOf(owner);
    }

    function portfolioAt(address owner, uint256 index) external view override returns (bytes32) {
        return IPortfolioRegistry(registry).portfolioAt(owner, index);
    }

    function isPoolSupported(PoolId poolId) external view override returns (bool) {
        return IPortfolioRegistry(registry).isSupportedPool(poolId);
    }

    // ------------------------------------------------------------------ internals

    /// @dev Deploys a minimal EIP-1167 proxy pointing at `target`.
    function _clone(address target) private returns (address instance) {
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0x3d602d80600a3d3981f3363d3d373d3d3d363d73000000000000000000000000)
            mstore(add(ptr, 0x14), shl(96, target))
            mstore(add(ptr, 0x28), 0x5af43d82803e903d91602b57fd5bf30000000000000000000000000000000000)
            instance := create(0, ptr, 0x37)
            if iszero(instance) { revert(0, 0) }
            mstore(0x40, add(ptr, 0x60))
        }
    }
}
