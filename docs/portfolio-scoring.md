# Portfolio proposal scoring

Source: [PortfolioScoringLib.sol](../backend/contracts/src/portfolio/PortfolioScoringLib.sol), tests:
[PortfolioScoringLib.t.sol](../backend/contracts/test/PortfolioScoringLib.t.sol).

`PortfolioScoringLib` scores a complete, already-validated `PortfolioPlan` against a snapshot of the
portfolio mandate. Lower is better. It is a linked `public pure` library, so the coordinator (and the
tests) call the same deployed code instead of inlining it: the same inputs always produce the same
breakdown, and no price, timestamp, caller or mandate re-read can change it.

It reuses the V1 principles — fixed-point penalties in `[0, 1e18]`, ppm weights summing to `1e6`, a
per-component cap, and "hard constraints are filtered before scoring" — but it is a separate library
so `ScoringLib` and `RebalanceCoordinator` are untouched.

## 1. What the score evaluates

| Component | Symbol | Measures | Normaliser |
| --- | --- | --- | --- |
| Allocation deviation | `A` | how far the plan's weight vector is from the mandate's target allocation | 10,000 bps (fixed) |
| Range width | `W` | per-leg `\|width − targetWidth\|` | `maxWidthForPenalty` ticks |
| Centre | `C` | per-leg `\|centre − referenceTick\|` | `maxCenterDeviationTicks` ticks |
| Keeper reward | `R` | `requestedReward` | `maxKeeperReward` |
| Risk budget | `B` | larger of the two portfolio token-cap utilisations | `1e18` (a full cap) |

```
A = (Σ |proposedWeightᵢ − targetWeightᵢ| / 2) * 1e18 / 10_000
W = (Σ clamp(|widthᵢ − targetWidth| * 1e18 / maxWidthForPenalty)) / n
C = (Σ clamp(|centreᵢ − referenceTickᵢ| * 1e18 / maxCenterDeviation)) / n
R = clamp(requestedReward * 1e18 / maxKeeperReward)
B = max(clamp(total0 * 1e18 / maxPortfolioAmount0), clamp(total1 * 1e18 / maxPortfolioAmount1))

score = (A*allocationWeight + W*widthWeight + C*centerWeight + R*rewardWeight + B*budgetWeight) / 1e6
```

`centreᵢ = (tickLowerᵢ + tickUpperᵢ) / 2` with integer division, the same midpoint V1 uses, so the
frontend reproduces it exactly. `widthᵢ = tickUpperᵢ − tickLowerᵢ`.

`total0`/`total1` are the *effective* portfolio totals — the sum of each leg's worst-case capital, using
`max(position.liquidity, targetLiquidity)`. Passing declared amounts instead would let an
under-declared plan lower its own risk-budget penalty; the mandate registry's capital bound is the
number to hand in.

## 2. Scales and bounds

| Constant | Value | Meaning |
| --- | --- | --- |
| `SCORE_SCALE` | `1e18` | fixed-point scale of every component |
| `BPS` | `10_000` | allocation weights are basis points |
| `WEIGHT_SCALE` | `1_000_000` | component weights are ppm and sum to exactly this |
| `MAX_WEIGHT` | `500_000` | ceiling on any single component (50 %) |
| `MAX_POSITIONS` | `4` | bounds every loop, matching the custody cap |

Every component is normalised into `[0, 1e18]` before a weight is applied, and the five weights sum to
`1e6`, so the score is always in `[0, 1e18]`. Width and centre penalties multiply at most
`1,774,544` ticks by `1e18`; the reward and budget penalties use `FullMath.mulDiv` because token
amounts are unbounded `uint256`. `computeScore` rejects a component above `SCORE_SCALE` and weights
outside their domain, so no arrangement of inputs can overflow or produce a score above the scale.
Clamping means extreme inputs saturate instead of wrapping.

A zero normaliser disables its component (`A` also needs a non-empty target vector). This is documented
behaviour, not a division guard: the mandate layer rejects zero budgets and windows, so a scored plan
always has every normaliser set.

## 3. Aggregation, and its consequences

**Allocation deviation is a portfolio measure, not an average.** `Σ|diff| / 2` is the total-variation
distance between the two weight vectors. Because both vectors sum to 10,000 bps (the mandate registry
enforces the plan's weight sum), it equals the fraction of the portfolio that would have to move to
reach the targets: 0 for an exact match and 10,000 bps (the maximum) for a disjoint allocation. This is
the only component that sees the portfolio as a set; it cannot be reconstructed from independent
per-position penalties.

**Width and centre are equal-weight averages across legs.** This is deliberate and its consequences are:

- A leg contributes `1/n` regardless of capital. In a four-position portfolio one badly sized leg moves
  the width component by at most 25 %, so a single outlier cannot dominate the ranking.
- Capital weighting is not used because the plan controls its own weights: weighting by
  `targetWeightBps` would let a plan shrink the influence of a leg it mis-sized simply by declaring a
  smaller weight for it.
- Legs in different pools are compared on tick counts. Ticks are not price widths, and two pools with
  different tick spacings express the same price width with different tick counts, so `W` and `C` are
  pooled as *preferences* rather than as a cross-pool risk measure. The hard per-leg `RANGE_INVALID`,
  reference and drift checks are what actually bound each leg.
- Averaging is therefore not a substitute for per-leg constraints, and the score must never be read as
  "the portfolio's risk". It ranks feasible plans that already passed every hard check.

**The budget component is a utilisation, not a penalty for size.** A plan at half the portfolio cap
scores `5e17`, at the cap `1e18`. It rewards leaving headroom, using only token amounts of each
currency separately — the two tokens are never combined, so no price is involved.

**The reward component is a cost preference.** It is `requestedReward / maxKeeperReward`, so a keeper
asking for the whole cap scores the maximum on that term while a plan asking nothing scores zero.

## 4. Hard constraints are still rejected before scoring

Scoring never decides feasibility. `PortfolioMandateRegistry.validatePlan` must return `NONE` first:
portfolio identity, liveness, the three version bindings, the round, the plan hash, the reward cap,
both deadlines, full slot coverage, slot uniqueness, vault membership, range and reference sanity, the
capital bound, per-position/per-pool/portfolio caps, the weight band and the weight sum. Only a plan
that passed all of them is scored, so a high score always describes a legal plan and a rejected plan
has no score at all (Phase 2 stores zero, and status must be checked before reading a zero).

## 5. Determinism and tie-breaking

The score is a pure function of `(legs, targets, reference ticks, effective totals, reward, Params)`.
`Params` is snapshotted from the mandate when the proposal is scored and stored with the proposal, so a
later `updateMandate` cannot rescore it:
`test_ScoreIsImmutableAcrossMandateUpdates` scores a plan, updates the mandate (doubling the reward cap
and both token budgets), and asserts the snapshot score is unchanged while a snapshot rebuilt from the
updated mandate is strictly lower.

Ranking (`isBetter`) is a total order:

1. lower score;
2. lower `requestedReward` — the LP keeps more of the position;
3. earlier `proposalDeadline` — earlier submission wins;
4. lower keeper address;
5. lower plan hash.

Steps 4–5 exist only to make the order total, so the winner never depends on array iteration order.
Identical ranks compare as not-better in both directions.

## 6. Reading a breakdown

```solidity
PortfolioScoringLib.Breakdown memory b = /* returned by score */;
// b.allocationPenalty, b.widthPenalty, b.centerPenalty, b.rewardPenalty, b.budgetPenalty
// b.allocationWeight, b.widthWeight, b.centerWeight, b.rewardWeight, b.budgetWeight  (ppm)
// b.score
```

Verify: `(A*aW + W*wW + C*cW + R*rW + B*bW) / 1_000_000 == b.score`.
`computeScore(b)` returns exactly that, and rejects a tampered breakdown.

### Worked example

Mandate snapshot: targets `6000 / 4000` bps, `targetWidth = 1080`, `maxWidthForPenalty = 2400`,
`maxCenterDeviation = 300`, `maxKeeperReward = 1e18`, caps `100 / 100`, weights
`200_000 / 200_000 / 200_000 / 300_000 / 100_000`.

Plan: two legs, both `−600…600` (width 1200, centre 0), reference tick `0`, declared weights
`5000 / 5000`, reward `2e17`, effective totals `50 / 25`.

```
allocation: |5000−6000| + |5000−4000| = 2000 → /2 = 1000 bps → 1000 * 1e18 / 10_000 = 1e17
width:      both legs |1200−1080| = 120 → 120 * 1e18 / 2400 = 5e16 each → mean 5e16
centre:     0 / 300 → 0
reward:     2e17 * 1e18 / 1e18 = 2e17
budget:     max(50/100, 25/100) → 5e17

score = (1e17*200_000 + 5e16*200_000 + 0 + 2e17*300_000 + 5e17*100_000) / 1e6
      = (2e22 + 1e22 + 0 + 6e22 + 5e22) / 1e6
      = 1.4e17
```

## 7. Deliberately excluded

- APR, yield, fee projections or any forward-looking return estimate.
- Keeper reputation, historical P&L or win rate.
- Pool spot prices, oracles or any cross-asset valuation.
- Subjective strategy text or keeper-supplied metadata: the structs contain no strings, and nothing
  outside the fields above reaches the arithmetic.
- Gas cost, which is keeper-private.

`ScoringLib` (V1) and `RebalanceCoordinator` are unchanged by this library.

## 8. How Phase 2 wires it in

- **Parameters live in the mandate.** `PortfolioTypes.ScoringConfig` (target width, width and centre
  normalisers, five weights) is part of `MandateParams`, so it is LP-set, versioned with
  `mandateVersion` and validated at create/update (weight sum, 50 % per-component cap, non-zero
  normalisers). A keeper never supplies a scoring input.
- **Snapshot at submission.** `PortfolioCoordinator.submitProposal` builds `Params` from
  `mandateOf(portfolioId)` plus the plan's legs, effective totals and reward, calls `score`, and stores
  the returned `Breakdown` on the proposal. `PortfolioCoordinator._scoringParams` is the only place
  that maps mandate fields to the library's parameter struct.
- **Snapshot at round open.** The round stores `mandateVersion`, `portfolioVersion`,
  `membershipVersion` and `membershipHash`. While the round is open the vault's `activeRoundId` blocks
  mandate/allocation/membership updates, so the mandate that produced a breakdown cannot change under
  it; execution re-reads and rejects any difference.
- **Ranking at finalisation.** `finalizeRound` compares stored breakdowns with `isBetter`, so offline
  reproduction only needs the stored proposals (score, reward, plan deadline, keeper, plan hash).
- **Execution** calls `validateExecution` (the proposal-window-free variant) and never rescoring: the
  stored breakdown is the record of why a plan won.
