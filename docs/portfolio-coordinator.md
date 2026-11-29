# Portfolio coordinator (V2 Phase 2)

Source: [PortfolioCoordinator.sol](../backend/contracts/src/PortfolioCoordinator.sol), tests:
[PortfolioCoordinator.t.sol](../backend/contracts/test/PortfolioCoordinator.t.sol). Reward funding:
[PortfolioRewardEscrow.sol](../backend/contracts/src/PortfolioRewardEscrow.sol). Scoring:
[PortfolioScoringLib.sol](../backend/contracts/src/portfolio/PortfolioScoringLib.sol) and
[portfolio-scoring.md](portfolio-scoring.md).

`PortfolioCoordinator` is the V2 portfolio-level keeper market. It is a separate contract from the V1
[`RebalanceCoordinator`](../backend/contracts/src/RebalanceCoordinator.sol), which is left untouched.
A portfolio runs one round at a time:

```
openRound ──► Open ──submitProposal*──► (proposal deadline) ──finalizeRound──┬─► Selected ──executeRound──► Executed
               │                                                             │                  └──────────► Failed (vault reverted)
               │                                                             ├─► Expired (no eligible proposal)
               └──────────────── cancelRound ────────────────────────────────┴─► Cancelled
                                                      Selected ──expireRound──► Expired
```

Every terminal state releases the vault's round lock, so a portfolio can never be stuck mid-round.

## 1. What lives where

| Concern | Owner | Why |
| --- | --- | --- |
| Round/proposal records, selection, execution flow | `PortfolioCoordinator` | state machine per portfolio |
| Feasibility: budgets, pools, ranges, versions, membership, hash | `PortfolioMandateRegistry.validatePlan` / `validateExecution` | one rule set, already used by keepers and the frontend |
| Score arithmetic and tie-break ordering | `PortfolioScoringLib` (linked, public) | pure, reproducible offchain, keeps the coordinator inside EIP-170 |
| Round lock (`activeRoundId`) | `PortfolioVault` | the custody contract owns what freezes membership/allocation/mandate updates |
| Round trigger and cooldown | `PortfolioCoordinator` (reads mandate + PoolManager ticks) | portfolio-level, price-free |
| Keeper stake and eligibility | `KeeperRegistry` | never duplicated in the coordinator |
| Reward custody | `PortfolioRewardEscrow` | per-portfolio account, coordinator-only payout, once per round id |

### Scoring parameters: where they live and when they are snapshotted

`MandateParams.scoring` (`PortfolioTypes.ScoringConfig`) holds `targetWidthTicks`,
`maxWidthForPenalty`, `maxCenterDeviationTicks` and the five component weights. It is created and
updated with the rest of the mandate, so:

- it is **owner-set**, versioned with `mandateVersion`, and validated at create/update
  (`InvalidWeights` on a bad weight sum, a weight above 50 %, or a zero normaliser);
- it is **not** per proposal and cannot be supplied by a keeper;
- the coordinator **snapshots it at submission**: `PortfolioScoringLib.Params` is built from
  `mandateOf(portfolioId)` and the resulting `Breakdown` (components + weights + score) is stored on
  the proposal. A later mandate update cannot change a stored score, and because the update bumps
  `mandateVersion` it also makes the plan stale for execution.

Round-time snapshots are stored on the `Round`: `mandateVersion`, `portfolioVersion`,
`membershipVersion` and `membershipHash` are captured at `openRound`. During the round the vault's
`activeRoundId` is nonzero, which makes `updateMandate`, `setAllocation`, `setRiskBudget`,
`addPositions` and child-vault changes revert, so those values cannot drift while proposals arrive;
they are re-read at execution and any difference is a stale-state revert.

## 2. Opening a round

`openRound(bytes32 portfolioId)` is permissionless. It requires:

- a registered portfolio whose vault has bound this coordinator, both vault and mandate `Active`;
- no other round open for the portfolio (coordinator map *and* vault lock);
- the cooldown elapsed (`now >= mandate.lastExecutedAt + cooldownSeconds`);
- at least one position (`positionCount > 0`);
- the **portfolio-level trigger**: at least one member position's pool tick is outside that
  position's `[tickLower, tickUpper]`, i.e. the portfolio is not earning fees on that leg. This is a
  pure tick comparison — no oracle, no price, no keeper claim;
- the escrow funded to at least `mandate.maxKeeperReward` (when nonzero), so every reward the round
  can select is already backed.

It then writes the round, sets the portfolio's active round in both contracts and puts the vault into
its round-locked state.

## 3. Submitting a plan

`submitProposal(roundId, plan)`:

1. reverts unless the round is `Open`, inside the proposal window, under `MAX_PROPOSALS_PER_ROUND = 16`,
   the caller is an eligible keeper, and `plan.keeper == msg.sender`;
2. stores the proposal's plan *before* validating, so a rejected attempt is auditable;
3. calls `validatePlan(portfolioId, plan)`; any reason code stores `Rejected` and emits
   `ProposalRejected(roundId, proposalId, reason)` — the same codes keepers already see, no second
   rule set;
4. only for a valid plan, scores it and stores the breakdown.

Rejected proposals still count toward the per-round cap, so log spam cannot be free.

## 4. Finalisation and ranking

`finalizeRound(roundId)` is permissionless after the proposal deadline. It re-checks keeper
eligibility (stake can be slashed mid-round) and rejects ineligible keepers with
`KEEPER_INELIGIBLE`, then selects with `PortfolioScoringLib.isBetter`:

1. lowest score;
2. lowest requested reward;
3. earliest plan proposal deadline (earlier submission);
4. lowest keeper address;
5. lowest plan hash.

If nothing survives, the round becomes `Expired` and the lock is released. Otherwise the winner is
`Selected`, and the round adopts that plan's `executionDeadline`.

Determinism: the comparison is a total order over stored values, so the winner never depends on
iteration order or on which keeper submitted first in the same block.

## 5. Execution: everything is rechecked in the same transaction

`executeRound(roundId)` is callable only by the selected keeper while `now <= executionDeadline`. This
is the same "re-read everything" pattern V1 uses, extended to the portfolio:

| Recheck | Source | Revert |
| --- | --- | --- |
| mandate still `Active` and `version == round.mandateVersion` | `mandateOf` | `PortfolioInactive` / `StaleMandate` |
| vault `Active`, still bound to this coordinator, `version == round.portfolioVersion` | vault | `PortfolioInactive` / `Unauthorized` / `StalePortfolio` |
| `membershipVersion` + `membershipHash` unchanged | vault | `StaleMembership` |
| budgets, pools, ranges, capital bound, hash, reward cap, coverage, deadlines | `validateExecution` | `StalePlan(reason)` |
| **current pool tick** per leg vs that leg's `referenceTick` and `maxTickDrift` | PoolManager | `TickDriftExceeded` |
| pool still enabled for new liquidity | `PortfolioRegistry` | `PoolDisabled` |
| keeper still eligible | `KeeperRegistry` | `KeeperNotEligible` |
| escrow still covers the reward | `PortfolioRewardEscrow` | `EscrowUnderfunded` |

Note `validateExecution` is a separate mandate entry point from `validatePlan`: at execution the
proposal window has necessarily closed, so the proposal deadline is not re-windowed, while the
execution deadline must still be in the future. Every other check is identical and shared, so a plan
approved at submission is re-proven against live state instead of trusted.

The vault call is wrapped in `try/catch`:

- success → `Executed`, the lock is released, `KeeperRegistry.recordExecution` and
  `MandateRegistry.recordExecution` (cooldown clock) are called and the escrow pays the reward once;
- revert → `Failed`, the lock is released and nothing is paid. The vault call reverted atomically, so
  position and balances are unchanged; a revert is not a missed commitment, so the keeper is not
  penalised (only `expireRound` records an expiry).

**The execution path is a delegatecall module.** `PortfolioVault.executePlan` is a thin wrapper
(`onlyCoordinator`, `nonReentrant`) that delegatecalls `executionModule` with its own calldata, so the
vault stays under EIP-170. [`PortfolioExecutionModule`](../backend/contracts/src/PortfolioExecutionModule.sol)
runs as the vault (`address(this)` is the vault, storage is the vault's) and performs the whole batch:
revalidate the round lock and bindings, derive per-slot inputs at the live price (99 % minimum-out),
open one authorization context with every leg, submit ONE `PositionManager.modifyLiquidities` call
(all decreases, all mints, all burns, both settlements), close the context, then reconcile token ids,
epochs, `membershipVersion` and `membershipHash`. A revert anywhere in the batch reverts the whole
transaction, so no leg lands and the coordinator sees one atomic failure.

The module is a pure callee: it stores nothing of its own, opens and closes its authorization context
through `PortfolioAuthorizationRegistry` (which owns the single `ExecutionClosed` event, so the module
does not duplicate it), and caches `portfolioId()` once per call. Called directly rather than through
the vault's delegatecall it reverts `Unauthorized` before touching any state —
`test_ModuleCannotBeCalledDirectlyForAnyEffect` proves a stranger and even a spoofed
`vm.prank(coordinator)` leave the round lock, custody, epochs and membership untouched.

Shared state lives in [`PortfolioVaultStorage`](../backend/contracts/src/portfolio/PortfolioVaultStorage.sol),
declared by the vault as its first storage variable (slot 0) and reached by the module through
`PortfolioVaultLayout.load()`. Only the vault's private fields moved, so no public getter or ABI
changed. Batch construction and validation are in the linked
[`PortfolioExecutionLib`](../backend/contracts/src/libraries/PortfolioExecutionLib.sol).

## 6. Terminal states

| Action | Who | State required | Result |
| --- | --- | --- | --- |
| `expireRound` | anyone | `Selected`, past `executionDeadline` | `Expired`, keeper expiry recorded, no payout |
| `cancelRound` | vault owner or admin | `Open` or `Selected` | `Cancelled`, selected proposal cancelled, no payout |
| failed execution | selected keeper | `Selected`, inside the window | `Failed`, no payout |

All three release the vault lock, and no terminal round can be advanced again (every entry point
checks the state first).

## 7. Reward escrow

`PortfolioRewardEscrow` is per portfolio and separate from the V1 escrow (which is keyed by a V1
mandate):

- `deposit(portfolioId, amount)` — permissionless, only while the mandate is not `Closed`;
- `payKeeper(portfolioId, roundId, keeper, amount)` — caller must be the portfolio vault's
  `coordinator()`, amount at most the mandate's `maxKeeperReward`, once per `roundId`;
- `refund(portfolioId)` — the vault owner, only after the mandate is `Closed`;
- accounting is per portfolio, so one portfolio cannot spend another's rewards.

## 8. Contract sizes (via-IR, EIP-170 limit 24,576 B)

| Contract | Runtime | Headroom |
| --- | --- | --- |
| `PortfolioCoordinator` | 20,583 B | 3,993 B |
| `PortfolioVault` | 24,475 B | 101 B |
| `PortfolioExecutionModule` | 8,595 B | 15,981 B |
| `PortfolioExecutionLib` | 8,192 B | 16,384 B |
| `PortfolioMandateRegistry` | 17,781 B | 6,795 B |
| `PortfolioRewardEscrow` | 4,791 B | 19,785 B |
| `PortfolioFactory` (clone factory) | 2,563 B | 22,013 B |
| V1 `RebalanceCoordinator` (unchanged) | 19,045 B | 5,531 B |

Scoring is a linked library (`PortfolioScoringLib`), so its arithmetic is not inlined into the
coordinator. `PortfolioVault` keeps only **101 B** of headroom: the plan-execution body (the custody
batch, minimum-out derivation, reconciliation and membership digest) lives in
`PortfolioExecutionModule` behind a `delegatecall` and its batch construction in
`PortfolioExecutionLib`, so future execution work belongs in the module, not the vault.

## 9. Limits

- No fork test; the local v4 stack is the evidence base.
- The portfolio trigger is intentionally crude (any leg out of range). A near-edge buffer would need a
  mandate field; it is not part of this phase.
- Execution is one atomic batch; a leg that reverts fails the round (`Failed`) with no partial custody
  change and no payout.
- The coordinator trusts `KeeperRegistry` and `PortfolioMandateRegistry` as configured immutables; it
  holds no funds and has no upgrade path. Admin rights are limited to `setAdmin`.
