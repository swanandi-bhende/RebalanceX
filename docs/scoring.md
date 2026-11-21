# Proposal scoring and selection

Source: [RebalanceCoordinator.sol](../backend/contracts/src/RebalanceCoordinator.sol)
(`computeScore`, `_score`, `_selectBest`), tests:
[RebalanceCoordinator.t.sol](../backend/contracts/test/RebalanceCoordinator.t.sol).

The score is a deterministic integer penalty. Lower is better. It is computed only from the proposal's
onchain fields and the LP's mandate — never from APR projections, forecasts, past P&L or any
keeper-supplied claim about future yield. Those values are not part of `ProposalData`, so they cannot
influence selection even accidentally.

## 1. Formula

```
widthPenalty  = |proposedWidth − targetWidth| * 1e18 / maxWidth
centerPenalty = |proposedCenter − referenceTick| * 1e18 / maxCenterDeviation
rewardPenalty = requestedReward * 1e18 / maxKeeperReward

score = (widthPenalty * widthWeight
       + centerPenalty * centerWeight
       + rewardPenalty * rewardWeight) / 1_000_000
```

| Term | Symbol | Source |
| --- | --- | --- |
| `proposedWidth` | ticks | `tickUpper − tickLower` |
| `proposedCenter` | tick | `(tickLower + tickUpper) / 2`, integer division |
| `referenceTick` | tick | the PoolManager tick, snapshotted when the round opened |
| `targetWidth`, `maxWidth` | ticks | LP mandate |
| `maxCenterDeviation` | ticks | LP mandate |
| `requestedReward`, `maxKeeperReward` | reward token | proposal / LP mandate |
| `widthWeight`, `centerWeight`, `rewardWeight` | parts per million | LP mandate |

## 2. Scaling constants

| Constant | Value | Meaning | Bound |
| --- | --- | --- | --- |
| `SCORE_SCALE` | `1e18` | fixed-point scale of each penalty | compile-time constant; every penalty is validated to be ≤ `SCORE_SCALE` |
| `WEIGHT_SCALE` | `1_000_000` | weights are parts per million (ppm) | compile-time constant; the three weights must sum to exactly this |
| `MAX_WEIGHT` | `800_000` | ceiling on any single weight (80 %) | compile-time constant |
| maximum score | `1e18` | `sum(penalty * weight) / WEIGHT_SCALE` with weights summing to `1e6` | implied by the two bounds above |

Because each penalty is normalised into `[0, 1e18]` and the weights sum to `1e6`, the score is always
in `[0, 1e18]`. Width and centre penalties multiply two operands bounded by the mandate validation
(≤ `1.8e6` ticks and ≤ `5e5` ticks against `1e18`), so plain checked arithmetic cannot overflow; the
reward penalty uses `FullMath.mulDiv` (512-bit intermediate) because `maxKeeperReward` is an unbounded
`uint256`. `computeScore` also rejects a component above `SCORE_SCALE`, so no input can overflow.
Penalties truncate toward zero, so a sub-`1e-18` relative difference is the only rounding effect and it
is identical for every caller.

The arithmetic lives in [ScoringLib](../backend/contracts/src/libraries/ScoringLib.sol), a linked pure
library; `RebalanceCoordinator.computeScore` is a thin wrapper so tests and offchain callers keep one
entry point.

## 3. Weights are LP parameters, validated twice

`widthWeight`, `centerWeight` and `rewardWeight` sit in `MandateParams` and are stored with the
mandate, so an LP chooses how much width accuracy, centring and cost matter. Defaults used by the
test suite and the deployment script: `250_000 / 250_000 / 500_000` (25 % / 25 % / 50 %).

Validation rules, enforced at both layers:

| Rule | `MandateRegistry` | `RebalanceCoordinator` |
| --- | --- | --- |
| each weight ≤ `MAX_WEIGHT` | `_validateParams` → `InvalidMandate` | `computeScore` → `InvalidScoringWeights` |
| sum == `WEIGHT_SCALE` | `_validateParams` → `InvalidMandate` | `computeScore` → `InvalidScoringWeights` |
| each penalty ≤ `SCORE_SCALE` | n/a | `computeScore` → `InvalidScoreComponent` |

The registry rejects bad weights when a mandate is created or updated, so a round can never be scored
with them. The coordinator repeats the check because it is the component that must be safe on its own:
`computeScore` is public and pure, and it validates before doing any arithmetic.

The exact weights used are copied into the proposal at submission (`widthWeight`, `centerWeight`,
`rewardWeight`). A later mandate update cannot change an existing proposal's score or breakdown, and
because an update bumps the mandate version, such a proposal is anyway rejected at finalisation.

## 4. Hard constraints are filtered before scoring

`submitProposal` runs `_submissionFault` first. Any violation stores the proposal as `Rejected` with a
`ProposalRejected` reason code, leaves `score`, `widthPenalty`, `centerPenalty` and `rewardPenalty` at
zero, and returns without scoring. A zeroed breakdown must never be read as a perfect score; check the
status first.

Order of checks: mandate active → mandate version → proposal deadline → reward cap → drift cap →
lower < upper and tick-math bounds → tick spacing → width bounds → centre deviation / `isRangeAllowed`
→ tick containment. Rejected proposals still count toward the 16-per-round cap.

## 5. Selection and tie-breaking

`finalizeRound` re-checks mandate version and keeper eligibility, then picks the winner with a total
order applied in this sequence:

1. **Lowest score.**
2. **Lower requested reward** — the LP keeps more of the position's value.
3. **Earlier submission** — `submittedAt`, so an earlier transaction wins.
4. **Lower keeper address** — deterministic ordering when two keepers submit in the same block.
5. **Lower proposal id** — completes the order for one keeper submitting twice in the same block.

Tie-breakers 4 and 5 exist only to make the comparison total: without them the winner would depend on
array iteration order, which is still deterministic today but is not a property of the data. Only
proposals with status `Submitted` are compared; `Rejected`, `Expired`, `Failed` and `Executed`
proposals are never selected.

Determinism argument: the score is a pure function of `(mandate, referenceTick, tickLower, tickUpper,
requestedReward)`; all of those are fixed before selection. Selection is a pure function of the stored
proposal records. No timestamp other than the recorded `submittedAt`, no block number, no caller and
no external price feed participates. `test_ScoreIsDeterministicAcrossCallers` and
`test_ComputeScoreValidatesWeightsAndComponents` pin the arithmetic; the three tie-break tests and
`test_FinalizeTieBreaksOnProposalIdForSameKeeper` pin the ordering.

## 6. Reading a breakdown

```solidity
RebalanceCoordinator.ScoreBreakdown memory b = coordinator.getScoreBreakdown(roundId, proposalId);
// b.widthPenalty, b.centerPenalty, b.rewardPenalty   → normalised components
// b.widthWeight, b.centerWeight, b.rewardWeight      → ppm weights used at submission
// b.weightScale                                      → 1e6
// b.score                                            → the selection value
```

Recompute to verify: `(b.widthPenalty * b.widthWeight + b.centerPenalty * b.centerWeight +
b.rewardPenalty * b.rewardWeight) / b.weightScale == b.score`.

### Worked example

Mandate: `targetWidth = 1200`, `maxWidth = 2400`, `maxCenterDeviation = 300`, `maxKeeperReward = 1e18`,
weights `250_000 / 250_000 / 500_000`. Proposal: ticks `−540…540`, reward `2e17`, reference tick `0`.

```
width   = 1080, |1080 − 1200| = 120  → widthPenalty  = 120 * 1e18 / 2400 = 5e16
centre  = 0,    |0 − 0|     = 0      → centerPenalty = 0
reward  = 2e17                       → rewardPenalty = 2e17 * 1e18 / 1e18 = 2e17

score = (5e16 * 250_000 + 0 + 2e17 * 500_000) / 1e6
      = (1.25e22 + 1e23) / 1e6
      = 1.125e17
```

## 7. What the score deliberately excludes

- APR, yield, fee projections or any forward-looking return estimate.
- Keeper reputation, historical P&L or win rate (reputation is recorded separately and never scored).
- Offchain prices, oracles or keeper-supplied metadata — `ProposalData` carries only ticks, drift
  budget, reward and deadline.
- Gas cost, which is keeper-private.

## 8. Verified worked example (round 17, local chain)

Mandate weights 250k width / 250k centre / 500k reward, `targetWidth = 1200`, `maxWidth = 2400`,
`maxCenterDeviation = 300`, `maxKeeperReward = 1 RX`, reference tick 3200 (read from
`coordinator.getRound(17)`). Three proposals arrived
in the window:

| Proposal | Range | Width | Centre | Ask | widthPenalty | centerPenalty | rewardPenalty | Score |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 32 (Gamma) | 1980…4380 | 2400 | 3180 | 0.25 | 0.5000 | 0.0067 | 0.2500 | **0.2667** |
| 33 (Alpha) | 2880…3480 | 600 | 3180 | 0.40 | 0.2500 | 0.0067 | 0.4000 | 0.2792 |
| 34 (Beta) | 2580…3780 | 1200 | 3180 | 0.60 | 0.0000 | 0.0067 | 0.6000 | 0.3167 |

Every range centres on 3180, i.e. 20 ticks from the reference against a 300-tick budget →
`20/300 ≈ 0.0667`. Arithmetic for the winner:
`0.25 × 0.5000 + 0.25 × 0.0067 + 0.50 × 0.2500 = 0.2667`.

Beta had the perfect width and still lost: the reward weight is half the score, and it asked for more
than twice Gamma's fee. That is the intended economics — capital efficiency is bought with a
proposal the LP is willing to fund. Gamma's selection was confirmed by `finalizeRound`
(`0x1a72939c…`) and executed at `0x53dcaa15…`.

The frontend recomputes every row from chain state and renders the stored score next to its own
result; on this round all three matched to the last basis point. Any divergence is surfaced as a
mismatch badge rather than hidden.
