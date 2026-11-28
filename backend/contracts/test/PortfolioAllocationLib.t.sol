// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SqrtPriceMath} from "v4-core/src/libraries/SqrtPriceMath.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";

import {PortfolioAllocationLib} from "../src/portfolio/PortfolioAllocationLib.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";

/// @notice Allocation and risk arithmetic: boundaries, rounding, zero liquidity, maximum values,
///         overflow, invalid weight configurations and token conservation.
contract PortfolioAllocationLibTest is Test {
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint256 constant Q96 = 1 << 96;
    int24 constant TICK_LOWER = -600;
    int24 constant TICK_UPPER = 600;
    uint128 constant LIQUIDITY = 1e18;

    // ------------------------------------------------------------------ position capital

    function test_AmountsAtRangeLowerIsAllToken0() public pure {
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(TICK_LOWER);
        (uint256 amount0, uint256 amount1) =
            PortfolioAllocationLib.positionAmounts(LIQUIDITY, TICK_LOWER, TICK_UPPER, sqrtLower);
        (uint256 bound0, uint256 bound1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);

        assertEq(amount1, 0, "no token1 at the lower boundary");
        assertEq(amount0, bound0, "full token0 bound at the lower boundary");
        assertGt(bound1, 0);
    }

    function test_AmountsAtRangeUpperIsAllToken1() public pure {
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(TICK_UPPER);
        (uint256 amount0, uint256 amount1) =
            PortfolioAllocationLib.positionAmounts(LIQUIDITY, TICK_LOWER, TICK_UPPER, sqrtUpper);
        (uint256 bound0, uint256 bound1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);

        assertEq(amount0, 0, "no token0 at the upper boundary");
        assertEq(amount1, bound1, "full token1 bound at the upper boundary");
        assertGt(bound0, 0);
    }

    function test_BoundsCoverEveryInRangePrice() public pure {
        (uint256 bound0, uint256 bound1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);
        uint160[5] memory prices = [
            TickMath.getSqrtPriceAtTick(TICK_LOWER),
            TickMath.getSqrtPriceAtTick(-300),
            SQRT_PRICE_1_1,
            TickMath.getSqrtPriceAtTick(300),
            TickMath.getSqrtPriceAtTick(TICK_UPPER)
        ];
        for (uint256 i; i < prices.length; ++i) {
            (uint256 amount0, uint256 amount1) =
                PortfolioAllocationLib.positionAmounts(LIQUIDITY, TICK_LOWER, TICK_UPPER, prices[i]);
            assertLe(amount0, bound0, "token0 within bound");
            assertLe(amount1, bound1, "token1 within bound");
        }
    }

    function test_AmountsOutsideRangeCollapseToOneLeg() public pure {
        uint160 belowLower = uint160(TickMath.MIN_SQRT_PRICE);
        (uint256 amount0,) = PortfolioAllocationLib.positionAmounts(LIQUIDITY, TICK_LOWER, TICK_UPPER, belowLower);
        (uint256 bound0,) = PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);
        assertEq(amount0, bound0, "below the range holds the token0 bound");

        uint160 aboveUpper = uint160(TickMath.MAX_SQRT_PRICE);
        (, uint256 amount1) = PortfolioAllocationLib.positionAmounts(LIQUIDITY, TICK_LOWER, TICK_UPPER, aboveUpper);
        (, uint256 bound1) = PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);
        assertEq(amount1, bound1, "above the range holds the token1 bound");
    }

    function test_ZeroLiquidityIsZero() public pure {
        (uint256 amount0, uint256 amount1) =
            PortfolioAllocationLib.positionAmounts(0, TICK_LOWER, TICK_UPPER, SQRT_PRICE_1_1);
        assertEq(amount0, 0);
        assertEq(amount1, 0);

        (uint256 bound0, uint256 bound1) = PortfolioAllocationLib.positionAmountBounds(0, TICK_LOWER, TICK_UPPER);
        assertEq(bound0, 0);
        assertEq(bound1, 0);
    }

    function test_AmountsRoundUpByAtMostOneWei() public pure {
        uint160 sqrtPrice = SQRT_PRICE_1_1;
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(TICK_UPPER);
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(TICK_LOWER);

        (uint256 amount0, uint256 amount1) =
            PortfolioAllocationLib.positionAmounts(LIQUIDITY, TICK_LOWER, TICK_UPPER, sqrtPrice);

        uint256 down0 = SqrtPriceMath.getAmount0Delta(sqrtPrice, sqrtUpper, LIQUIDITY, false);
        uint256 down1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtPrice, LIQUIDITY, false);

        assertGe(amount0, down0);
        assertLe(amount0 - down0, 1, "amount0 rounding is at most one wei");
        assertGe(amount1, down1);
        assertLe(amount1 - down1, 1, "amount1 rounding is at most one wei");
    }

    function test_MaximumLiquidityDoesNotOverflow() public pure {
        (uint256 bound0, uint256 bound1) =
            PortfolioAllocationLib.positionAmountBounds(type(uint128).max, TICK_LOWER, TICK_UPPER);
        assertGt(bound0, 0);
        assertGt(bound1, 0);
        assertLt(bound0, 1 << 192);
        assertLt(bound1, 1 << 192);

        (uint256 amount0, uint256 amount1) =
            PortfolioAllocationLib.positionAmounts(type(uint128).max, TICK_LOWER, TICK_UPPER, SQRT_PRICE_1_1);
        assertLe(amount0, bound0);
        assertLe(amount1, bound1);
    }

    function test_InvalidRangesRevert() public {
        vm.expectRevert(PortfolioAllocationLib.InvalidInput.selector);
        this.bounds(LIQUIDITY, 10, 10);

        vm.expectRevert(PortfolioAllocationLib.InvalidInput.selector);
        this.bounds(LIQUIDITY, 10, 5);

        vm.expectRevert();
        this.bounds(LIQUIDITY, TickMath.MIN_TICK - 1, TICK_UPPER);

        vm.expectRevert();
        this.bounds(LIQUIDITY, TICK_LOWER, TickMath.MAX_TICK + 1);
    }

    // ------------------------------------------------------------------ allocation

    function test_CurrentAllocationSumsPositions() public pure {
        uint128[] memory liquidity = new uint128[](2);
        int24[] memory lower = new int24[](2);
        int24[] memory upper = new int24[](2);
        uint160[] memory prices = new uint160[](2);
        for (uint256 i; i < 2; ++i) {
            liquidity[i] = LIQUIDITY;
            lower[i] = TICK_LOWER;
            upper[i] = TICK_UPPER;
            prices[i] = SQRT_PRICE_1_1;
        }

        PortfolioAllocationLib.Totals memory totals =
            PortfolioAllocationLib.currentAllocation(liquidity, lower, upper, prices);
        (uint256 single0, uint256 single1) =
            PortfolioAllocationLib.positionAmounts(LIQUIDITY, TICK_LOWER, TICK_UPPER, SQRT_PRICE_1_1);

        assertEq(totals.amount0, single0 * 2);
        assertEq(totals.amount1, single1 * 2);
    }

    function test_CurrentAllocationWithZeroPositions() public pure {
        PortfolioAllocationLib.Totals memory totals = PortfolioAllocationLib.currentAllocation(
            new uint128[](0), new int24[](0), new int24[](0), new uint160[](0)
        );
        assertEq(totals.amount0, 0);
        assertEq(totals.amount1, 0);
    }

    function test_CurrentAllocationRejectsLengthMismatch() public {
        uint128[] memory liquidity = new uint128[](2);
        vm.expectRevert(PortfolioAllocationLib.InvalidInput.selector);
        this.current(liquidity, new int24[](1), new int24[](2), new uint160[](2));
    }

    function test_EffectiveAmountsUseWorstCaseCapital() public pure {
        PortfolioTypes.PositionPlan[] memory plans = new PortfolioTypes.PositionPlan[](2);
        uint128[] memory liquidity = new uint128[](2);
        (uint256 bound0, uint256 bound1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);

        // Slot 0 under-declares: the bound wins so declared capital can never hide exposure.
        plans[0] = PortfolioTypes.PositionPlan({
            slot: 0,
            vault: address(0),
            mandateId: bytes32(0),
            tickLower: TICK_LOWER,
            tickUpper: TICK_UPPER,
            referenceTick: 0,
            maxTickDrift: 0,
            targetWeightBps: 6_000,
            targetLiquidity: 0,
            amount0: 1,
            amount1: 1
        });
        liquidity[0] = LIQUIDITY;

        // Slot 1 over-declares: the declaration wins, keeping the check conservative both ways.
        plans[1] = PortfolioTypes.PositionPlan({
            slot: 1,
            vault: address(0),
            mandateId: bytes32(0),
            tickLower: TICK_LOWER,
            tickUpper: TICK_UPPER,
            referenceTick: 0,
            maxTickDrift: 0,
            targetWeightBps: 4_000,
            targetLiquidity: LIQUIDITY,
            amount0: type(uint128).max,
            amount1: type(uint128).max
        });
        liquidity[1] = LIQUIDITY;

        (uint256[] memory amount0, uint256[] memory amount1) = PortfolioAllocationLib.effectiveAmounts(plans, liquidity);
        assertEq(amount0[0], bound0);
        assertEq(amount1[0], bound1);
        assertEq(amount0[1], type(uint128).max);

        PortfolioAllocationLib.Totals memory totals = PortfolioAllocationLib.proposedAllocation(plans, liquidity);
        assertEq(totals.amount0, bound0 + type(uint128).max);
        assertEq(totals.amount1, bound1 + type(uint128).max);
    }

    function test_EffectiveAmountsRejectEmptyAndMismatched() public {
        PortfolioTypes.PositionPlan[] memory plans = new PortfolioTypes.PositionPlan[](1);
        vm.expectRevert(PortfolioAllocationLib.InvalidInput.selector);
        this.effective(plans, new uint128[](0));
    }

    function test_EffectiveLiquidityUsesTheLargerSide() public pure {
        assertEq(PortfolioAllocationLib.effectiveLiquidity(0, 0), 0);
        assertEq(PortfolioAllocationLib.effectiveLiquidity(5, 3), 5, "current capital wins");
        assertEq(PortfolioAllocationLib.effectiveLiquidity(3, 5), 5, "target capital wins");
        assertEq(PortfolioAllocationLib.effectiveLiquidity(5, 5), 5);
        assertEq(PortfolioAllocationLib.effectiveLiquidity(type(uint128).max, type(uint128).max), type(uint128).max);
    }

    function test_EffectiveAmountBoundsFollowTargetLiquidity() public pure {
        (uint256 current0, uint256 current1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);
        (uint256 grown0, uint256 grown1) =
            PortfolioAllocationLib.effectiveAmountBounds(LIQUIDITY, LIQUIDITY * 10, TICK_LOWER, TICK_UPPER);
        (uint256 target0, uint256 target1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY * 10, TICK_LOWER, TICK_UPPER);
        assertEq(grown0, target0, "growth is bounded by the target");
        assertEq(grown1, target1);
        assertGt(grown0, current0);

        // A target below current capital never lowers the bound.
        (uint256 shrunk0, uint256 shrunk1) =
            PortfolioAllocationLib.effectiveAmountBounds(LIQUIDITY, 1, TICK_LOWER, TICK_UPPER);
        assertEq(shrunk0, current0);
        assertEq(shrunk1, current1);

        // Zero on both sides is zero, not a revert.
        (uint256 zero0, uint256 zero1) = PortfolioAllocationLib.effectiveAmountBounds(0, 0, TICK_LOWER, TICK_UPPER);
        assertEq(zero0, 0);
        assertEq(zero1, 0);
    }

    function test_EffectiveAmountsGrowWithTargetLiquidity() public pure {
        PortfolioTypes.PositionPlan[] memory plans = new PortfolioTypes.PositionPlan[](1);
        uint128[] memory liquidity = new uint128[](1);
        liquidity[0] = LIQUIDITY;
        (uint256 currentBound0, uint256 currentBound1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);

        // Declares exactly the current capital but targets ten times the liquidity.
        plans[0] = PortfolioTypes.PositionPlan({
            slot: 0,
            vault: address(0),
            mandateId: bytes32(0),
            tickLower: TICK_LOWER,
            tickUpper: TICK_UPPER,
            referenceTick: 0,
            maxTickDrift: 0,
            targetWeightBps: 10_000,
            targetLiquidity: LIQUIDITY * 10,
            amount0: uint128(currentBound0),
            amount1: uint128(currentBound1)
        });

        (uint256[] memory amount0, uint256[] memory amount1) = PortfolioAllocationLib.effectiveAmounts(plans, liquidity);
        (uint256 targetBound0, uint256 targetBound1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY * 10, TICK_LOWER, TICK_UPPER);
        assertEq(amount0[0], targetBound0, "the growth bound wins over the declaration");
        assertEq(amount1[0], targetBound1);

        PortfolioAllocationLib.Totals memory totals = PortfolioAllocationLib.proposedAllocation(plans, liquidity);
        assertEq(totals.amount0, targetBound0);
        assertEq(totals.amount1, targetBound1);
    }

    function test_IsUnderDeclared() public pure {
        assertTrue(PortfolioAllocationLib.isUnderDeclared(0, 0, 1, 1));
        assertTrue(PortfolioAllocationLib.isUnderDeclared(10, 0, 10, 1));
        assertTrue(PortfolioAllocationLib.isUnderDeclared(0, 10, 1, 10));
        assertFalse(PortfolioAllocationLib.isUnderDeclared(10, 10, 10, 10));
        assertFalse(PortfolioAllocationLib.isUnderDeclared(11, 11, 10, 10));
    }

    // ------------------------------------------------------------------ budgets

    function test_PoolBudgetBoundaryIsInclusive() public pure {
        assertFalse(PortfolioAllocationLib.exceedsPoolBudget(100, 100, 100, 100));
        assertTrue(PortfolioAllocationLib.exceedsPoolBudget(101, 100, 100, 100));
        assertTrue(PortfolioAllocationLib.exceedsPoolBudget(100, 101, 100, 100));
        assertTrue(PortfolioAllocationLib.exceedsPoolBudget(1, 1, 0, 0));
    }

    function test_PortfolioBudgetBoundaryIsInclusive() public pure {
        assertFalse(PortfolioAllocationLib.exceedsPortfolioBudget(1e30, 1e30, 1e30, 1e30));
        assertTrue(PortfolioAllocationLib.exceedsPortfolioBudget(1e30 + 1, 0, 1e30, 1e30));
        assertFalse(PortfolioAllocationLib.exceedsPortfolioBudget(type(uint256).max, 0, type(uint256).max, 0));
    }

    function test_PositionLimitBoundary() public pure {
        assertFalse(PortfolioAllocationLib.withinPositionLimit(0, 4));
        assertTrue(PortfolioAllocationLib.withinPositionLimit(1, 4));
        assertTrue(PortfolioAllocationLib.withinPositionLimit(4, 4));
        assertFalse(PortfolioAllocationLib.withinPositionLimit(5, 4));
        assertFalse(PortfolioAllocationLib.withinPositionLimit(1, 0));
    }

    // ------------------------------------------------------------------ weights

    function test_WeightBpsRoundingAndClamp() public pure {
        assertEq(PortfolioAllocationLib.weightBps(1, 3), 3_333);
        assertEq(PortfolioAllocationLib.weightBps(2, 3), 6_666);
        assertEq(PortfolioAllocationLib.weightBps(3, 3), 10_000);
        assertEq(PortfolioAllocationLib.weightBps(0, 100), 0);
        assertEq(PortfolioAllocationLib.weightBps(5, 0), 0, "zero total has no weight");
        assertEq(PortfolioAllocationLib.weightBps(5, 2), 10_000, "clamped to 100%");
        assertEq(PortfolioAllocationLib.weightBps(type(uint256).max, type(uint256).max), 10_000);
    }

    function test_WeightsVectorAlwaysSumsToTenThousand() public pure {
        uint256[] memory values = new uint256[](3);
        values[0] = 1;
        values[1] = 1;
        values[2] = 1;
        uint16[] memory weights = PortfolioAllocationLib.weightsBps(values);
        assertEq(weights[0], 3_334, "remainder goes to the first largest leg");
        assertEq(weights[1], 3_333);
        assertEq(weights[2], 3_333);
        assertEq(PortfolioAllocationLib.weightSum(weights), 10_000);
    }

    function test_WeightsVectorSimpleSplit() public pure {
        uint256[] memory values = new uint256[](2);
        values[0] = 1;
        values[1] = 2;
        uint16[] memory weights = PortfolioAllocationLib.weightsBps(values);
        assertEq(weights[0], 3_333);
        assertEq(weights[1], 6_667, "remainder goes to the largest leg");
        assertEq(PortfolioAllocationLib.weightSum(weights), 10_000);
    }

    function test_WeightsVectorZeroAndEmpty() public pure {
        uint16[] memory empty = PortfolioAllocationLib.weightsBps(new uint256[](0));
        assertEq(empty.length, 0);

        uint256[] memory zeros = new uint256[](2);
        uint16[] memory weights = PortfolioAllocationLib.weightsBps(zeros);
        assertEq(weights[0], 0);
        assertEq(weights[1], 0);

        uint256[] memory single = new uint256[](1);
        single[0] = 7;
        weights = PortfolioAllocationLib.weightsBps(single);
        assertEq(weights[0], 10_000);
    }

    function test_WeightsVectorRejectsTooManyLegs() public {
        uint256[] memory values = new uint256[](5);
        vm.expectRevert(PortfolioAllocationLib.InvalidInput.selector);
        this.weights(values);
    }

    function test_DeviationBoundaries() public pure {
        assertTrue(PortfolioAllocationLib.withinDeviation(5_000, 6_000, 1_000));
        assertFalse(PortfolioAllocationLib.withinDeviation(4_999, 6_000, 1_000));
        assertTrue(PortfolioAllocationLib.withinDeviation(7_000, 6_000, 1_000));
        assertFalse(PortfolioAllocationLib.withinDeviation(7_001, 6_000, 1_000));
        assertTrue(PortfolioAllocationLib.withinDeviation(6_000, 6_000, 0));
        assertFalse(PortfolioAllocationLib.withinDeviation(6_001, 6_000, 0));
        assertTrue(PortfolioAllocationLib.withinDeviation(0, 500, 10_000), "lower bound saturates at zero");
        assertTrue(PortfolioAllocationLib.withinDeviation(10_000, 500, 10_000));
    }

    function test_AllWithinDeviation() public pure {
        uint16[] memory actual = new uint16[](2);
        uint16[] memory targets = new uint16[](2);
        actual[0] = 5_500;
        actual[1] = 4_500;
        targets[0] = 6_000;
        targets[1] = 4_000;
        assertTrue(PortfolioAllocationLib.allWithinDeviation(actual, targets, 1_000));

        actual[1] = 2_999;
        assertFalse(PortfolioAllocationLib.allWithinDeviation(actual, targets, 1_000));
        assertFalse(PortfolioAllocationLib.allWithinDeviation(new uint16[](1), targets, 1_000), "length mismatch");
    }

    function test_WeightConfigValidation() public pure {
        uint16[] memory weights = new uint16[](2);
        weights[0] = 6_000;
        weights[1] = 4_000;
        assertTrue(PortfolioAllocationLib.isValidWeightConfig(weights, 1_000));
        assertFalse(PortfolioAllocationLib.isValidWeightConfig(weights, 10_001));

        weights[1] = 3_999;
        assertFalse(PortfolioAllocationLib.isValidWeightConfig(weights, 1_000), "sum below 100%");

        uint16[] memory tooBig = new uint16[](1);
        tooBig[0] = 10_001;
        assertFalse(PortfolioAllocationLib.isValidWeightConfig(tooBig, 0));

        assertFalse(PortfolioAllocationLib.isValidWeightConfig(new uint16[](0), 0));

        uint16[] memory tooMany = new uint16[](5);
        for (uint256 i; i < 5; ++i) {
            tooMany[i] = 2_000;
        }
        assertFalse(PortfolioAllocationLib.isValidWeightConfig(tooMany, 0));
    }

    // ------------------------------------------------------------------ conservation

    function test_ConservationWithinRoundingTolerance() public pure {
        uint256 tolerance = PortfolioAllocationLib.roundingTolerance(4);
        assertEq(tolerance, 4);
        assertTrue(PortfolioAllocationLib.isConserved(1_000, 1_004, 500, 497, tolerance));
        assertFalse(PortfolioAllocationLib.isConserved(1_000, 1_005, 500, 500, tolerance));
        assertFalse(PortfolioAllocationLib.isConserved(1_000, 1_000, 500, 505, tolerance));
        assertTrue(PortfolioAllocationLib.isConserved(0, 0, 0, 0, 0), "zero balances conserve");
        assertTrue(PortfolioAllocationLib.isConserved(1_000, 996, 500, 500, tolerance), "deficit is also bounded");
    }

    function test_AbsDiff() public pure {
        assertEq(PortfolioAllocationLib.absDiff(3, 5), 2);
        assertEq(PortfolioAllocationLib.absDiff(5, 3), 2);
        assertEq(PortfolioAllocationLib.absDiff(5, 5), 0);
        assertEq(PortfolioAllocationLib.absDiff(0, type(uint256).max), type(uint256).max);
    }

    // ------------------------------------------------------------------ same-pair value

    function test_Token1ValueAtParity() public pure {
        assertEq(PortfolioAllocationLib.token1Value(1e18, 1e18, SQRT_PRICE_1_1), 2e18);
        assertEq(PortfolioAllocationLib.token1Value(0, 5e18, SQRT_PRICE_1_1), 5e18);
        assertEq(PortfolioAllocationLib.token1Value(5e18, 0, SQRT_PRICE_1_1), 5e18);
        assertEq(PortfolioAllocationLib.token1Value(0, 0, SQRT_PRICE_1_1), 0);
    }

    function test_Token1ValueOverflowReverts() public {
        vm.expectRevert();
        this.value(type(uint256).max, 0, uint160(TickMath.MAX_SQRT_PRICE));
    }

    // ------------------------------------------------------------------ helpers for expectRevert

    function bounds(uint128 liquidity, int24 lower, int24 upper) external pure returns (uint256, uint256) {
        return PortfolioAllocationLib.positionAmountBounds(liquidity, lower, upper);
    }

    function current(
        uint128[] calldata liquidity,
        int24[] calldata lower,
        int24[] calldata upper,
        uint160[] calldata prices
    ) external pure returns (PortfolioAllocationLib.Totals memory) {
        return PortfolioAllocationLib.currentAllocation(liquidity, lower, upper, prices);
    }

    function effective(PortfolioTypes.PositionPlan[] calldata plans, uint128[] calldata liquidity)
        external
        pure
        returns (uint256[] memory, uint256[] memory)
    {
        return PortfolioAllocationLib.effectiveAmounts(plans, liquidity);
    }

    function weights(uint256[] calldata values) external pure returns (uint16[] memory) {
        return PortfolioAllocationLib.weightsBps(values);
    }

    function value(uint256 amount0, uint256 amount1, uint160 sqrtPriceX96) external pure returns (uint256) {
        return PortfolioAllocationLib.token1Value(amount0, amount1, sqrtPriceX96);
    }
}
