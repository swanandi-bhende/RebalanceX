// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";
import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";

/// @notice Portfolio membership: which positions belong to the portfolio and how stale plans are
///         detected. Every structural change bumps `membershipVersion` and `membershipHash`.
interface IPortfolioMembership {
    event PositionAdded(
        bytes32 indexed portfolioId,
        uint8 indexed slot,
        bytes32 positionId,
        PoolId indexed poolId,
        uint256 tokenId,
        int24 tickLower,
        int24 tickUpper
    );
    event PositionRemoved(bytes32 indexed portfolioId, uint8 indexed slot, bytes32 positionId, uint256 tokenId);
    event PositionUpdated(
        bytes32 indexed portfolioId, uint8 indexed slot, uint256 tokenId, int24 tickLower, int24 tickUpper
    );

    event ChildVaultAdded(bytes32 indexed portfolioId, address indexed childVault, uint8 index);
    event ChildVaultRemoved(bytes32 indexed portfolioId, address indexed childVault, uint8 index);

    error PositionLimitReached(uint8 maximum);
    error InvalidPosition(uint8 slot);
    error DuplicatePosition(bytes32 positionId);
    error MembershipLocked();
    error ChildVaultLimitReached(uint8 maximum);
    error ChildVaultAlreadyMember(address childVault);
    error ChildVaultNotMember(address childVault);
    error ChildVaultNotRegistered(address childVault);
    error ChildVaultNotActive(address childVault);
    error ChildVaultNotOwned(address childVault, address expectedOwner);
    error ChildVaultPairMismatch(address childVault);
    error ChildVaultFactoryNotSet();

    /// @notice Number of positions currently in the portfolio.
    function positionCount() external view returns (uint8);

    /// @notice Position at `slot`. Reverts for an empty slot.
    function positionAt(uint8 slot) external view returns (PortfolioTypes.Position memory);

    /// @notice All positions in slot order.
    function positions() external view returns (PortfolioTypes.Position[] memory);

    /// @notice Hash of the ordered `(poolId, tokenId)` list, used to invalidate stale plans.
    function membershipHash() external view returns (bytes32);

    /// @notice Bumped on every position or child-vault membership change.
    function membershipVersion() external view returns (uint32);

    /// @notice Number of registered child vaults in the portfolio.
    function childVaultCount() external view returns (uint8);

    /// @notice Child vault at `index`; reverts when out of range.
    function childVaultAt(uint8 index) external view returns (address);

    /// @notice All child vaults in slot order.
    function childVaults() external view returns (address[] memory);

    /// @notice Whether `vault` is a member of this portfolio.
    function isChildVault(address vault) external view returns (bool);

    /// @notice Add a registered, active, owner-matching, pair-compatible child vault.
    /// @dev Owner-only and idle-only. The child's `owner()` must be this portfolio's owner; the
    ///      portfolio never gains custody or transfer rights over the child.
    function addChildVault(address childVault) external;

    /// @notice Remove a child vault. Owner-only and idle-only.
    function removeChildVault(address childVault) external;
}
