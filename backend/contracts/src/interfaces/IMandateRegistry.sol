// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice LP-defined constraints stored onchain and enforced by the coordinator.
interface IMandateRegistry {
    enum MandateStatus {
        None,
        Active,
        Paused,
        Closed
    }

    /// @notice Every LP-tunable constraint. Widths and deviations are in ticks.
    struct MandateParams {
        /// @dev When true, the current tick must sit inside a proposed range at submission and
        ///      execution time, not just inside the centre-deviation bound.
        bool requireTickContainment;
        uint24 targetWidth;
        uint24 minWidth;
        uint24 maxWidth;
        uint24 maxCenterDeviation;
        uint24 triggerBufferTicks;
        uint24 maxTickDrift;
        uint16 maxSlippageBps;
        uint128 maxAmount0;
        uint128 maxAmount1;
        uint256 maxKeeperReward;
        uint32 cooldownSeconds;
        uint32 proposalWindowSeconds;
        /// @dev Score weights in parts per million. They must sum to 1_000_000 and none may exceed
        ///      800_000, so no single term can dominate the deterministic score.
        uint32 widthWeight;
        uint32 centerWeight;
        uint32 rewardWeight;
    }

    struct Mandate {
        bytes32 mandateId;
        address owner;
        address vault;
        bytes32 poolId;
        int24 tickSpacing;
        bool requireTickContainment;
        uint24 targetWidth;
        uint24 minWidth;
        uint24 maxWidth;
        uint24 maxCenterDeviation;
        uint24 triggerBufferTicks;
        uint24 maxTickDrift;
        uint16 maxSlippageBps;
        uint128 maxAmount0;
        uint128 maxAmount1;
        uint256 maxKeeperReward;
        uint32 cooldownSeconds;
        uint32 proposalWindowSeconds;
        uint32 widthWeight;
        uint32 centerWeight;
        uint32 rewardWeight;
        uint32 version;
        MandateStatus status;
        uint64 createdAt;
        uint64 updatedAt;
        uint64 lastExecutedAt;
    }

    function getMandate(bytes32 mandateId) external view returns (Mandate memory);

    /// @notice Whether a proposal bound to `version` may still execute.
    function isVersionCurrent(bytes32 mandateId, uint32 version) external view returns (bool);

    /// @notice Whether a new round may open: active mandate and idle vault.
    function canOpenRound(bytes32 mandateId) external view returns (bool);

    function isCooldownActive(bytes32 mandateId) external view returns (bool);

    /// @notice Coordinator-only execution accounting, which drives the cooldown.
    function recordExecution(bytes32 mandateId) external;

    /// @notice Whether a proposed range satisfies width, spacing, bounds and centre-deviation rules.
    /// @param referenceTick The tick the round was opened at; centre deviation is measured from it.
    function isRangeAllowed(bytes32 mandateId, int24 referenceTick, int24 tickLower, int24 tickUpper)
        external
        view
        returns (bool);

    /// @notice Whether a vault's first range satisfies the mandate's static rules: an active mandate,
    ///         in-bounds and spacing-aligned ticks, and a width inside `[minWidth, maxWidth]`.
    /// @dev Centre deviation and containment are round-relative and are deliberately not applied: the
    ///      initial position establishes the range later rounds are measured against.
    function isInitialRangeAllowed(bytes32 mandateId, int24 tickLower, int24 tickUpper) external view returns (bool);
}
