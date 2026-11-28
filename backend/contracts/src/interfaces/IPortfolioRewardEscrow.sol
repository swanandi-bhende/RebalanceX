// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Portfolio-scoped keeper reward escrow.
/// @dev Separate from the V1 `RewardEscrow`, which is keyed by a V1 mandate and reads the V1 mandate
///      registry. Accounts are keyed by `portfolioId`, payouts are coordinator-only and once per round
///      id, and the unused balance is refundable to the portfolio's LP after the mandate closes.
interface IPortfolioRewardEscrow {
    event EscrowFunded(bytes32 indexed portfolioId, address indexed funder, uint256 amount, uint256 balance);
    event KeeperRewardPaid(
        bytes32 indexed portfolioId, uint256 indexed roundId, address indexed keeper, uint256 amount
    );
    event EscrowRefunded(bytes32 indexed portfolioId, address indexed owner, uint256 amount);

    error Unauthorized();
    error InvalidConfiguration();
    error PortfolioNotRegistered(bytes32 portfolioId);
    error MandateClosed(bytes32 portfolioId);
    error ZeroAmount();
    error InsufficientEscrow(uint256 available, uint256 required);
    error RewardAlreadyPaid(uint256 roundId);
    error RewardAboveMandateCap(uint256 amount, uint256 maximum);
    error MandateNotClosed(bytes32 portfolioId);
    error TransferFailed();

    /// @notice Fund a portfolio's reward escrow. Permissionless; only the LP can ever claim the rest.
    function deposit(bytes32 portfolioId, uint256 amount) external;

    /// @notice Pay the selected keeper after a successful execution. Coordinator-only.
    function payKeeper(bytes32 portfolioId, uint256 roundId, address keeper, uint256 amount) external;

    /// @notice Return the unused balance to the portfolio LP after the mandate is closed.
    function refund(bytes32 portfolioId) external returns (uint256 amount);

    /// @notice Reward balance held for a portfolio.
    function escrowOf(bytes32 portfolioId) external view returns (uint256);

    /// @notice Whether a round has already been paid.
    function rewardPaid(uint256 roundId) external view returns (bool);
}
