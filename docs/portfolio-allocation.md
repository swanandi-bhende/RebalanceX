# Portfolio allocation and risk math

`PortfolioAllocationLib` (`backend/contracts/src/portfolio/PortfolioAllocationLib.sol`) is the single
implementation of portfolio allocation and risk arithmetic for V2. The vault, the mandate registry,
the frontend and keeper agents all use the same integer functions, so a plan the keeper scores is
checked with the numbers the chain will use.

The library is deliberately **not** part of `RebalanceCoordinator`. V1 coordinator code is untouched:
the coordinator's job is proposal collection, scoring and execution ordering, not portfolio budget
math. Keeping the arithmetic in one stateless library is what makes the numbers reproducible offchain
and keeps the mandatory custody surface small.

## 1. Boundaries

| Rule | Why |
| --- | --- |
| `internal pure` only — no storage, no external calls | any contract or script can call the same code and get the same answer |
| no oracle, no USD valuation, no cross-asset price | budgets stay deterministic for any pair with arbitrary decimals |
| a pool's own `sqrtPriceX96` is accepted **only** for token amounts inside one token pair | the pair is the portfolio's single pair, so the ratio is unit-consistent; it is never used to compare two assets |
| no APR, projected fees or keeper yield claims as inputs | those are unverifiable claims, not limits |
| bounded inputs: `<= 4` legs, weights `<= 10_000` bps, ticks inside `TickMath` bounds | loops are bounded and the domain is explicit |
| amounts round **up**, weights round **down** | a cap can only be tightened by rounding, and a weight vector still sums to exactly 10,000 |

## 2. Functions and units

| Function | Returns | Unit |
| --- | --- | --- |
| `positionAmountBounds(liquidity, tickLower, tickUpper)` | worst-case `(maxAmount0, maxAmount1)` of a position | token units |
| `positionAmounts(liquidity, tickLower, tickUpper, sqrtPriceX96)` | `(amount0, amount1)` at that pool price | token units |
| `effectiveLiquidity(current, target)` | `max(current, target)`, the liquidity a plan leg is checked against | liquidity units |
| `effectiveAmountBounds(current, target, tickLower, tickUpper)` | worst-case `(maxAmount0, maxAmount1)` at the effective liquidity | token units |
| `currentAllocation(liquidity[], tickLower[], tickUpper[], sqrtPriceX96[])` | `Totals{amount0, amount1}` for the portfolio | token units |
| `effectiveAmounts(plans[], liquidity[])` | `max(declared, bound at max(current, targetLiquidity))` per plan leg | token units |
| `proposedAllocation(plans[], liquidity[])` | `Totals` after the plan | token units |
| `isUnderDeclared(amount0, amount1, bound0, bound1)` | whether a leg hides capital | bool |
| `exceedsPoolBudget(total0, total1, cap0, cap1)` | per-pool over-budget | bool |
| `exceedsPortfolioBudget(total0, total1, cap0, cap1)` | portfolio-wide over-budget | bool |
| `withinPositionLimit(count, maxPositions)` | `1..maxPositions` | bool |
| `weightBps(part, total)` | share, rounded down and clamped | basis points |
| `weightsBps(values[])` | vector summing to exactly 10,000 | basis points |
| `withinDeviation(actual, target, deviationBps)` / `allWithinDeviation(...)` | band membership | bool |
| `isValidWeightConfig(weights[], maxDeviationBps)` | well-formed target vector | bool |
| `roundingTolerance(positionCount)` | allowed conservation slack | wei |
| `isConserved(before0, after0, before1, after1, toleranceWei)` | conservation within rounding | bool |
| `token1Value(amount0, amount1, sqrtPriceX96)` | token1-equivalent value inside one pair | token units |

`BPS = 10_000`, `MAX_POSITIONS = 4`, `Q96 = 2^96`.

## 3. Position capital

For liquidity `L` over ticks `[a, b]` with `√a` and `√b` the range endpoints:

```
amount0(P) = L · (1/√P − 1/√b)      for √a ≤ √P ≤ √b
amount1(P) = L · (√P − √a)
```

Outside the range one leg is zero and the other takes its full-range value. All divisions use
`FullMath`/`SqrtPriceMath` on 512-bit intermediates and round up.

The **capital bound** evaluates both legs at the range endpoints:

```
maxAmount0 = ceil(L · Q96 · (√b − √a) / (√b · √a))
maxAmount1 = ceil(L · (√b − √a) / Q96)
```

This needs no price at all. Whatever the position actually holds at any price inside the range is at
most `(maxAmount0, maxAmount1)`, so the bound is a sound cap input and cannot be lowered by a keeper
choosing a convenient price.

## 4. Worked example: one unit of liquidity

`L = 1e18`, token amounts printed in wei (1 token = `1e18`), computed with
`forge test --root backend/contracts --match-contract PortfolioAllocationLibTest -vv`:

| Range | `maxAmount0` | `maxAmount1` | At 1:1 price, each leg |
| --- | --- | --- | --- |
| `[-600, 600]` | `60,005,999,255,049,927` (0.0600) | `60,005,999,255,049,927` (0.0600) | `29,553,010,879,137,170` (0.0296) |
| `[-1,200, 1,200]` | `120,066,002,559,100,932` (0.1201) | `120,066,002,559,100,932` (0.1201) | — |
| `[-6,000, 6,000]` | `609,009,228,897,888,368` (0.6090) | `609,009,228,897,888,368` (0.6090) | — |
| `[-60,000, 60,000]` | `20,032,729,982,920,022,164` (20.0327) | `20,032,729,982,920,022,164` (20.0327) | `950,205,463,509,656,377` (0.9502) |

A symmetric tick range gives equal bounds for both legs because `√b · √a = Q96²`; a real position at
1:1 holds less than half of each bound, which is exactly why the bound is safe for a cap.

## 5. Why the plan's amounts are tied to capital

A plan carries `amount0`/`amount1` per leg. If the mandate trusted those numbers, a keeper could
declare `1` wei, pass every cap, and then move the whole position.

`validatePlan` therefore derives each leg's bound from **on-chain** state: the position's stored
`liquidity` (`vault.positionAt(slot).liquidity`) and the plan's own `tickLower`/`tickUpper`. A leg
whose declared amount is below its bound is rejected with `UNDER_DECLARED_AMOUNT`
(`bytes4(keccak256("UNDER_DECLARED_AMOUNT"))`) before any per-position, per-pool or portfolio check
runs. Over-declaring is allowed and only tightens the budgets.

Worked rejection (the `test_ValidatePlanRejectsUnderDeclaredOverAllocation` case):

- position: `L = 1e18`, range `[-60,000, 60,000]` → bound `20.0327` tokens per leg;
- mandate: per-pool cap `10` tokens, per-position cap `100` tokens;
- plan: `amount0 = amount1 = 1` wei, same range.

The declared `1` wei would fit every budget, but the real capital (`20.0327`) does not fit the
`10`-token pool cap, so the plan is rejected with `UNDER_DECLARED_AMOUNT` instead of being accepted
and then moving 20 tokens through a 10-token budget.

The bound covers **position** capital. Tokens held idle in the vault (for example the leftover of a
range narrowing) are not part of any budget until a leg claims them, and a leg can only claim them by
declaring an amount that is itself capped, so idle balances cannot be used to bypass a limit — they
are simply outside the risk budgets, which is worth stating because the LP owns them regardless.

## 5a. Growth: why the plan also declares target liquidity

A bound built only from the position's *current* `liquidity` protects existing capital but not new
capital. A plan can legitimately grow a position, and a keeper that controls the smaller of the two
numbers decides what the budgets see:

- current liquidity `L = 1e18` over `[-600, 600]` bounds each leg at `0.0600` tokens;
- the same plan asks for `targetLiquidity = 10e18`, whose bound is `0.6006` tokens;
- declaring `0.0600` would fit a `0.3`-token pool budget while the plan actually allocates `0.6006`.

So every leg carries `targetLiquidity`, and the bound is evaluated at
`effectiveLiquidity(current, targetLiquidity) = max(current, targetLiquidity)`:

| Current | Target | Checked against | Effect |
| --- | --- | --- | --- |
| `1e18` | `0` | `1e18` | a close or shrink cannot hide the capital that is there |
| `1e18` | `1e18` | `1e18` | unchanged |
| `1e18` | `10e18` | `10e18` | growth is budgeted for the capital it asks for |
| `10e18` | `1e18` | `10e18` | an under-stated target cannot release existing capital |

`targetLiquidity = 0` is a meaningful instruction ("close this slot"), which is why the check is not
a plain upper bound on the target. `validatePlan` rejects a leg whose declared amounts are below the
bound at the effective liquidity with `UNDER_DECLARED_AMOUNT`; over-declaring stays allowed and only
tightens the caps. `effectiveAmountBounds` and `effectiveAmounts` are the reproducible helpers: a
frontend or keeper can compute the same number the chain will use from the position's liquidity, the
plan's target and the plan's ticks — still with no price input.

The effective liquidity is also domain-checked: `validatePlan` rejects a leg above
`type(uint96).max` with `LIQUIDITY_TOO_LARGE`, so the worst-case bound stays inside `FullMath`'s
range and validation always returns a reason code instead of reverting. No realistic position
reaches that bound, and a `uint128` declaration could not cover it anyway.

## 6. Budgets

Both checks are inclusive, so a total exactly at the cap passes:

```solidity
exceedsPoolBudget(100e18, 100e18, 100e18, 100e18) // false
exceedsPoolBudget(100e18 + 1, 100e18, 100e18, 100e18) // true
```

`exceedsPoolBudget` takes `uint128` caps (the mandate's `PoolLimit`), `exceedsPortfolioBudget` takes
`uint256` caps (the mandate's portfolio limits), so neither comparison can silently truncate.

## 7. Weights

Weights are basis points per slot and must sum to exactly 10,000 when the mandate sets targets.

| Input values | `weightsBps` | Note |
| --- | --- | --- |
| `[1, 2]` | `[3,333, 6,667]` | floors `3,333 / 6,666`; the 1 bps remainder goes to the largest leg |
| `[1, 1, 1]` | `[3,334, 3,333, 3,333]` | tie goes to the lowest index |
| `[0, 5]` | `[0, 10,000]` | one leg holds everything |
| `[0, 0]` | `[0, 0]` | zero total has no weight instead of reverting |
| `[]` | `[]` | an empty portfolio is not an error |

Deviation is a symmetric band with a saturated lower edge:

| `actual` | `target` | `deviationBps` | Result |
| --- | --- | --- | --- |
| `5,000` | `6,000` | `1,000` | inside |
| `4,999` | `6,000` | `1,000` | outside |
| `7,000` | `6,000` | `1,000` | inside |
| `7,001` | `6,000` | `1,000` | outside |
| `0` | `500` | `10,000` | inside (lower edge saturates at 0) |

`isValidWeightConfig` rejects an empty vector, more than 4 legs, any leg above 10,000, a sum other
than 10,000, and a deviation above 10,000. `allWithinDeviation` returns `false` for a length
mismatch rather than treating it as valid.

## 8. Conservation

A plan only moves capital between positions of the same portfolio, so token0 and token1 totals must
match before and after up to rounding. Each leg rounds up by at most one wei per amount, so the
documented tolerance is **one wei per position**:

```solidity
uint256 tolerance = roundingTolerance(4); // 4 wei
isConserved(1_000, 1_004, 500, 497, tolerance); // true
isConserved(1_000, 1_005, 500, 500, tolerance); // false
```

The check is symmetric (`absDiff`), so a shortfall is rejected exactly like an excess. Onchain the
plan cannot prove conservation from declared amounts alone — execution settles the real token flows
through PositionManager — so this function exists for keepers and the frontend to verify a plan
before submitting it, and for tests to assert the invariant.

## 9. Bounds, maximum values and overflow

| Domain | Bound | Behaviour outside it |
| --- | --- | --- |
| positions per call | `4` | `InvalidInput` |
| weights | `0..10,000` bps | invalid configuration / clamped display value |
| ticks | `TickMath.MIN_TICK..MAX_TICK` | `InvalidInput` (and `TickMath` reverts beyond its domain) |
| token amounts | `< 2^192` for any supported liquidity and range | `FullMath` reverts instead of wrapping |
| plan target liquidity | `<= type(uint96).max` | `LIQUIDITY_TOO_LARGE` from `validatePlan` |

`positionAmountBounds(type(uint128).max, -600, 600)` returns finite values and does not overflow.
`token1Value(type(uint256).max, 0, MAX_SQRT_PRICE)` reverts in `FullMath`, which is the documented
failure mode for an out-of-domain input: the library never silently wraps.

## 10. Reproducing the numbers

```bash
forge test --root backend/contracts --match-contract PortfolioAllocationLibTest -vv
forge test --root backend/contracts --match-contract PortfolioMandateRegistryTest -vv
```

A frontend mirrors the library with the same integer operations: `max` of declared amounts and the
tick-range bound, `mulDiv` for weights, and `ceil` for amounts. Because every function is pure and
price-free except `positionAmounts`/`currentAllocation`, the frontend needs only the ranges, the
liquidity values and the pool's own `sqrtPriceX96`, which it already has from the position.

## 11. What the library deliberately does not do

- no swap routing or cross-pair allocation (that needs ADR-0002);
- no price, oracle or USD valuation for any budget, cap or limit;
- no APR, fee projection or keeper-supplied yield input;
- no plan execution: it computes and validates, `PortfolioVault`/the Phase 2 coordinator executes.
