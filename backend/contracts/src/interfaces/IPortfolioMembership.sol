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

    error PositionLimitReached(uint8 maximum);
    error InvalidPosition(uint8 slot);
    error DuplicatePosition(bytes32 positionId);
    error MembershipLocked();

    /// @notice Number of positions currently in the portfolio.
    function positionCount() external view returns (uint8);

    /// @notice Position at `slot`. Reverts for an empty slot.
    function positionAt(uint8 slot) external view returns (PortfolioTypes.Position memory);

    /// @notice All positions in slot order.
    function positions() external view returns (PortfolioTypes.Position[] memory);

    /// @notice Hash of the ordered `(poolId, tokenId)` list, used to invalidate stale plans.
    function membershipHash() external view returns (bytes32);

    /// @notice Bumped on every add, remove or replacement.
    function membershipVersion() external view returns (uint32);
}
