// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";

/// @notice Portfolio creation surface. The factory is the only address allowed to register a
///         portfolio in `PortfolioAuthorizationRegistry`.
interface IPortfolioFactory {
    event PortfolioCreated(
        bytes32 indexed portfolioId, address indexed owner, address indexed vault, bytes32 mandateId, uint32 nonce
    );
    event CreationPausedUpdated(bool paused);
    event AdminUpdated(address indexed admin);

    error Unauthorized();
    error InvalidConfiguration();
    error InvalidMandate();
    error CreationPaused();
    error ChildVaultFactoryNotSet();
    error RegistryNotReady();

    /// @notice Create a portfolio owned by `msg.sender`.
    /// @dev The id is `keccak256(owner, mandateId, perOwnerNonce)`, so it cannot be chosen or
    ///      squatted by another account. The factory deploys the vault and registers it; no other
    ///      path can register a portfolio.
    function createPortfolio(bytes32 mandateId) external returns (address vault, bytes32 portfolioId);

    /// @notice Emergency pause for new portfolio creation. Existing portfolios keep every right,
    ///         including exit.
    function setCreationPaused(bool paused) external;

    /// @notice Registry that records factory-created portfolios.
    function registry() external view returns (address);

    /// @notice V1 `PositionVaultFactory` whose vaults may become child members.
    function childVaultFactory() external view returns (address);

    /// @notice Whether new portfolio creation is paused.
    function creationPaused() external view returns (bool);

    /// @notice Number of portfolios created by `owner`.
    function portfolioCountOf(address owner) external view returns (uint256);

    /// @notice Portfolio id at `index` in `owner`'s creation list.
    function portfolioAt(address owner, uint256 index) external view returns (bytes32);

    /// @notice Whether a registered pool is currently enabled for portfolio positions.
    function isPoolSupported(PoolId poolId) external view returns (bool);
}
