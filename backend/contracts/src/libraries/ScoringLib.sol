// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "v4-core/src/libraries/FullMath.sol";

/// @title ScoringLib
/// @notice Deterministic integer proposal scoring: normalised penalties combined by bounded weights.
/// @dev A linked library so the coordinator stays inside the EIP-170 size limit. Every function is
///      pure: the same penalties and weights always produce the same score, and nothing outside the
///      inputs can influence it.
library ScoringLib {
    /// @dev Fixed-point scale for every penalty component: each penalty is in [0, SCORE_SCALE].
    uint256 internal constant SCORE_SCALE = 1e18;
    /// @dev Weights are parts per million of the total and must sum to exactly this value.
    uint32 internal constant WEIGHT_SCALE = 1_000_000;
    /// @dev No single weight may exceed 80 % of the total.
    uint32 internal constant MAX_WEIGHT = 800_000;

    error InvalidScoringWeights();
    error InvalidScoreComponent();

    struct Input {
        int24 referenceTick;
        int24 tickLower;
        int24 tickUpper;
        uint256 requestedReward;
        uint256 targetWidth;
        uint256 maxWidth;
        uint256 maxCenterDeviation;
        uint256 maxKeeperReward;
        uint32 widthWeight;
        uint32 centerWeight;
        uint32 rewardWeight;
    }

    /// @notice Score one proposal. Lower is better.
    function score(Input memory input)
        public
        pure
        returns (uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint256 total)
    {
        widthPenalty = _widthPenalty(input.tickLower, input.tickUpper, input.targetWidth, input.maxWidth);
        centerPenalty = _centerPenalty(input.referenceTick, input.tickLower, input.tickUpper, input.maxCenterDeviation);
        rewardPenalty = _rewardPenalty(input.requestedReward, input.maxKeeperReward);
        total = computeScore(
            widthPenalty, centerPenalty, rewardPenalty, input.widthWeight, input.centerWeight, input.rewardWeight
        );
    }

    /// @notice Weighted integer score of normalised penalty components. Lower is better.
    /// @dev Penalties are bounded to SCORE_SCALE and weights to MAX_WEIGHT with a fixed sum, so the
    ///      score is bounded by SCORE_SCALE and the arithmetic cannot overflow.
    function computeScore(
        uint256 widthPenalty,
        uint256 centerPenalty,
        uint256 rewardPenalty,
        uint32 widthWeight,
        uint32 centerWeight,
        uint32 rewardWeight
    ) public pure returns (uint256) {
        _validateWeights(widthWeight, centerWeight, rewardWeight);
        if (widthPenalty > SCORE_SCALE || centerPenalty > SCORE_SCALE || rewardPenalty > SCORE_SCALE) {
            revert InvalidScoreComponent();
        }

        // Every penalty is at most 1e18 and every weight at most 8e5, so each product is at most
        // 8e23 and the sum at most 2.4e24: checked arithmetic cannot overflow here.
        uint256 weighted = widthPenalty * widthWeight + centerPenalty * centerWeight + rewardPenalty * rewardWeight;
        return weighted / WEIGHT_SCALE;
    }

    /// @dev |proposedWidth − targetWidth| * SCORE_SCALE / maxWidth, in [0, SCORE_SCALE].
    function _widthPenalty(int24 tickLower, int24 tickUpper, uint256 targetWidth, uint256 maxWidth)
        private
        pure
        returns (uint256)
    {
        int256 delta = (int256(tickUpper) - int256(tickLower)) - int256(targetWidth);
        if (delta < 0) delta = -delta;
        // |width − target| ≤ maxWidth ≤ 1.8e6 ticks, so the product is far below 2^256.
        return (uint256(delta) * SCORE_SCALE) / maxWidth;
    }

    /// @dev |proposedCentre − referenceTick| * SCORE_SCALE / maxCenterDeviation, in [0, SCORE_SCALE].
    function _centerPenalty(int24 referenceTick, int24 tickLower, int24 tickUpper, uint256 maxCenterDeviation)
        private
        pure
        returns (uint256)
    {
        if (maxCenterDeviation == 0) return 0;
        int256 deviation = (int256(tickLower) + int256(tickUpper)) / 2 - int256(referenceTick);
        if (deviation < 0) deviation = -deviation;
        // deviation ≤ maxCenterDeviation ≤ 5e5, so the product is far below 2^256.
        return (uint256(deviation) * SCORE_SCALE) / maxCenterDeviation;
    }

    /// @dev requestedReward * SCORE_SCALE / maxKeeperReward, in [0, SCORE_SCALE].
    function _rewardPenalty(uint256 requestedReward, uint256 maxKeeperReward) private pure returns (uint256) {
        return maxKeeperReward == 0 ? 0 : FullMath.mulDiv(requestedReward, SCORE_SCALE, maxKeeperReward);
    }

    function _validateWeights(uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight) private pure {
        if (widthWeight > MAX_WEIGHT || centerWeight > MAX_WEIGHT || rewardWeight > MAX_WEIGHT) {
            revert InvalidScoringWeights();
        }
        if (uint256(widthWeight) + centerWeight + rewardWeight != uint256(WEIGHT_SCALE)) {
            revert InvalidScoringWeights();
        }
    }
}
