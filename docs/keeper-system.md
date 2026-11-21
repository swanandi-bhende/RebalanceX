# Keeper system

Keepers are the supply side of RebalanceX. Anyone can register a wallet, bond stake, and compete
for every open round with a tick range and a reward ask. This document covers the on-chain registry,
the reputation model, the three bundled agents, and how a round is actually won and executed.

## 1. Economics in one paragraph

A keeper bonds `minStake` (5 RX in the demo deployment) into `KeeperRegistry`. Stake has two halves:
**available** (withdrawable after the cooldown) and **locked** (bonding an active commitment).
Proposing locks nothing immediately; selection locks the bond for the round. A successful execution
releases the bond, increments `successfulExecutions`, and pays the proposal's reward from the
LP-funded escrow in the same transaction. A selected keeper that lets `executionDeadline` pass can
be expired by anyone: the round expires, `expiredCommitments` increments, and a fixed, capped part of
the locked bond is slashed to the configured recipient. A plain revert inside the vault fails the
round without a penalty — it is not a missed commitment. There is no subjective slashing and no way
for a keeper to edit its own counters.

## 2. Registry state and lifecycle

```text
register(amount) ──► Registrable, availableStake = amount
addStake(amount) ──► availableStake += amount
requestUnstake(n) ─► pendingUnstake = n, unlockAt = now + unstakeCooldown
withdrawUnstaked() ► after unlockAt: availableStake -= n, tokens returned
lockBond(k, n)  ───► operator only: availableStake -= n, lockedStake += n   (selection)
releaseBond(k,n) ──► operator only: lockedStake -= n, availableStake += n   (executed/failed)
recordExpiry(k,r) ─► operator only: slashed part of locked bond, expiredCommitments += 1
recordExecution(k,reward) ► operator only: successfulExecutions += 1, totalRewardsEarned += reward
```

Reads used by the app and the agents: `getKeeper(address)`, `isEligible(address)`,
`successRateBps(address)`, `minStake()`, `unstakeCooldown()`, `stakeToken()`.

`isEligible` is the gate for both `submitProposal` and `executeProposal`: registered, not jailed,
and holding at least `minStake` across available + locked stake. A keeper that withdraws below the
minimum can still be paid for work already selected, but cannot enter new rounds.

### Reputation counters

| Counter | Written when | Visible in |
| --- | --- | --- |
| `successfulExecutions` | `executeProposal` succeeds | `/keepers`, API `/api/keepers/:address` |
| `expiredCommitments` | `expireSelectedProposal` succeeds | same |
| `totalRewardsEarned` | successful execution (reward amount) | same |
| `successRateBps` | derived view | same |

## 3. The bundled agents

Three processes, one wallet each, same code, different strategy. They are **demo identities** for
the local chain — separate on-chain wallets with their own stake and counters, not independent
production operators. The UI labels them as such everywhere they appear.

| Agent | Env key | Strategy | Default ask |
| --- | --- | --- | --- |
| Alpha | `KEEPER_ALPHA_PRIVATE_KEY` | ~50 % of `targetWidth`, centred on the reference tick | 40 % of cap |
| Beta | `KEEPER_BETA_PRIVATE_KEY` | `targetWidth`, centred | 60 % of cap |
| Gamma | `KEEPER_GAMMA_PRIVATE_KEY` | `maxWidth`, centred (maximum tolerance) | 25 % of cap |

Source: `backend/keepers/src/strategies/{alpha,beta,gamma}.ts`, candidate construction and local
validation in `backend/keepers/src/range.ts`, the loop in `backend/keepers/src/agent.ts`.

### Poll loop

1. **Discovery** — scan `MandateCreated` logs from `KEEPER_START_BLOCK` in chunks, keep ids whose
   mandate is `Active`. No API dependency: the agents read the chain directly.
2. **Vault snapshot** — `status()`, `currentTickLower()`, `currentTickUpper()`.
3. **No active round** — read the pool tick from `StateView.getSlot0`, check
   `MandateRegistry.isCooldownActive` and the trigger (current tick within
   `triggerBufferTicks` of or beyond a range edge), then `openRound(mandateId, tick)`. Opening is
   permissionless; the first agent to land it wins the race and the others' calls revert harmlessly.
4. **Open round** — past `proposalDeadline` → `finalizeRound`; otherwise build a candidate, validate
   it locally (same filters the contract applies: spacing, width band, centre deviation, containment,
   reward cap, drift), and `submitProposal` with `deadline = proposalDeadline + executionWindow`.
   Each agent proposes at most once per round.
5. **Selected round** — past `executionDeadline` → `expireSelectedProposal`; if this wallet owns the
   selection, re-read the pool tick, confirm drift and trigger still hold, then `executeProposal`.
6. Every attempt appends a line to `.data/keeper-transactions.jsonl`.

### Deadlines that matter

`executionWindow` is a coordinator parameter (30 minutes by default, 300 s in the local demo).
A proposal's `deadline` field is the keeper's execution commitment, and
`round.executionDeadline` becomes exactly that value when the proposal is selected. The agents
always choose `proposalDeadline + executionWindow`, the latest allowed value; the frontend propose
page does the same after reading `executionWindow()` on chain. Choosing the proposal deadline
instead makes the round impossible to execute and is rejected by the payouts/expiry path.

## 4. What a keeper does *not* control

- It cannot move LP principal: the vault only rebalances when the coordinator calls it, and only
  within the mandate's rules.
- It cannot choose the winning proposal: `finalizeRound` is permissionless and deterministic.
- It cannot execute someone else's selection: `executeProposal` requires `msg.sender == keeper`.
- It cannot edit reputation or unilaterally unlock stake.

## 5. Running against the local chain

```bash
npm run local:deploy     # deploys, seeds vault/mandate/escrow, registers the three keepers
npm run keepers          # all three loops in one process
# or
npm run keeper:alpha     # a single agent
```

Keeper keys come from the root `.env` (written by `scripts/local-env.mjs` from anvil's public
development keys). `KEEPER_DRY_RUN=1` plans without sending; `KEEPER_POLL_MS`,
`KEEPER_ALPHA_REWARD` / `BETA` / `GAMMA` and `KEEPER_START_BLOCK` are the tuning knobs. See
`backend/keepers/README.md` for the full variable table.

## 6. Integrated evidence (round 17, local chain 84532)

Three proposals arrived inside the 45 s window and the coordinator selected the lowest score:

| Proposal | Keeper | Range | Width | Ask | Width | Centre | Reward | Score |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 32 (winner) | Gamma `0x15d3…6A65` | 1980…4380 | 2400 | 0.25 | 0.50 | 0.0667 | 0.25 | **0.2667** |
| 33 | Alpha `0x3C44…93BC` | 2880…3480 | 600 | 0.40 | 0.25 | 0.0667 | 0.40 | 0.2792 |
| 34 | Beta `0x90F7…b906` | 2580…3780 | 1200 | 0.60 | 0.00 | 0.0667 | 0.60 | 0.3167 |

Gamma executed; the vault's PositionManager NFT moved from 5 to 6, ticks 1980…4380, and the keeper
counter moved to 3 executions / 0.75 RX earned. Transaction hashes are in
[testing.md §14](testing.md#14-integrated-end-to-end-run-local-chain).

## 7. Limitations

- The three strategies are fixed demo behaviours; there is no fee-market, latency or MEV strategy.
- Agents poll every 5 s and rely on the local chain's 2 s blocks; there is no mempool strategy.
- One process can host all three wallets (`npm run keepers`) — convenient for the demo, not a
  production isolation model.
- No keeper-side encryption of keys; they sit in the root `.env`, written by the local script with
  anvil's public development keys. Never reuse those keys beyond the local chain.
