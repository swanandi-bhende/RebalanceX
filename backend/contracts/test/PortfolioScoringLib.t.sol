// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";

import {PortfolioScoringLib} from "../src/portfolio/PortfolioScoringLib.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";

/// @dev The library is `internal`, so the tests call it through a harness that keeps the exact
///      function shapes and does no arithmetic of its own.
contract PortfolioScoringHarness {
    function score(
        PortfolioTypes.PositionPlan[] calldata plans,
        uint16[] calldata targetWeightsBps,
        int24[] calldata referenceTicks,
        uint256 total0,
        uint256 total1,
        uint256 requestedReward,
        PortfolioScoringLib.Params calldata params
    ) external pure returns (PortfolioScoringLib.Breakdown memory) {
        return PortfolioScoringLib.score(
            plans, targetWeightsBps, referenceTicks, total0, total1, requestedReward, params
        );
    }

    function computeScore(PortfolioScoringLib.Breakdown calldata b) external pure returns (uint256) {
        PortfolioScoringLib.Breakdown memory breakdown = b;
        return PortfolioScoringLib.computeScore(breakdown);
    }

    function isBetter(PortfolioScoringLib.Rank calldata a, PortfolioScoringLib.Rank calldata b)
        external
        pure
        returns (bool)
    {
        PortfolioScoringLib.Rank memory first = a;
        PortfolioScoringLib.Rank memory second = b;
        return PortfolioScoringLib.isBetter(first, second);
    }
}

/// @notice Portfolio scoring: exact arithmetic, bounds, weight validation, determinism, tie-breaks
///         and the documented aggregation rules.
contract PortfolioScoringLibTest is Test {
    uint256 constant SCALE = 1e18;
    uint32 constant WEIGHT_SCALE = 1_000_000;

    PortfolioScoringHarness harness;

    function setUp() public {
        harness = new PortfolioScoringHarness();
    }

    // ------------------------------------------------------------------ components

    function test_PerfectPlanScoresZero() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(2, 1200, 0);
        PortfolioScoringLib.Breakdown memory b = _score(plans, _targets(2, 5_000), _refs(2, 0), 0, 0, 0, _params());

        assertEq(b.allocationPenalty, 0);
        assertEq(b.widthPenalty, 0);
        assertEq(b.centerPenalty, 0);
        assertEq(b.rewardPenalty, 0);
        assertEq(b.budgetPenalty, 0);
        assertEq(b.score, 0, "a plan that matches every preference scores zero");
    }

    function test_AllocationPenaltyIsTotalVariation() public view {
        // sum |diff| = 2_000 bps, so half the portfolio has to move: 1_000 bps = 10%.
        PortfolioTypes.PositionPlan[] memory plans = _plans(2, 1200, 0);
        plans[0].targetWeightBps = 6_000;
        plans[1].targetWeightBps = 4_000;
        PortfolioScoringLib.Breakdown memory b = _score(plans, _targets(2, 5_000), _refs(2, 0), 0, 0, 0, _params());
        assertEq(b.allocationPenalty, 1e17, "1_000 bps of 10_000");

        // Fully disjoint allocations: 10_000 bps of movement, the maximum.
        plans = _plans(2, 1200, 0);
        plans[0].targetWeightBps = 10_000;
        plans[1].targetWeightBps = 0;
        uint16[] memory targets = new uint16[](2);
        targets[0] = 0;
        targets[1] = 10_000;
        b = _score(plans, targets, _refs(2, 0), 0, 0, 0, _params());
        assertEq(b.allocationPenalty, SCALE, "completely different allocation is the maximum penalty");
    }

    function test_WidthPenaltyAveragesLegsEqually() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(2, 1200, 0);
        // Leg 0: |1_080 - 1_200| / 2_400 = 5e16. Leg 1: |1_440 - 1_200| / 2_400 = 1e17.
        plans[0].tickLower = -540;
        plans[0].tickUpper = 540;
        plans[1].tickLower = -660;
        plans[1].tickUpper = 780;
        PortfolioScoringLib.Params memory params = _params();
        params.targetWidthTicks = 1_080;
        PortfolioScoringLib.Breakdown memory b = _score(plans, _targets(2, 6_000), _refs(2, 0), 0, 0, 0, params);
        assertEq(b.widthPenalty, 7.5e16, "(5e16 + 1e17) / 2");
    }

    function test_WidthPenaltyClampsAboveTheNormaliser() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(1, 6000, 0);
        PortfolioScoringLib.Breakdown memory b = _score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 0, _params());
        // |6_000 - 1_200| / 2_400 = 2e18, clamped to the scale.
        assertEq(b.widthPenalty, SCALE);
        assertGt(b.score, 0, "the clamped width component carries its weight");
        assertLe(b.score, SCALE);
    }

    function test_CenterPenaltyUsesIntegerMidpoint() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(1, 1200, 0);
        plans[0].tickLower = -540;
        plans[0].tickUpper = 660; // centre 60
        PortfolioScoringLib.Breakdown memory b = _score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 0, _params());
        assertEq(b.centerPenalty, 2e17, "60 / 300");

        b = _score(plans, _targets(1, 6_000), _refs(1, 60), 0, 0, 0, _params());
        assertEq(b.centerPenalty, 0, "centre equal to the reference");

        b = _score(plans, _targets(1, 6_000), _refs(1, -540), 0, 0, 0, _params());
        assertEq(b.centerPenalty, SCALE, "600 / 300 clamps at the scale");
    }

    function test_RewardPenaltyBoundaries() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(1, 1200, 0);
        assertEq(_score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 0, _params()).rewardPenalty, 0);
        assertEq(
            _score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 5e17, _params()).rewardPenalty, 5e17, "half the cap"
        );
        assertEq(
            _score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 2e18, _params()).rewardPenalty,
            SCALE,
            "above the cap clamps instead of overflowing"
        );
        assertEq(
            _score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, type(uint256).max, _params()).rewardPenalty,
            SCALE,
            "an unbounded reward still clamps"
        );
    }

    function test_BudgetPenaltyUsesTheLargerLeg() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(1, 1200, 0);
        PortfolioScoringLib.Breakdown memory b =
            _score(plans, _targets(1, 6_000), _refs(1, 0), 50e18, 25e18, 0, _params());
        assertEq(b.budgetPenalty, 5e17, "token0 uses half of a 100-token cap");

        b = _score(plans, _targets(1, 6_000), _refs(1, 0), 50e18, 100e18, 0, _params());
        assertEq(b.budgetPenalty, SCALE, "token1 at the cap dominates");

        b = _score(plans, _targets(1, 6_000), _refs(1, 0), 200e18, 0, 0, _params());
        assertEq(b.budgetPenalty, SCALE, "above the cap clamps");
    }

    /// @dev Every weight component is a documented switch: a zero normaliser disables its component
    ///      rather than dividing by zero or reporting a misleading penalty.
    function test_ZeroNormalisersDisableComponents() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(1, 6000, 0);
        PortfolioScoringLib.Params memory params = _params();
        params.maxWidthForPenalty = 0;
        params.maxCenterDeviationTicks = 0;
        params.maxKeeperReward = 0;
        params.maxPortfolioAmount0 = 0;
        params.maxPortfolioAmount1 = 0;

        PortfolioScoringLib.Breakdown memory b =
            _score(plans, _targets(1, 10_000), _refs(1, 0), 1e24, 1e24, 1e24, params);
        assertEq(b.allocationPenalty, 0, "targets were supplied, but this plan matches them");
        assertEq(b.widthPenalty, 0);
        assertEq(b.centerPenalty, 0);
        assertEq(b.rewardPenalty, 0);
        assertEq(b.budgetPenalty, 0);
        assertEq(b.score, 0);
    }

    function test_EmptyTargetsDisableAllocationComponent() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(2, 1200, 0);
        plans[0].targetWeightBps = 9_000;
        plans[1].targetWeightBps = 1_000;
        PortfolioScoringLib.Breakdown memory b = _score(plans, new uint16[](0), _refs(2, 0), 0, 0, 0, _params());
        assertEq(b.allocationPenalty, 0, "no configured targets means no allocation preference");
    }

    function test_ScoreIsBoundedForExtremeInputs() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(4, 1200, 0);
        for (uint256 i; i < 4; ++i) {
            plans[i].tickLower = -887_272;
            plans[i].tickUpper = 887_272;
        }
        PortfolioScoringLib.Params memory params = _params();
        params.targetWidthTicks = 1_200;
        params.maxWidthForPenalty = 1;
        params.maxCenterDeviationTicks = 1;
        PortfolioScoringLib.Breakdown memory b = _score(
            plans,
            _targets(4, 2_500),
            _refs(4, -887_272),
            type(uint256).max,
            type(uint256).max,
            type(uint256).max,
            params
        );

        assertEq(b.widthPenalty, SCALE);
        assertEq(b.centerPenalty, SCALE);
        assertEq(b.rewardPenalty, SCALE);
        assertEq(b.budgetPenalty, SCALE);
        assertLe(b.score, SCALE, "the weighted score can never exceed the scale");
    }

    // ------------------------------------------------------------------ combination

    function test_WeightedScoreIsExact() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(2, 1200, 0);
        PortfolioScoringLib.Params memory params = _params();
        params.targetWidthTicks = 1_080;
        params.weights = _weights(200_000, 200_000, 200_000, 300_000, 100_000);

        // allocation 1e17, width 5e16, centre 0, reward 2e17, budget 5e17.
        PortfolioScoringLib.Breakdown memory b =
            _score(plans, _targets(2, 6_000), _refs(2, 0), 50e18, 25e18, 2e17, params);

        assertEq(b.allocationPenalty, 1e17);
        assertEq(b.widthPenalty, 5e16);
        assertEq(b.centerPenalty, 0);
        assertEq(b.rewardPenalty, 2e17);
        assertEq(b.budgetPenalty, 5e17);

        uint256 expected = (1e17 * 200_000 + 5e16 * 200_000 + 0 + 2e17 * 300_000 + 5e17 * 100_000) / WEIGHT_SCALE;
        assertEq(expected, 1.4e17);
        assertEq(b.score, expected);

        // The breakdown carries the weights that were applied, so it is readable on its own.
        assertEq(b.allocationWeight, 200_000);
        assertEq(b.widthWeight, 200_000);
        assertEq(b.centerWeight, 200_000);
        assertEq(b.rewardWeight, 300_000);
        assertEq(b.budgetWeight, 100_000);
        assertEq(b.weightScale, WEIGHT_SCALE);
    }

    function test_ScoreIsDeterministic() public {
        PortfolioTypes.PositionPlan[] memory plans = _plans(2, 1200, 0);
        PortfolioScoringLib.Params memory params = _params();

        PortfolioScoringLib.Breakdown memory first =
            _score(plans, _targets(2, 6_000), _refs(2, 0), 50e18, 25e18, 2e17, params);
        PortfolioScoringLib.Breakdown memory second =
            _score(plans, _targets(2, 6_000), _refs(2, 0), 50e18, 25e18, 2e17, params);
        assertEq(first.score, second.score);
        assertEq(first.allocationPenalty, second.allocationPenalty);
        assertEq(first.widthPenalty, second.widthPenalty);
        assertEq(first.centerPenalty, second.centerPenalty);
        assertEq(first.rewardPenalty, second.rewardPenalty);
        assertEq(first.budgetPenalty, second.budgetPenalty);

        // A second harness instance is a different contract, and still produces the same numbers.
        PortfolioScoringHarness other = new PortfolioScoringHarness();
        PortfolioScoringLib.Breakdown memory third =
            other.score(plans, _targets(2, 6_000), _refs(2, 0), 50e18, 25e18, 2e17, params);
        assertEq(third.score, first.score);
    }

    // ------------------------------------------------------------------ weights

    function test_WeightsMustSumToOneMillion() public {
        PortfolioTypes.PositionPlan[] memory plans = _plans(1, 1200, 0);
        PortfolioScoringLib.Params memory params = _params();
        params.weights = _weights(200_000, 200_000, 200_000, 300_000, 99_999);
        vm.expectRevert(PortfolioScoringLib.InvalidScoringWeights.selector);
        this.score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 0, params);
    }

    function test_WeightAboveMaximumIsRejected() public {
        PortfolioTypes.PositionPlan[] memory plans = _plans(1, 1200, 0);
        PortfolioScoringLib.Params memory params = _params();
        // 500_001 + 100_000 * 4 = 900_001, so the sum is wrong too; the cap is checked first.
        params.weights = _weights(500_001, 125_000, 125_000, 125_000, 124_999);
        vm.expectRevert(PortfolioScoringLib.InvalidScoringWeights.selector);
        this.score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 0, params);

        // A legal sum cannot hide an oversized weight either.
        params.weights = _weights(500_001, 200_000, 100_000, 100_000, 99_999);
        vm.expectRevert(PortfolioScoringLib.InvalidScoringWeights.selector);
        this.score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 0, params);
    }

    function test_ComponentAboveScaleIsRejected() public {
        PortfolioScoringLib.Breakdown memory b;
        b.weightScale = WEIGHT_SCALE;
        b.allocationWeight = 200_000;
        b.widthWeight = 200_000;
        b.centerWeight = 200_000;
        b.rewardWeight = 300_000;
        b.budgetWeight = 100_000;
        b.widthPenalty = SCALE + 1;
        vm.expectRevert(PortfolioScoringLib.InvalidScoreComponent.selector);
        harness.computeScore(b);
    }

    function test_BreakdownRecomputesToItsScore() public view {
        PortfolioTypes.PositionPlan[] memory plans = _plans(2, 1200, 0);
        PortfolioScoringLib.Breakdown memory b =
            _score(plans, _targets(2, 6_000), _refs(2, 0), 50e18, 25e18, 2e17, _params());
        assertEq(harness.computeScore(b), b.score, "the exposed breakdown is self-consistent");
    }

    // ------------------------------------------------------------------ inputs

    function test_InvalidInputsAreRejected() public {
        PortfolioScoringLib.Params memory params = _params();

        vm.expectRevert(PortfolioScoringLib.InvalidScoringInput.selector);
        this.score(_plans(0, 1200, 0), new uint16[](0), new int24[](0), 0, 0, 0, params);

        vm.expectRevert(PortfolioScoringLib.InvalidScoringInput.selector);
        this.score(_plans(5, 1200, 0), _targets(5, 2_000), _refs(5, 0), 0, 0, 0, params);

        vm.expectRevert(PortfolioScoringLib.InvalidScoringInput.selector);
        this.score(_plans(2, 1200, 0), _targets(1, 6_000), _refs(2, 0), 0, 0, 0, params);

        vm.expectRevert(PortfolioScoringLib.InvalidScoringInput.selector);
        this.score(_plans(2, 1200, 0), _targets(2, 6_000), _refs(1, 0), 0, 0, 0, params);

        PortfolioTypes.PositionPlan[] memory plans = _plans(1, 1200, 0);
        plans[0].targetWeightBps = 10_001;
        vm.expectRevert(PortfolioScoringLib.InvalidScoringInput.selector);
        this.score(plans, _targets(1, 6_000), _refs(1, 0), 0, 0, 0, params);

        plans = _plans(1, 1200, 0);
        uint16[] memory badTargets = new uint16[](1);
        badTargets[0] = 10_001;
        vm.expectRevert(PortfolioScoringLib.InvalidScoringInput.selector);
        this.score(plans, badTargets, _refs(1, 0), 0, 0, 0, params);
    }

    // ------------------------------------------------------------------ tie-breaks

    function test_EqualScoreTieBreaksAreTotalAndOrdered() public view {
        PortfolioScoringLib.Rank memory a = _rank();
        PortfolioScoringLib.Rank memory b = _rank();

        assertFalse(harness.isBetter(a, b), "identical ranks are not strictly better");
        assertFalse(harness.isBetter(b, a));

        b.requestedReward = 6e17;
        assertTrue(harness.isBetter(a, b), "lower reward wins at equal score");
        assertFalse(harness.isBetter(b, a));

        b = _rank();
        b.proposalDeadline = 200;
        assertTrue(harness.isBetter(a, b), "earlier proposal deadline wins");
        assertFalse(harness.isBetter(b, a));

        b = _rank();
        b.keeper = address(0xB);
        assertTrue(harness.isBetter(a, b), "lower keeper address wins");
        assertFalse(harness.isBetter(b, a));

        b = _rank();
        b.planHash = keccak256("later");
        assertTrue(harness.isBetter(a, b), "lower plan hash completes the order");
        assertFalse(harness.isBetter(b, a));

        // Score dominates every tie-breaker.
        b = _rank();
        b.score = 1;
        b.requestedReward = type(uint256).max;
        b.keeper = address(type(uint160).max);
        assertTrue(harness.isBetter(b, a), "a lower score always wins");
    }

    // ------------------------------------------------------------------ helpers

    function _params() private pure returns (PortfolioScoringLib.Params memory params) {
        params.targetWidthTicks = 1_200;
        params.maxWidthForPenalty = 2_400;
        params.maxCenterDeviationTicks = 300;
        params.maxKeeperReward = 1e18;
        params.maxPortfolioAmount0 = 100e18;
        params.maxPortfolioAmount1 = 100e18;
        params.weights = _weights(200_000, 200_000, 200_000, 300_000, 100_000);
    }

    function _weights(uint32 allocation, uint32 width, uint32 center, uint32 reward, uint32 budget)
        private
        pure
        returns (PortfolioScoringLib.Weights memory)
    {
        return PortfolioScoringLib.Weights({
            allocation: allocation, width: width, center: center, reward: reward, budget: budget
        });
    }

    /// @dev `count` legs of the given tick width, all centred on 0 and weighted 60/40 for two legs.
    function _plans(uint256 count, int24 width, int24 center)
        private
        pure
        returns (PortfolioTypes.PositionPlan[] memory plans)
    {
        plans = new PortfolioTypes.PositionPlan[](count);
        for (uint256 i; i < count; ++i) {
            plans[i] = PortfolioTypes.PositionPlan({
                slot: uint8(i),
                vault: address(0),
                tickLower: center - width / 2,
                tickUpper: center + width / 2,
                referenceTick: 0,
                maxTickDrift: 0,
                targetWeightBps: count == 0 ? 0 : uint16(10_000 / count),
                targetLiquidity: 0,
                amount0: 0,
                amount1: 0
            });
        }
    }

    function _targets(uint256 count, uint16 weight) private pure returns (uint16[] memory targets) {
        targets = new uint16[](count);
        for (uint256 i; i < count; ++i) {
            targets[i] = weight;
        }
    }

    function _refs(uint256 count, int24 referenceTick) private pure returns (int24[] memory refs) {
        refs = new int24[](count);
        for (uint256 i; i < count; ++i) {
            refs[i] = referenceTick;
        }
    }

    function _rank() private pure returns (PortfolioScoringLib.Rank memory) {
        return PortfolioScoringLib.Rank({
            score: 1e17, requestedReward: 5e17, proposalDeadline: 100, keeper: address(0xA), planHash: keccak256("a")
        });
    }

    function _score(
        PortfolioTypes.PositionPlan[] memory plans,
        uint16[] memory targets,
        int24[] memory refs,
        uint256 total0,
        uint256 total1,
        uint256 reward,
        PortfolioScoringLib.Params memory params
    ) private view returns (PortfolioScoringLib.Breakdown memory) {
        return harness.score(plans, targets, refs, total0, total1, reward, params);
    }

    function score(
        PortfolioTypes.PositionPlan[] calldata plans,
        uint16[] calldata targets,
        int24[] calldata refs,
        uint256 total0,
        uint256 total1,
        uint256 reward,
        PortfolioScoringLib.Params calldata params
    ) external view returns (PortfolioScoringLib.Breakdown memory) {
        return harness.score(plans, targets, refs, total0, total1, reward, params);
    }
}
