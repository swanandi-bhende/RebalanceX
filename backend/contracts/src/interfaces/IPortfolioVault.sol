// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";
import {IPortfolioMembership} from "./IPortfolioMembership.sol";
import {IPortfolioAllocation} from "./IPortfolioAllocation.sol";
import {IPortfolioRiskBudget} from "./IPortfolioRiskBudget.sol";
import {IPortfolioExecution} from "./IPortfolioExecution.sol";

/// @notice Full V2 portfolio custody surface: identity, membership, allocation, risk budgets,
///         keeper competition settings and execution.
/// @dev The LP owns this contract. It owns every PositionManager NFT, and the only outbound ERC20
///      path is `withdraw` to the owner after the portfolio is Closed. There is no arbitrary target,
///      recipient or router.
interface IPortfolioVault is IPortfolioMembership, IPortfolioAllocation, IPortfolioRiskBudget, IPortfolioExecution {
    event ManagementPaused(bytes32 indexed portfolioId, address indexed owner);
    event ManagementResumed(bytes32 indexed portfolioId, address indexed owner);
    event CompetitionUpdated(bytes32 indexed portfolioId, PortfolioTypes.Competition competition);
    event CoordinatorUpdated(bytes32 indexed portfolioId, address indexed coordinator);

    error DeadlineTooLong();
    error PositionManagerNotSet();
    error InvalidCompetition();
    error PoolNotSupported(bytes32 poolId);
    error InvalidPoolKey(uint8 index);
    error TokenPairMismatch(uint8 index);
    error UnsupportedHook(address hook);

    /// @notice Deterministic portfolio id: keccak256(owner, mandateId, salt).
    function portfolioId() external view returns (bytes32);

    /// @notice LP that owns the portfolio and every asset in it.
    function owner() external view returns (address);

    /// @notice Mandate governing every position in the portfolio.
    function mandateId() external view returns (bytes32);

    /// @notice Monotonic configuration version; any mandate/config change bumps it.
    function version() external view returns (uint32);

    /// @notice Creation timestamp.
    function createdAt() external view returns (uint64);

    /// @notice Portfolio keeper competition settings.
    function competition() external view returns (PortfolioTypes.Competition memory);

    /// @notice Read-only portfolio snapshot used by the indexer and frontend.
    function portfolioView() external view returns (PortfolioTypes.PortfolioView memory);

    /// @notice Authorization registry the hook consults.
    function authorizationRegistry() external view returns (address);

    /// @notice V1 vault factory used to validate child-vault membership.
    function childVaultFactory() external view returns (address);

    /// @notice The portfolio's token pair, derived from its first position or child vault.
    /// @return currency0 Lower-sorted currency, or zero when the portfolio has no membership yet.
    /// @return currency1 Higher-sorted currency, or zero when the portfolio has no membership yet.
    function tokenPair() external view returns (address currency0, address currency1);

    /// @notice Pause keeper-driven management. Exit stays available.
    function pauseManagement() external;

    /// @notice Resume keeper-driven management.
    function resumeManagement() external;

    /// @notice Set portfolio keeper competition parameters. Owner-only, idle portfolio only.
    function setCompetition(PortfolioTypes.Competition calldata competition) external;

    /// @notice Set the portfolio coordinator once. Owner-only, before the first round.
    function setCoordinator(address coordinator) external;

    /// @notice Mint the initial positions in one batch. Owner-only; one pool per position.
    /// @param request Position vector; every pool must be supported by the registry.
    /// @param deadline PositionManager deadline; at most 30 minutes ahead.
    function addPositions(PortfolioTypes.MintRequest calldata request, uint64 deadline)
        external
        returns (uint256[] memory tokenIds);

    /// @notice Hash of the ordered `(poolId, tokenId)` membership.
    function computeMembershipHash() external view returns (bytes32);
}
