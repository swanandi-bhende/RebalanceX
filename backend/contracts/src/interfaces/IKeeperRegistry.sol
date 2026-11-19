// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Keeper stake, status and objective performance counters.
interface IKeeperRegistry {
    enum KeeperStatus {
        None,
        Active,
        Jailed
    }

    struct Keeper {
        KeeperStatus status;
        uint256 availableStake;
        uint256 lockedStake;
        uint256 pendingUnstake;
        uint64 unstakeUnlockAt;
        uint64 registeredAt;
        uint64 lastActivityAt;
        uint32 successfulExecutions;
        uint32 expiredCommitments;
        uint256 totalRewardsEarned;
    }

    function getKeeper(address keeper) external view returns (Keeper memory);

    /// @notice Whether the keeper may submit proposals: active, not jailed, and bonded at or above
    ///         the current minimum stake.
    function isEligible(address keeper) external view returns (bool);

    /// @notice Available plus locked stake (excludes a pending unstake request).
    function bondableStake(address keeper) external view returns (uint256);

    // ---- protocol-operator surface used by the coordinator ----

    function lockBond(address keeper, uint256 amount) external;

    function releaseBond(address keeper, uint256 amount) external;

    function recordExecution(address keeper, uint256 reward) external;

    function recordExpiry(address keeper, uint256 roundId) external;
}
