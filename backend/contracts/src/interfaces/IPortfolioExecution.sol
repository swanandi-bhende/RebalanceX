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

    /// @notice Execute a validated plan. Phase 2 entry point; reverts `NotImplemented` for now.
    function executePlan(PortfolioTypes.PortfolioPlan calldata plan, uint64 deadline)
        external
        returns (bytes32 executionId);

    /// @notice Close every position and return all assets to the vault. Owner-only, works paused.
    function exitAll(uint128[] calldata amount0Min, uint128[] calldata amount1Min, uint64 deadline) external;

    /// @notice Deposit a pool currency into the portfolio.
    function deposit(address currency, uint256 amount) external;

    /// @notice Withdraw a currency to the owner. Only while Closed.
    function withdraw(address currency, uint256 amount) external;

    /// @notice Current lifecycle status.
    function status() external view returns (PortfolioTypes.Status);

    /// @notice Active round id, zero when idle.
    function activeRoundId() external view returns (uint256);
}
