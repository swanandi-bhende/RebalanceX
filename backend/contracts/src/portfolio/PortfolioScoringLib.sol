// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "v4-core/src/libraries/FullMath.sol";

import {PortfolioTypes} from "./PortfolioTypes.sol";

/// @title PortfolioScoringLib
/// @notice Deterministic portfolio-level proposal scoring: normalised penalties combined by bounded
///         weights, lower is better.
/// @dev Deliberate rules:
///      - `internal pure` only. The same inputs always produce the same breakdown, and no mandate,
///        price, timestamp or caller can change a score that was computed from explicit inputs.
///      - Every component is normalised into `[0, SCORE_SCALE]` before any weight is applied, so a
///        weight is a share of the score and never a unit conversion.
///      - All arithmetic is integer with documented scales. Nothing here reads a price, an APR, a
///        fee projection or a keeper-supplied yield claim; those inputs do not exist in the structs.
///      - Position penalties are averaged with equal weight (1/n) across legs. That is an explicit
///        choice, documented in `docs/portfolio-scoring.md`: a four-position portfolio dilutes one
///        bad leg to 25 %, and capital is not used for weighting so a plan cannot lower its own
///        penalty by re-declaring weights. Hard per-leg constraints already bound each leg before
///        scoring.
///      - Hard constraints (mandate validation) must pass before this library is called; it scores
///        feasible plans and never decides feasibility itself.
library PortfolioScoringLib {
    /// @dev Fixed-point scale of every penalty component. Each penalty is in `[0, SCORE_SCALE]`.
    uint256 internal constant SCORE_SCALE = 1e18;
    /// @dev Basis points in 100%, for allocation weights.
    uint16 internal constant BPS = 10_000;
    /// @dev Weights are parts per million of the score and must sum to exactly this value.
    uint32 internal constant WEIGHT_SCALE = 1_000_000;
    /// @dev Ceiling on a single weight. With five components a 50% cap keeps at least half of the
    ///      score spread over the other terms, so no single preference can own the ranking.
    uint32 internal constant MAX_WEIGHT = 500_000;
    /// @dev Matches the portfolio position cap; bounds every loop in this library.
    uint8 internal constant MAX_POSITIONS = 4;

    /// @notice A length, weight or tick outside the documented domain.
    error InvalidScoringInput();
    /// @notice Weights are above `MAX_WEIGHT` or do not sum to `WEIGHT_SCALE`.
    error InvalidScoringWeights();
    /// @notice A component passed to `computeScore` is above `SCORE_SCALE`.
    error InvalidScoreComponent();

    /// @notice Component weights in parts per million, summing to `WEIGHT_SCALE`.
    struct Weights {
        uint32 allocation;
        uint32 width;
        uint32 center;
        uint32 reward;
        uint32 budget;
    }

    /// @notice Scoring parameters, snapshotted from the portfolio mandate when a proposal is scored.
    /// @dev Carrying the snapshot with the score is what makes a stored score immutable: a later
    ///      mandate update changes the mandate, not a breakdown that was computed from these values.
    ///      A zero normaliser disables its component (documented, never a division by zero).
    struct Params {
        /// @dev Desired range width in ticks; compared with `tickUpper - tickLower`.
        uint32 targetWidthTicks;
        /// @dev Width deviation that scores `SCORE_SCALE`.
        uint32 maxWidthForPenalty;
        /// @dev Centre deviation from the reference tick that scores `SCORE_SCALE`.
        uint32 maxCenterDeviationTicks;
        /// @dev Reward that scores `SCORE_SCALE`; the mandate's keeper reward cap.
        uint256 maxKeeperReward;
        /// @dev Portfolio token caps; a plan at a cap scores `SCORE_SCALE` on the budget component.
        uint256 maxPortfolioAmount0;
        uint256 maxPortfolioAmount1;
        Weights weights;
    }

    /// @notice Readable score breakdown. Every component is exposed with the weight that was applied.
    struct Breakdown {
        uint256 allocationPenalty;
        uint256 widthPenalty;
        uint256 centerPenalty;
        uint256 rewardPenalty;
        uint256 budgetPenalty;
        uint32 allocationWeight;
        uint32 widthWeight;
        uint32 centerWeight;
        uint32 rewardWeight;
        uint32 budgetWeight;
        uint32 weightScale;
        uint256 score;
    }

    /// @notice The fields a deterministic ranking compares, in order.
    struct Rank {
        uint256 score;
        uint256 requestedReward;
        uint64 proposalDeadline;
        address keeper;
        bytes32 planHash;
    }

    /// @notice Score a validated plan against a snapshot of the mandate's scoring parameters.
    /// @param plans Plan legs, one per live slot, in plan order.
    /// @param targetWeightsBps Mandate target weights per slot, in slot order; empty disables the
    ///        allocation component.
    /// @param referenceTicks Pool reference tick per leg, in plan order.
    /// @param total0 Total token0 the plan would control, from the mandate registry's effective
    ///        capital bound, so an under-declared amount cannot lower the budget component.
    /// @param total1 Total token1 the plan would control.
    /// @param requestedReward Reward the plan asks for, in reward-token units.
    function score(
        PortfolioTypes.PositionPlan[] memory plans,
        uint16[] memory targetWeightsBps,
        int24[] memory referenceTicks,
        uint256 total0,
        uint256 total1,
        uint256 requestedReward,
        Params memory params
    ) internal pure returns (Breakdown memory b) {
        uint256 count = plans.length;
        if (count == 0 || count > MAX_POSITIONS) revert InvalidScoringInput();
        if (referenceTicks.length != count) revert InvalidScoringInput();
        if (targetWeightsBps.length != 0 && targetWeightsBps.length != count) revert InvalidScoringInput();
        _validateWeights(params.weights);

        b.allocationPenalty = _allocationPenalty(plans, targetWeightsBps);
        b.widthPenalty = _widthPenalty(plans, params);
        b.centerPenalty = _centerPenalty(plans, referenceTicks, params.maxCenterDeviationTicks);
        b.rewardPenalty = _rewardPenalty(requestedReward, params.maxKeeperReward);
        b.budgetPenalty = _budgetPenalty(total0, total1, params);

        b.allocationWeight = params.weights.allocation;
        b.widthWeight = params.weights.width;
        b.centerWeight = params.weights.center;
        b.rewardWeight = params.weights.reward;
        b.budgetWeight = params.weights.budget;
        b.weightScale = WEIGHT_SCALE;
        b.score = computeScore(b);
    }

    /// @notice Weighted integer score of a breakdown. Lower is better.
    /// @dev Validates weights and components, so a caller cannot build an out-of-range breakdown and
    ///      overflow the multiply. Every penalty is at most `1e18` and every weight at most `5e5`, so
    ///      the weighted sum is at most `5e24`: checked arithmetic cannot overflow.
    function computeScore(Breakdown memory b) internal pure returns (uint256) {
        Weights memory w = Weights({
            allocation: b.allocationWeight,
            width: b.widthWeight,
            center: b.centerWeight,
            reward: b.rewardWeight,
            budget: b.budgetWeight
        });
        _validateWeights(w);
        if (
            b.allocationPenalty > SCORE_SCALE || b.widthPenalty > SCORE_SCALE || b.centerPenalty > SCORE_SCALE
                || b.rewardPenalty > SCORE_SCALE || b.budgetPenalty > SCORE_SCALE
        ) revert InvalidScoreComponent();

        uint256 weighted = b.allocationPenalty * w.allocation + b.widthPenalty * w.width + b.centerPenalty * w.center
            + b.rewardPenalty * w.reward + b.budgetPenalty * w.budget;
        return weighted / WEIGHT_SCALE;
    }

    /// @notice Total order over two equally-or-differently scored proposals; true when `a` wins.
    /// @dev Lowest score, then lowest requested reward, then earliest proposal deadline (earlier
    ///      submission), then lowest keeper address, then lowest plan hash. The sequence makes the
    ///      comparison total, so the winner never depends on iteration order.
    function isBetter(Rank memory a, Rank memory b) internal pure returns (bool) {
        if (a.score != b.score) return a.score < b.score;
        if (a.requestedReward != b.requestedReward) return a.requestedReward < b.requestedReward;
        if (a.proposalDeadline != b.proposalDeadline) return a.proposalDeadline < b.proposalDeadline;
        if (a.keeper != b.keeper) return uint160(a.keeper) < uint160(b.keeper);
        return uint256(a.planHash) < uint256(b.planHash);
    }

    // ------------------------------------------------------------------ components

    /// @dev Total-variation distance between the plan's weights and the mandate targets, in
    ///      `[0, SCORE_SCALE]`. Both vectors sum to 10,000 bps (enforced by validation), so
    ///      `sum |diff| / 2` is exactly the fraction of the portfolio that has to move to reach the
    ///      targets: 0 for an exact match, 10,000 bps for a completely different allocation.
    function _allocationPenalty(PortfolioTypes.PositionPlan[] memory plans, uint16[] memory targetWeightsBps)
        private
        pure
        returns (uint256)
    {
        uint256 count = plans.length;
        if (targetWeightsBps.length == 0) return 0;
        uint256 sumAbs;
        for (uint256 i; i < count; ++i) {
            uint160 proposed = plans[i].targetWeightBps;
            if (proposed > BPS) revert InvalidScoringInput();
            uint160 target = targetWeightsBps[i];
            if (target > BPS) revert InvalidScoringInput();
            sumAbs += proposed >= target ? proposed - target : target - proposed;
        }
        uint256 variation = sumAbs / 2;
        if (variation > BPS) variation = BPS;
        return variation * SCORE_SCALE / BPS;
    }

    /// @dev Equal-weight mean of `|width - targetWidth| / maxWidthForPenalty` over the legs, each
    ///      clamped to `SCORE_SCALE`. Tick counts are integers, so the mean truncates by at most one
    ///      wei of score per leg.
    function _widthPenalty(PortfolioTypes.PositionPlan[] memory plans, Params memory params)
        private
        pure
        returns (uint256)
    {
        uint256 normaliser = params.maxWidthForPenalty;
        if (normaliser == 0) return 0;
        uint256 count = plans.length;
        uint256 sum;
        for (uint256 i; i < count; ++i) {
            int256 width = int256(plans[i].tickUpper) - int256(plans[i].tickLower);
            int256 delta = width - int256(uint256(params.targetWidthTicks));
            if (delta < 0) delta = -delta;
            uint256 penalty = (uint256(delta) * SCORE_SCALE) / normaliser;
            if (penalty > SCORE_SCALE) penalty = SCORE_SCALE;
            sum += penalty;
        }
        return sum / count;
    }

    /// @dev Equal-weight mean of `|centre - referenceTick| / maxCenterDeviation` over the legs, each
    ///      clamped. The centre uses the same integer midpoint as V1 (`(lower + upper) / 2`), so the
    ///      frontend reproduces it exactly.
    function _centerPenalty(
        PortfolioTypes.PositionPlan[] memory plans,
        int24[] memory referenceTicks,
        uint32 maxCenterDeviationTicks
    ) private pure returns (uint256) {
        if (maxCenterDeviationTicks == 0) return 0;
        uint256 count = plans.length;
        uint256 sum;
        for (uint256 i; i < count; ++i) {
            int256 center = (int256(plans[i].tickLower) + int256(plans[i].tickUpper)) / 2;
            int256 deviation = center - int256(referenceTicks[i]);
            if (deviation < 0) deviation = -deviation;
            uint256 penalty = (uint256(deviation) * SCORE_SCALE) / maxCenterDeviationTicks;
            if (penalty > SCORE_SCALE) penalty = SCORE_SCALE;
            sum += penalty;
        }
        return sum / count;
    }

    /// @dev `requestedReward / maxKeeperReward`, clamped to `SCORE_SCALE`. `FullMath` keeps the
    ///      512-bit intermediate because both operands are unbounded `uint256` amounts.
    function _rewardPenalty(uint256 requestedReward, uint256 maxKeeperReward) private pure returns (uint256) {
        if (maxKeeperReward == 0) return 0;
        uint256 penalty = FullMath.mulDiv(requestedReward, SCORE_SCALE, maxKeeperReward);
        return penalty > SCORE_SCALE ? SCORE_SCALE : penalty;
    }

    /// @dev Larger of the two portfolio-budget utilisations, in `[0, SCORE_SCALE]`. A plan that uses
    ///      half of a cap scores half; a plan at a cap scores the maximum. Token amounts of the two
    ///      currencies are never combined, so no price is involved.
    function _budgetPenalty(uint256 total0, uint256 total1, Params memory params) private pure returns (uint256) {
        uint256 util0 =
            params.maxPortfolioAmount0 == 0 ? 0 : FullMath.mulDiv(total0, SCORE_SCALE, params.maxPortfolioAmount0);
        uint256 util1 =
            params.maxPortfolioAmount1 == 0 ? 0 : FullMath.mulDiv(total1, SCORE_SCALE, params.maxPortfolioAmount1);
        if (util0 > SCORE_SCALE) util0 = SCORE_SCALE;
        if (util1 > SCORE_SCALE) util1 = SCORE_SCALE;
        return util0 > util1 ? util0 : util1;
    }

    // ------------------------------------------------------------------ internals

    function _validateWeights(Weights memory w) private pure {
        if (
            w.allocation > MAX_WEIGHT || w.width > MAX_WEIGHT || w.center > MAX_WEIGHT || w.reward > MAX_WEIGHT
                || w.budget > MAX_WEIGHT
        ) revert InvalidScoringWeights();
        if (uint256(w.allocation) + w.width + w.center + w.reward + w.budget != uint256(WEIGHT_SCALE)) {
            revert InvalidScoringWeights();
        }
    }
}
