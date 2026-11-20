# KeeperRegistry — stake, bonds and objective reputation

Source: [KeeperRegistry.sol](../backend/contracts/src/KeeperRegistry.sol),
interface: [IKeeperRegistry.sol](../backend/contracts/src/interfaces/IKeeperRegistry.sol),
tests: [KeeperRegistry.t.sol](../backend/contracts/test/KeeperRegistry.t.sol).

## 1. What it is

Permissionless keeper registration with one collateral token, a split between **available** and
**locked** stake, a cooldown-gated withdrawal path, and counters that only protocol contracts can
write. It custodies stake only — proposals, scoring and reward payouts belong to the coordinator and
escrow.

## 2. Stake model

| Bucket | Meaning | Can it leave the registry? |
| --- | --- | --- |
| `availableStake` | free bond, usable for new commitments | yes, through `requestUnstake` + `withdrawUnstaked` |
| `lockedStake` | collateral committed to an open round | only as an objective expiry penalty |
| `pendingUnstake` | already requested, waiting out the cooldown | yes, after `unstakeUnlockAt` |

`bondableStake = available + locked`; pending stake is excluded, so requesting an unstake immediately
reduces eligibility. `isEligible` requires `Active` status **and** `bondableStake >= minStake`.

Lifecycle of one stake unit:

```
transferFrom ──► available ──lockBond──► locked ──releaseBond──► available
                    │
                    └─requestUnstake──► pending ──cooldown──► withdrawn
```

`requestUnstake` only ever reads `availableStake`, so locked collateral cannot be proposed for
withdrawal. A second request accumulates the amount and restarts the cooldown, which prevents a
keeper from shortening the wait by splitting requests.

## 3. Functions

| Function | Who | Effect |
| --- | --- | --- |
| `register(amount)` | anyone | bonds `amount >= minStake`, status `Active`, emits `KeeperRegistered` and `KeeperStakeChanged` |
| `addStake(amount)` | registered keeper | moves tokens into `availableStake` |
| `requestUnstake(amount)` | registered keeper | `availableStake → pendingUnstake`, sets `unstakeUnlockAt` |
| `withdrawUnstaked()` | registered keeper | pays out matured `pendingUnstake` |
| `lockBond(keeper, amount)` | operator | `available → locked` for an open commitment |
| `releaseBond(keeper, amount)` | operator | `locked → available` |
| `recordExecution(keeper, reward)` | operator | `successfulExecutions++`, `totalRewardsEarned += reward`, refreshes activity |
| `recordExpiry(keeper, roundId)` | operator | `expiredCommitments++`, applies the objective penalty to locked bond |
| `getKeeper(address)` | anyone | status, stake buckets, counters, timestamps |
| `isEligible(address)` | anyone | status + stake threshold |
| `successRateBps(address)` | anyone | derived from counters, never stored |

Administration: `setMinStake`, `setUnstakeCooldown`, `setExpiryPenaltyBps` (capped at 50 %),
`setPenaltyRecipient`, `setOperator`, `setJailed`, `setAdmin`. None of these can move keeper stake
except the penalty path, and none can edit a keeper's counters.

## 4. Security model

- **Reputation is operator-only.** `recordExecution` and `recordExpiry` require
  `isOperator[msg.sender]`. The admin is not implicitly an operator, and a keeper calling either
  function for itself reverts. There is no setter for counters.
- **Locked stake is unwithdrawable.** `requestUnstake` is bounded by `availableStake`, and
  `withdrawUnstaked` only pays `pendingUnstake`.
- **No subjective slashing.** The registry has no "slash for bad range" function. The single penalty
  is `recordExpiry`, which is objective (a commitment deadline passed), proportional to locked bond
  only, capped by `expiryPenaltyBps ≤ 5000`, and paid to a fixed `penaltyRecipient`. It can never
  touch available stake or pending unstake.
- **Counters before custody.** `recordExecution` records the reward amount but does not transfer it;
  payouts stay with the coordinator/escrow, so a registry bug cannot double-pay.
- **Jailing is reversible and custody-neutral.** `setJailed` only flips status and therefore
  eligibility; it moves no tokens and cannot block a matured withdrawal.

## 5. Out of scope

- Proposal submission, scoring and selection (`RebalanceCoordinator`).
- Reward escrow and payout mechanics (`RewardEscrow`; see [escrow-design.md](escrow-design.md)).
- Slashing for anything other than an objective expiry; there is deliberately no strategy-quality
  judgement onchain.
- Multiple collateral assets or per-mandate bonds. One registry, one stake token, and one bond per
  keeper in the current model.
