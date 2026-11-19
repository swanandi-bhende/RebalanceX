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
    }

    struct Mandate {
        bytes32 mandateId;
        address owner;
        address vault;
        bytes32 poolId;
        int24 tickSpacing;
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
        uint32 version;
        MandateStatus status;
        uint64 createdAt;
        uint64 updatedAt;
        uint64 lastExecutedAt;
    }

    function getMandate(bytes32 mandateId) external view returns (Mandate memory);

    /// @notice Whether a proposed range satisfies width, spacing, bounds and centre-deviation rules.
    /// @param referenceTick The tick the round was opened at; centre deviation is measured from it.
    function isRangeAllowed(bytes32 mandateId, int24 referenceTick, int24 tickLower, int24 tickUpper)
        external
        view
        returns (bool);
}
