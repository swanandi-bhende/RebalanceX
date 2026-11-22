// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";

/// @notice Registration, discovery and pool support for V2 portfolios.
/// @dev Registration is deliberately separate from mandate rules and from execution so the
///      coordinator and the hook can depend on a small surface.
interface IPortfolioRegistry {
    event PortfolioRegistered(
        bytes32 indexed portfolioId, address indexed owner, address indexed vault, bytes32 mandateId
    );
    event PoolSupportUpdated(PoolId indexed poolId, bool supported);
    event PortfolioVaultImplementationUpdated(address indexed implementation);
    event FactoryUpdated(address indexed factory);
    event AdminUpdated(address indexed admin);

    error Unauthorized();
    error InvalidConfiguration();
    error PortfolioAlreadyRegistered(bytes32 portfolioId);
    error UnsupportedPool(PoolId poolId);
    error UnsupportedHook(address hook);
    error VaultCreationPaused();
    error FactoryAlreadySet();
    error FactoryNotSet();

    /// @notice Whether `portfolioId` is a registered portfolio.
    function isPortfolio(bytes32 portfolioId) external view returns (bool);

    /// @notice Custody contract for a portfolio; zero when unknown.
    function vaultOf(bytes32 portfolioId) external view returns (address);

    /// @notice Portfolio id for a custody contract; zero when unknown.
    function portfolioOf(address vault) external view returns (bytes32);

    /// @notice Whether a pool uses the RebalanceX hook and may be managed by a portfolio.
    function isSupportedPool(PoolId poolId) external view returns (bool);

    /// @notice The hook every supported pool must use.
    function hook() external view returns (address);

    /// @notice Official PositionManager used by every portfolio.
    function positionManager() external view returns (address);

    /// @notice Canonical Permit2 used for settlement.
    function permit2() external view returns (address);

    /// @notice Maximum positions a single portfolio may hold. Bounded by measured execution gas.
    function maxPositions() external view returns (uint8);

    /// @notice Factory that is the only address allowed to register portfolios.
    function factory() external view returns (address);

    /// @notice Set the factory once. Restricted to the registry admin.
    function setFactory(address factory) external;

    /// @notice Register a portfolio vault. Restricted to the configured factory.
    function registerPortfolio(bytes32 portfolioId, address vault, address owner, bytes32 mandateId) external;

    /// @notice Portfolio ids created for `owner`, in creation order.
    function portfoliosOf(address owner) external view returns (bytes32[] memory);

    /// @notice Number of portfolios owned by `owner`.
    function portfolioCountOf(address owner) external view returns (uint256);

    /// @notice Portfolio id at `index` in `owner`'s list; zero when out of range.
    function portfolioAt(address owner, uint256 index) external view returns (bytes32);

    /// @notice Allow or disallow a pool. Restricted to the registry admin.
    function setPoolSupport(PoolKey calldata key, bool supported) external;

    /// @notice Pause new portfolio registration. Restricted to the registry admin.
    function setVaultCreationPaused(bool paused) external;

    /// @notice Status and identity of a portfolio.
    function portfolioView(bytes32 portfolioId) external view returns (PortfolioTypes.PortfolioView memory);
}
