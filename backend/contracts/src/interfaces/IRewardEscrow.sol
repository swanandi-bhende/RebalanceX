// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice LP-funded keeper reward escrow.
interface IRewardEscrow {
    /// @notice Reward tokens currently held for a mandate.
    function escrowOf(bytes32 mandateId) external view returns (uint256);

    /// @notice Rewards paid to keepers across all mandates.
    function totalRewardsPaid() external view returns (uint256);

    /// @notice Whether the reward for a round has already been claimed.
    function rewardPaid(uint256 roundId) external view returns (bool);

    /// @notice Coordinator-only payout for one successfully executed round.
    /// @dev Reverts on a repeated roundId, so a round can never be paid twice.
    function payKeeper(bytes32 mandateId, uint256 roundId, address keeper, uint256 amount) external;
}
