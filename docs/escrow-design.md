# RewardEscrow — LP-funded keeper rewards and execution accountability

Source: [RewardEscrow.sol](../backend/contracts/src/RewardEscrow.sol),
interface: [IRewardEscrow.sol](../backend/contracts/src/interfaces/IRewardEscrow.sol),
tests: [RebalanceCoordinator.t.sol](../backend/contracts/test/RebalanceCoordinator.t.sol) §reward escrow.

## 1. What it is

The escrow holds one reward token per deployment and keeps a separate balance for every mandate. It is
the only contract that moves keeper rewards, and it moves them in exactly one direction and at exactly
one moment: from a mandate's balance to the selected keeper, inside the transaction that successfully
rebalanced that mandate's position.

```
LP ──deposit(mandateId, amount)──► RewardEscrow ──payKeeper(...)──► selected keeper
                                       ▲                                │
                          coordinator  └────────────────────────────────┘
                                       │
                        refund(mandateId) ────► LP, only after the mandate is Closed
```

The coordinator never holds tokens. `PositionVault` never pays a keeper; the reward is separate from LP
principal, which always stays in vault custody.

## 2. Funding

| Step | Rule |
| --- | --- |
| `deposit(mandateId, amount)` | permissionless, `amount > 0`, mandate must exist and not be `Closed` |
| Funding target | the coordinator requires `escrowOf(mandateId) ≥ maxKeeperReward` in `openRound` |
| Alternative timing | the LP may fund at mandate creation, any time before opening the round, or top up later |

Requiring the mandate's whole reward cap up front, rather than each proposal's requested amount, makes
the check objective and cheap: a round can only open when every reward it could possibly select is
already backed. A mandate with `maxKeeperReward = 0` needs no escrow.

Deposits are tracked per mandate in `Account { balance, totalDeposited, totalPaid, totalRefunded }`, so
one mandate can never spend another's rewards. `totalEscrowed` and `totalRewardsPaid` aggregate across
mandates.

## 3. Payout path

`payKeeper(mandateId, roundId, keeper, amount)` is guarded four ways:

1. **Caller** must be the mandate's coordinator (`IPositionVault(mandate.vault).coordinator()`);
2. **Amount** must not exceed the mandate's `maxKeeperReward`, rechecked here independently of the
   coordinator;
3. **Duplicate**: `rewardPaid[roundId]` is set before the transfer, so a second claim for the same
   round reverts with `RewardAlreadyPaid(roundId)` — the only reward path is idempotent per round;
4. **Balance**: `balance >= amount` (`InsufficientEscrow(available, required)`), and the debit is
   applied before the token transfer.

The coordinator calls it only after `PositionVault.executeRebalance` returned successfully, and only
after updating the round to `Executed`:

| Outcome | Reward | Bond | Counters |
| --- | --- | --- | --- |
| Executed | paid from escrow, `KeeperRewardPaid` emitted | released | `successfulExecutions += 1`, `totalRewardsEarned += reward` |
| Vault call reverted | **not paid**, escrow untouched | released, no penalty | unchanged |
| Expired after the deadline | **not paid**, escrow untouched | objective expiry penalty, remainder released | `expiredCommitments += 1` |
| Cancelled by LP/admin | **not paid** | released | unchanged |

The coordinator also checks `escrowOf(mandateId) >= requestedReward` *before* calling the vault. If the
escrow were somehow short, execution fails before the position moves, so a rebalance can never land
with an unpaid keeper.

`totalRewardsPaid` exists in both contracts: the escrow's is the token truth, the coordinator's is the
protocol counter. `KeeperRegistry.totalRewardsEarned` stays per keeper.

## 4. Refund

`refund(mandateId)` pays the mandate owner (`mandate.owner`, not the caller) the full remaining balance.

- only the LP may call it (`Unauthorized` otherwise);
- the mandate must be `Closed` (`MandateNotClosed` otherwise), so a live mandate cannot be defunded
  between rounds;
- a zero balance reverts with `ZeroAmount`, and the balance is zeroed before the transfer.

`MandateRegistry.closeMandate` requires the vault to be idle, so a refund cannot strand an execution.

## 5. P1 expiry accountability

| Requirement | Implementation |
| --- | --- |
| Clear execution deadline | `round.executionDeadline`, fixed at finalization from the winning proposal's deadline; the same value bounds execution and expiry, so they cannot disagree |
| Deadline is bounded | at submission `deadline > now` and `deadline ≤ proposalDeadline + executionWindow`, and `executionWindow ≤ 1 hours` |
| Expiry only after the deadline | `expireSelectedProposal` reverts with `ExecutionWindowOpen` while `block.timestamp <= executionDeadline` |
| Objective slash | `KeeperRegistry.recordExpiry` charges `expiryPenaltyBps` of the **locked bond** — a fixed, published percentage, invoked only when the deadline has provably passed |
| Bounded slash | `expiryPenaltyBps ≤ 5000` (50 %), applied to locked stake only; available and pending stake are untouchable, and the penalty goes to a fixed `penaltyRecipient` |
| No subjective claims | there is no strategy-quality, performance or APR input anywhere in the penalty path; a reverted execution releases the bond with no charge, because a revert is not a missed commitment |

Expiry is permissionless: anyone may trigger it after the deadline, and the slashed amount is returned
by the call and emitted in `ProposalExpired(roundId, proposalId, slashedAmount)`.

## 6. Events

| Event | Emitted by | Meaning |
| --- | --- | --- |
| `RewardEscrowFunded(mandateId, funder, amount, balance)` | escrow | escrow topped up |
| `KeeperRewardPaid(keeper, mandateId, amount)` | escrow | reward transferred, once per round |
| `RewardEscrowRefunded(mandateId, lp, amount)` | escrow | unused escrow returned after closure |
| `RebalanceExecuted(mandateId, roundId, keeper, oldTokenId, newTokenId, lower, upper)` | coordinator | successful execution |
| `RoundFailed(roundId)` | coordinator | vault call reverted, nothing paid |
| `ProposalExpired(roundId, proposalId, slashedAmount)` | coordinator | missed deadline and penalty applied |
| `RoundCancelled(roundId)` | coordinator | LP/admin stop, nothing paid |

## 7. Out of scope

- Multiple reward tokens per mandate; one escrow, one token.
- Rewards denominated in the pool's own currencies (the escrow is funded in the configured reward token).
- Streaming or vesting rewards, and per-proposal reward reservations (the cap check replaces them).
