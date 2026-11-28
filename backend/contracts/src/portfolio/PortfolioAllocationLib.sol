// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "v4-core/src/libraries/FullMath.sol";
import {SqrtPriceMath} from "v4-core/src/libraries/SqrtPriceMath.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";

import {PortfolioTypes} from "./PortfolioTypes.sol";

/// @title PortfolioAllocationLib
/// @notice Pure allocation and risk arithmetic for V2 portfolios: position capital, current and
///         proposed allocation, per-pool and portfolio budgets, token conservation, weights.
/// @dev Deliberate design rules:
///      - Every function is `internal pure` (except none), so the vault, the mandate registry, the
///        frontend and keeper agents can reproduce the same numbers from the same inputs.
///      - `positionAmountBounds` needs no price at all. It is the worst-case token split of a
///        position over its tick range, derived from the range endpoints only, so it upper-bounds
///        whatever the position can hold and can never be lowered by under-declaring a price.
///      - `positionAmounts` takes the pool's own `sqrtPriceX96`. That price belongs to the
///        portfolio's single token pair, so it is unit-consistent inside one portfolio. It is never
///        used to compare two different assets: no function here treats a pool price as a
///        cross-asset oracle, and no budget check consumes a price.
///      - APR, projected fees and keeper-supplied yield claims are not inputs to any function here.
///      - Amounts round up (conservative for a cap) and weights round down with the remainder given
///        to the largest leg, so the vector still sums to exactly 10,000 bps.
///      - Inputs are bounded: at most `MAX_POSITIONS` legs, weights in `[0, 10_000]`, ticks inside
///        `TickMath` bounds. Token amounts stay below 2^193 for any supported liquidity and range,
///        so accumulator sums cannot overflow; `FullMath` reverts rather than wrapping if an
///        out-of-domain value is supplied to `token1Value`.
library PortfolioAllocationLib {
    /// @dev Basis points in 100%: weights and deviation limits are expressed in these units.
    uint16 internal constant BPS = 10_000;
    /// @dev Matches `PortfolioVault.MAX_POSITIONS`; bounds every loop in this library.
    uint8 internal constant MAX_POSITIONS = 4;
    /// @dev Q96 fixed point used by v4 sqrt prices.
    uint256 internal constant Q96 = 1 << 96;

    /// @notice Token amounts held by one or more positions, in token units of the single pair.
    struct Totals {
        uint256 amount0;
        uint256 amount1;
    }

    /// @notice A caller supplied a length, weight or tick outside the documented domain.
    error InvalidInput();

    // ------------------------------------------------------------------ position capital

    /// @notice Worst-case token split of `liquidity` over `[tickLower, tickUpper]`.
    /// @dev This is the amount the position holds when the price sits at `tickLower` (all token0)
    ///      or `tickUpper` (all token1), i.e. the maximum of each leg over the whole range. A
    ///      position inside the range always holds less of at least one leg, so these values are a
    ///      sound upper bound for budget checks without any price input.
    ///      Both legs round up, which can only tighten a cap, never loosen it.
    function positionAmountBounds(uint128 liquidity, int24 tickLower, int24 tickUpper)
        internal
        pure
        returns (uint256 maxAmount0, uint256 maxAmount1)
    {
        _requireRange(tickLower, tickUpper);
        if (liquidity == 0) return (0, 0);
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(tickUpper);
        maxAmount0 = SqrtPriceMath.getAmount0Delta(sqrtLower, sqrtUpper, liquidity, true);
        maxAmount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtUpper, liquidity, true);
    }

    /// @notice Token split of `liquidity` at `sqrtPriceX96`, rounding both legs up.
    /// @dev Matches v4 `Position` accounting: outside the range one leg is zero and the other is
    ///      the full range amount. `sqrtPriceX96` is the position's own pool price, used only
    ///      inside one token pair; it is not a cross-asset valuation.
    function positionAmounts(uint128 liquidity, int24 tickLower, int24 tickUpper, uint160 sqrtPriceX96)
        internal
        pure
        returns (uint256 amount0, uint256 amount1)
    {
        _requireRange(tickLower, tickUpper);
        if (liquidity == 0) return (0, 0);
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(tickUpper);
        if (sqrtPriceX96 <= sqrtLower) {
            return (SqrtPriceMath.getAmount0Delta(sqrtLower, sqrtUpper, liquidity, true), 0);
        }
        if (sqrtPriceX96 >= sqrtUpper) {
            return (0, SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtUpper, liquidity, true));
        }
        amount0 = SqrtPriceMath.getAmount0Delta(sqrtPriceX96, sqrtUpper, liquidity, true);
        amount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtPriceX96, liquidity, true);
    }

    // ------------------------------------------------------------------ allocation

    /// @notice Current token totals across the portfolio's positions.
    /// @param liquidity One liquidity value per position.
    /// @param tickLower One lower tick per position.
    /// @param tickUpper One upper tick per position.
    /// @param sqrtPriceX96 One pool price per position, from that position's own pool.
    function currentAllocation(
        uint128[] memory liquidity,
        int24[] memory tickLower,
        int24[] memory tickUpper,
        uint160[] memory sqrtPriceX96
    ) internal pure returns (Totals memory totals) {
        uint256 count = liquidity.length;
        if (count > MAX_POSITIONS || tickLower.length != count || tickUpper.length != count) revert InvalidInput();
        if (sqrtPriceX96.length != count) revert InvalidInput();
        for (uint256 i; i < count; ++i) {
            (uint256 amount0, uint256 amount1) =
                positionAmounts(liquidity[i], tickLower[i], tickUpper[i], sqrtPriceX96[i]);
            totals.amount0 += amount0;
            totals.amount1 += amount1;
        }
    }

    /// @notice Liquidity a leg is checked against: `max(current on-chain liquidity, target)`.
    /// @dev A plan may grow a position, so current capital alone is not an upper bound on what the
    ///      plan can allocate. Using the larger of the two closes that gap in both directions:
    ///      shrinking cannot hide capital, and growth cannot be financed by under-declaring.
    function effectiveLiquidity(uint128 currentLiquidity, uint128 targetLiquidity) internal pure returns (uint128) {
        return targetLiquidity > currentLiquidity ? targetLiquidity : currentLiquidity;
    }

    /// @notice Worst-case token split of the liquidity a plan leg is checked against.
    /// @dev Same price-free bound as `positionAmountBounds`, taken at
    ///      `effectiveLiquidity(currentLiquidity, targetLiquidity)`. A target above the current
    ///      capital therefore raises the bound, so a growth plan is budgeted for the capital it
    ///      asks for rather than the capital the position happens to hold now.
    function effectiveAmountBounds(uint128 currentLiquidity, uint128 targetLiquidity, int24 tickLower, int24 tickUpper)
        internal
        pure
        returns (uint256 maxAmount0, uint256 maxAmount1)
    {
        return positionAmountBounds(effectiveLiquidity(currentLiquidity, targetLiquidity), tickLower, tickUpper);
    }

    /// @notice Effective per-position amounts for a plan: `max(declared, worst-case capital)`.
    /// @dev The bound comes from `max(on-chain liquidity, plan target liquidity)`, so a plan can only
    ///      overstate its capital, never hide it, and a growth plan is bounded by the capital it
    ///      asks for. `liquidity` is one current on-chain liquidity value per plan leg, in plan order.
    function effectiveAmounts(PortfolioTypes.PositionPlan[] memory plans, uint128[] memory liquidity)
        internal
        pure
        returns (uint256[] memory amount0, uint256[] memory amount1)
    {
        uint256 count = plans.length;
        if (count > MAX_POSITIONS || liquidity.length != count) revert InvalidInput();
        amount0 = new uint256[](count);
        amount1 = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            (uint256 bound0, uint256 bound1) =
                effectiveAmountBounds(liquidity[i], plans[i].targetLiquidity, plans[i].tickLower, plans[i].tickUpper);
            amount0[i] = plans[i].amount0 > bound0 ? plans[i].amount0 : bound0;
            amount1[i] = plans[i].amount1 > bound1 ? plans[i].amount1 : bound1;
        }
    }

    /// @notice Token totals the portfolio would hold after the plan, using `effectiveAmounts`.
    function proposedAllocation(PortfolioTypes.PositionPlan[] memory plans, uint128[] memory liquidity)
        internal
        pure
        returns (Totals memory totals)
    {
        (uint256[] memory amount0, uint256[] memory amount1) = effectiveAmounts(plans, liquidity);
        uint256 count = amount0.length;
        for (uint256 i; i < count; ++i) {
            totals.amount0 += amount0[i];
            totals.amount1 += amount1[i];
        }
    }

    /// @notice Whether a declared leg is below the capital its on-chain liquidity can represent.
    /// @dev A plan that under-declares is rejected before any budget arithmetic, so a cheap
    ///      declaration cannot buy a large allocation.
    function isUnderDeclared(uint128 amount0, uint128 amount1, uint256 bound0, uint256 bound1)
        internal
        pure
        returns (bool)
    {
        return amount0 < bound0 || amount1 < bound1;
    }

    // ------------------------------------------------------------------ budgets and limits

    /// @notice Whether a pool total passes its per-pool caps (inclusive).
    function exceedsPoolBudget(uint256 total0, uint256 total1, uint128 maxAmount0, uint128 maxAmount1)
        internal
        pure
        returns (bool)
    {
        return total0 > maxAmount0 || total1 > maxAmount1;
    }

    /// @notice Whether a portfolio total passes its portfolio-wide caps (inclusive).
    function exceedsPortfolioBudget(uint256 total0, uint256 total1, uint256 maxAmount0, uint256 maxAmount1)
        internal
        pure
        returns (bool)
    {
        return total0 > maxAmount0 || total1 > maxAmount1;
    }

    /// @notice Whether a position count is inside `[1, maxPositions]`.
    function withinPositionLimit(uint256 count, uint8 maxPositions) internal pure returns (bool) {
        return count != 0 && maxPositions != 0 && count <= maxPositions;
    }

    // ------------------------------------------------------------------ weights

    /// @notice `part` as basis points of `total`, rounded down and clamped to 10,000.
    /// @dev Returns 0 for a zero total so an empty or unpriced portfolio reads as "no weight"
    ///      instead of reverting. Clamping keeps a display value inside the valid bps domain even
    ///      when a caller passes `part > total`.
    function weightBps(uint256 part, uint256 total) internal pure returns (uint16) {
        if (total == 0) return 0;
        uint256 weight = FullMath.mulDiv(part, BPS, total);
        if (weight > BPS) return BPS;
        return uint16(weight);
    }

    /// @notice Weight vector for per-position values; sums to exactly 10,000 when any value is
    ///         non-zero.
    /// @dev Each leg rounds down; the residual wei of weight goes to the largest leg so the vector
    ///      is reproducible and still totals 10,000 bps. Ties pick the lowest index.
    function weightsBps(uint256[] memory values) internal pure returns (uint16[] memory weights) {
        uint256 count = values.length;
        if (count > MAX_POSITIONS) revert InvalidInput();
        weights = new uint16[](count);
        if (count == 0) return weights;

        uint256 total;
        for (uint256 i; i < count; ++i) {
            total += values[i];
        }
        if (total == 0) return weights;

        uint256 largestValue;
        uint256 largestIndex;
        uint256 assigned;
        for (uint256 i; i < count; ++i) {
            uint256 weight = FullMath.mulDiv(values[i], BPS, total);
            weights[i] = uint16(weight);
            assigned += weight;
            if (values[i] > largestValue) {
                largestValue = values[i];
                largestIndex = i;
            }
        }
        weights[largestIndex] += uint16(BPS - assigned);
    }

    /// @notice Sum of a weight vector.
    function weightSum(uint16[] memory weights) internal pure returns (uint256 sum) {
        uint256 count = weights.length;
        for (uint256 i; i < count; ++i) {
            sum += weights[i];
        }
    }

    /// @notice Whether `actual` is inside `[target - deviation, target + deviation]` in bps.
    /// @dev The lower bound saturates at 0, so a deviation of 10,000 accepts any weight.
    function withinDeviation(uint16 actual, uint16 target, uint16 deviationBps) internal pure returns (bool) {
        uint256 lower = target > deviationBps ? uint256(target) - deviationBps : 0;
        return actual >= lower && actual <= uint256(target) + deviationBps;
    }

    /// @notice Whether every leg of `actual` is inside its target band.
    /// @dev Lengths must match; a mismatch is a configuration error, not a valid plan.
    function allWithinDeviation(uint16[] memory actual, uint16[] memory targets, uint16 deviationBps)
        internal
        pure
        returns (bool)
    {
        uint256 count = actual.length;
        if (count != targets.length) return false;
        for (uint256 i; i < count; ++i) {
            if (!withinDeviation(actual[i], targets[i], deviationBps)) return false;
        }
        return true;
    }

    /// @notice Whether a weight configuration is well formed: 1..MAX_POSITIONS legs, each at most
    ///         10,000 bps, the vector summing to exactly 10,000 bps, deviation at most 10,000 bps.
    function isValidWeightConfig(uint16[] memory weights, uint16 maxDeviationBps) internal pure returns (bool) {
        uint256 count = weights.length;
        if (count == 0 || count > MAX_POSITIONS) return false;
        if (maxDeviationBps > BPS) return false;
        for (uint256 i; i < count; ++i) {
            if (weights[i] > BPS) return false;
        }
        return weightSum(weights) == BPS;
    }

    // ------------------------------------------------------------------ conservation

    /// @notice Rounding tolerance for conservation: one wei of slack per position.
    /// @dev Each leg rounds up by at most 1 wei per `SqrtPriceMath` call, so comparing two sums
    ///      built with the same helpers needs at most `positionCount` wei of slack. Any larger
    ///      difference is real capital movement (a deposit, a withdrawal or an unaccounted lot).
    function roundingTolerance(uint256 positionCount) internal pure returns (uint256) {
        return positionCount;
    }

    /// @notice Whether token0 and token1 totals are conserved within `toleranceWei`.
    /// @dev A plan may only move capital between positions of the same portfolio, so both legs
    ///      must match before and after up to rounding. The plan itself cannot prove this onchain
    ///      without trusting declared amounts; execution settles real token flows, and this check
    ///      documents and reproduces the invariant for keepers and the frontend.
    function isConserved(uint256 before0, uint256 after0, uint256 before1, uint256 after1, uint256 toleranceWei)
        internal
        pure
        returns (bool)
    {
        return absDiff(before0, after0) <= toleranceWei && absDiff(before1, after1) <= toleranceWei;
    }

    /// @notice Absolute difference, without underflow.
    function absDiff(uint256 a, uint256 b) internal pure returns (uint256) {
        return a >= b ? a - b : b - a;
    }

    // ------------------------------------------------------------------ same-pair value

    /// @notice Token1-equivalent value of a token0/token1 amount at the pool's own price.
    /// @dev Only meaningful inside one token pair; it exists so weights and the frontend can use a
    ///      single unit, and it is never fed into a budget check or compared across pairs. Rounds
    ///      down. Reverts (via `FullMath`) if the product exceeds 256 bits.
    function token1Value(uint256 amount0, uint256 amount1, uint160 sqrtPriceX96) internal pure returns (uint256) {
        uint256 priceAdjusted = FullMath.mulDiv(amount0, sqrtPriceX96, Q96);
        return amount1 + FullMath.mulDiv(priceAdjusted, sqrtPriceX96, Q96);
    }

    // ------------------------------------------------------------------ internals

    function _requireRange(int24 tickLower, int24 tickUpper) private pure {
        if (tickLower >= tickUpper || tickLower < TickMath.MIN_TICK || tickUpper > TickMath.MAX_TICK) {
            revert InvalidInput();
        }
    }
}
