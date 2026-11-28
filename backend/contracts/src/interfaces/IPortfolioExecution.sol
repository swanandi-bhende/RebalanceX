// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";

/// @notice Portfolio execution surface. The coordinator is the only contract allowed to call
///         `executePlan`; the LP is the only one allowed to exit.
interface IPortfolioExecution {
    event ExecutionOpened(bytes32 indexed portfolioId, bytes32 executionId, uint8 action, uint8 legCount);
    event ExecutionClosed(bytes32 indexed portfolioId, bytes32 executionId);
    event PlanExecuted(bytes32 indexed portfolioId, bytes32 executionId, uint256 activeRoundId);
    event PortfolioStatusChanged(bytes32 indexed portfolioId, PortfolioTypes.Status status);
    event EmergencyExited(bytes32 indexed portfolioId, uint8 positionsClosed);
    event CapitalAllocated(
        bytes32 indexed portfolioId,
        bytes32 indexed executionId,
        uint8 indexed sourceSlot,
        uint8 destinationSlot,
        uint128 sourceLiquidity,
        uint128 destinationLiquidity
    );
    event Deposited(bytes32 indexed portfolioId, address indexed currency, uint256 amount);
    event Withdrawn(bytes32 indexed portfolioId, address indexed currency, uint256 amount);

    error Unauthorized();
    error InvalidStatus();
    error ExecutionAlreadyOpen();
    error ExecutionNotOpen();
    error NotImplemented();
    error PositionManagerCallFailed();
    error UnsupportedCurrency(address currency);
    error LengthMismatch();
    error AllocationSamePosition();
    error AllocationExceedsPosition(uint128 requested, uint128 available);
    error AllocationDrainsPosition();
    error AllocationExceedsBudget();
    error ExecutionExceedsBudget();
    error PositionVaultMismatch(uint8 slot);
    error PositionMandateMismatch(uint8 slot);
    error Reentrancy();

    /// @notice Open the portfolio's single round slot. Coordinator-only.
    /// @dev A nonzero `activeRoundId` locks membership, allocation and mandate updates, so a round
    ///      is scored against state that cannot move underneath it.
    function openRound(uint256 roundId) external;

    /// @notice Release the round slot. Coordinator-only; called on every terminal round state.
    function closeRound() external;

    /// @notice Execute a validated plan. Coordinator-only.
    /// @dev The vault forwards its own calldata to `PortfolioExecutionModule` (delegatecall), which
    ///      performs the whole batch. A revert anywhere bubbles up unchanged, so the coordinator sees
    ///      one atomic failure and records the round as `Failed` with no partial custody change.
    function executePlan(PortfolioTypes.PortfolioPlan calldata plan, uint64 deadline)
        external
        returns (bytes32 executionId);

    /// @notice Close every position and return all assets to the vault. Owner-only, works paused.
    function exitAll(uint128[] calldata amount0Min, uint128[] calldata amount1Min, uint64 deadline) external;

    /// @notice Move capital between two positions of this portfolio. Controller-only.
    /// @dev Decreases liquidity on the source position and increases it on the destination in one
    ///      PositionManager batch. Both settle against this vault, so no token leaves custody and no
    ///      recipient is named. Bounded by the source position's liquidity, the destination pool's
    ///      enabled status and the per-position amount caps. The LP's `exitAll` is unaffected.
    function allocate(PortfolioTypes.AllocationRequest calldata request, uint64 deadline)
        external
        returns (bytes32 executionId);

    /// @notice Deposit a pool currency into the portfolio.
    function deposit(address currency, uint256 amount) external;

    /// @notice Withdraw a currency to the owner. Only while Closed.
    function withdraw(address currency, uint256 amount) external;

    /// @notice Current lifecycle status.
    function status() external view returns (PortfolioTypes.Status);

    /// @notice Active round id, zero when idle.
    function activeRoundId() external view returns (uint256);
}
