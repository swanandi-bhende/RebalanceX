# RebalanceCoordinator — proposal rounds, scoring and execution

Source: [RebalanceCoordinator.sol](../backend/contracts/src/RebalanceCoordinator.sol),
tests: [RebalanceCoordinator.t.sol](../backend/contracts/test/RebalanceCoordinator.t.sol).

## 1. What it is

One round per mandate, competing keeper proposals, hard filtering, a deterministic integer score, and
execution through the registered vault. It is the only contract that can call
`PositionVault.executeRebalance`, because the vault's coordinator is this contract.

The coordinator never holds funds and never touches the position NFT. It validates, scores, selects
and then asks the vault to act.

## 2. Round lifecycle

```
NONE ──openRound──► OPEN ──finalizeRound(winner)──► SELECTED ──executeProposal──► EXECUTED
                     │                                 │
                     │                                 ├──expireSelectedProposal──► EXPIRED
                     └──finalizeRound(no proposals)──► EXPIRED
                     │                                 │
                     └────────cancelRound──────────────┴──► CANCELLED
                                                       └──(vault call reverts)──► FAILED
```

| Transition | Who | Preconditions |
| --- | --- | --- |
| `openRound` | anyone | mandate active, vault idle and pointed at this coordinator, live position, no active round, cooldown elapsed, reward escrow funded to `maxKeeperReward`, **and** the trigger is met |
| `submitProposal` | eligible keeper | round open, inside the proposal window, under the 16-proposal cap |
| `finalizeRound` | anyone | proposal window closed; deterministic selection |
| `executeProposal` | selected keeper only | before `round.executionDeadline`; every mandate/tick/drift check repeated |
| `expireSelectedProposal` | anyone | after `round.executionDeadline` |
| `cancelRound` | mandate owner or admin | round open or selected |

`activeRoundOf(mandateId)` holds the one non-terminal round for a mandate, so two rounds can never
compete for the same position.

### Trigger

Round opening is objective and range-based: the live pool tick must be at or below
`lower + triggerBufferTicks`, at or above `upper - triggerBufferTicks`, or outside the current range.
The caller supplies `referenceTick`, but it must equal the tick read from the PoolManager in the same
transaction, so an offchain quote can never become the round anchor.

## 3. Proposals

`submitProposal(roundId, ProposalData)` stores the keeper, range, reference tick, drift budget,
requested reward, mandate version, submission time, deadline, score and components.

**Structural faults revert** (state, authorization, spam):

- round not `OPEN`, proposal window closed, 16-proposal cap reached;
- keeper not registered, jailed, or below the minimum stake;
- proposal deadline in the past or beyond `proposalDeadline + executionWindow`.

**Constraint faults are recorded, not reverted.** The proposal is stored with status `Rejected` and a
`ProposalRejected(roundId, proposalId, reasonCode)` event, and never scored:

| Reason code | Condition |
| --- | --- |
| `MANDATE_INACTIVE` | mandate paused/closed at submission |
| `MANDATE_VERSION` | round snapshot no longer matches the live mandate version |
| `PROPOSAL_DEADLINE` | deadline in the past or past the execution window |
| `REWARD_LIMIT` | requested reward above `maxKeeperReward` |
| `TICK_DRIFT` | proposal drift budget above the mandate's |
| `INVALID_TICK_RANGE` | lower ≥ upper, or outside tick math bounds |
| `TICK_SPACING` | not aligned to the pool's tick spacing |
| `RANGE_WIDTH` | width outside `[minWidth, maxWidth]` |
| `CENTER_DEVIATION` | fails `MandateRegistry.isRangeAllowed` at the round reference tick |
| `TICK_CONTAINMENT` | containment configured and the live tick is outside the range |

Rejected proposals still count toward the per-round cap, which bounds gas and storage per round.

## 4. Score

Lower is better. Each penalty is an integer scaled by `1e18`; the weights are LP mandate parameters in
parts per million and must sum to exactly `1_000_000`, with no single weight above `800_000` (80 %).

```
widthPenalty  = |proposedWidth − targetWidth| * 1e18 / maxWidth
centerPenalty = |proposedCenter − referenceTick| * 1e18 / maxCenterDeviation
rewardPenalty = requestedReward * 1e18 / maxKeeperReward

score = (widthPenalty * widthWeight + centerPenalty * centerWeight + rewardPenalty * rewardWeight) / 1e6
```

Each penalty is bounded by `1e18`, so the score is bounded by `1e18`. The weights are validated when
the mandate is created or updated and again in `computeScore`, a public pure function the tests and
offchain callers use to reproduce a score. When `maxCenterDeviation` or `maxKeeperReward` is zero,
the corresponding penalty is zero (a zero reward cap only admits zero-reward proposals). The weights
in force at submission are copied into the proposal, so `getScoreBreakdown` stays reproducible after a
mandate update.

Full formula, constants and a worked example: [scoring.md](scoring.md).

**Tie-breakers**, applied in order: lower score → lower requested reward → earlier submission →
lower keeper address → lower proposal id (a total order, so iteration order never decides).

## 5. Execution

`executeProposal(roundId)` rechecks, in the executing transaction:

1. caller is the selected keeper;
2. the proposal deadline has not passed;
3. the mandate is still active and its version still matches (`MandateVersionMismatch` otherwise);
4. the vault still points at this coordinator;
5. the range still passes `isRangeAllowed` at the round reference tick;
6. the reward still fits the mandate cap;
7. the live tick has not drifted more than the proposal's `maxTickDrift`;
8. containment still holds when configured.

It then builds the vault request: same liquidity, the proposal's range, token maxima from the mandate,
and minimum amounts out derived from the *current* value of the old position reduced by
`maxSlippageBps` (`LiquidityMathLib`, from `PoolManager.getSlot0`). It also requires the mandate's
escrow to cover the requested reward before the vault is touched, so a rebalance cannot land unpaid.

The vault call is wrapped in `try/catch`:

- **success** → round `Executed`, proposal `Executed`, bond released, `recordExecution` in the keeper
  registry (counter + reward) and in the mandate registry (starts the cooldown), reward paid from the
  LP-funded escrow, `KeeperRewardPaid` and `RebalanceExecuted` emitted;
- **vault revert** → round `Failed`, proposal `Failed`, bond released with no penalty, no counters
  credited and no reward paid. The revert was atomic, so the position and balances are untouched.

Reward payment is in scope here and lives in [RewardEscrow](escrow-design.md), which pays once per
round id, only to the selected keeper, only after the vault call succeeded.

## 6. Selection bond

`selectionBond` (admin-set, default 0) is locked in the `KeeperRegistry` when a proposal is selected
and released on execution, expiry or cancellation. If the winning keeper can no longer cover it at
finalization, the `lockBond` call is caught, that proposal is rejected with `BOND_UNAVAILABLE`, and
selection continues with the next best proposal. On expiry the registry's objective penalty applies to
the locked bond before the remainder is released.

## 7. Out of scope

- Multiple reward tokens, streaming rewards or per-proposal reservations — see
  [escrow-design.md](escrow-design.md) for what the escrow does enforce.
- Frontend quote simulation; keepers compute proposals offchain.
- Commit-reveal proposals — copy-cat proposals are handled only by the documented tie-breakers.
- Multi-position mandates; the coordinator assumes the vault's single position.
