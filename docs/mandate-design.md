# MandateRegistry — LP constraints onchain

Source: [MandateRegistry.sol](../backend/contracts/src/MandateRegistry.sol),
interface: [IMandateRegistry.sol](../backend/contracts/src/interfaces/IMandateRegistry.sol),
tests: [MandateRegistry.t.sol](../backend/contracts/test/MandateRegistry.t.sol).

## 1. What it is

One mandate per PositionVault, written by the vault's LP. The registry stores the constraints and
answers the coordinator's eligibility questions. It never holds tokens, never calls PositionManager,
and never decides an execution — it only says whether a proposal is inside the LP's rules.

## 2. Binding to custody

`createMandate(vault, params)` reads identity from the vault rather than trusting the caller:

| Stored field | Source |
| --- | --- |
| `mandateId` | `vault.mandateId()` (immutable, set by `PositionVaultFactory`) |
| `owner` | `vault.owner()`, and must equal `msg.sender` |
| `vault` | the argument, required to pass `factory.isRegisteredVault` |
| `poolId` | `vault.poolId()` |
| `tickSpacing` | `vault.poolKey().tickSpacing` |

A second mandate for the same vault reverts, so the mapping stays one-to-one with custody. A
non-owner, an unregistered vault, or a vault id mismatch all revert.

## 3. Fields

| Field | Meaning |
| --- | --- |
| `targetWidth` | preferred range width in ticks (used by scoring) |
| `minWidth` / `maxWidth` | hard width bounds |
| `maxCenterDeviation` | how far the proposed midpoint may sit from the round's reference tick |
| `triggerBufferTicks` | distance from a boundary at which the keeper should consider acting |
| `maxTickDrift` | current-tick movement tolerated between proposal and execution |
| `maxSlippageBps` | slippage bound, capped at 10 000 |
| `maxAmount0` / `maxAmount1` | maximum token amounts an execution may require |
| `maxKeeperReward` | reward ceiling per successful execution |
| `requireTickContainment` | when true, the live tick must sit inside a proposed range at submission and execution |
| `cooldownSeconds` | minimum gap between recorded executions |
| `proposalWindowSeconds` | how long a round accepts proposals |
| `widthWeight`, `centerWeight`, `rewardWeight` | score weights in parts per million; must sum to 1 000 000 and each is capped at 800 000 |
| `version` | starts at 1, increments on every material update |
| `status` | `Active` / `Paused` / `Closed` |
| `createdAt`, `updatedAt`, `lastExecutedAt` | timestamps for the indexer and cooldown |

## 4. Lifecycle and rules

```
create → Active ⇄ Paused → Closed (terminal)
```

| Rule | Implementation |
| --- | --- |
| Only the LP can update, pause, resume or close | `_requireOwner`, comparing `msg.sender` to `owner` |
| Material changes bump the version | `_isSameParams` rejects no-ops (`NoChange`); any accepted update does `version += 1` |
| Old proposals cannot execute against a newer version | `isVersionCurrent(mandateId, version)` is false unless status is `Active` **and** version matches |
| Updates cannot happen during an active vault execution | `_requireIdleVault` reads `vault.activeExecutionId()` and reverts `VaultExecutionActive`; the same guard covers pause and close |
| Paused or closed mandates cannot open new rounds | `canOpenRound` requires `Active` and an idle vault |
| Closed is terminal | `closeMandate` is idempotent-safe (second call reverts), `resumeMandate` rejects `Closed`, `updateMandate` rejects `Closed` |
| Valid tick ranges and limits | `_validateParams` on create and update, `isRangeAllowed` on every proposed range |

`NoChange` matters: an update that changes nothing reverts instead of silently bumping the version,
so a coordinator cannot be tricked into treating an unchanged mandate as new.

## 5. Range validation

`isRangeAllowed(mandateId, referenceTick, tickLower, tickUpper)` returns true only when **all** hold:

1. status is `Active`;
2. `tickLower < tickUpper`;
3. both ticks are inside `TickMath.MIN_TICK..MAX_TICK`;
4. both are aligned to the pool's `tickSpacing`;
5. `minWidth <= tickUpper - tickLower <= maxWidth`;
6. `|midpoint - referenceTick| <= maxCenterDeviation`, where the midpoint is the integer mean of the
   two ticks.

The midpoint uses integer division, so odd widths round toward zero — at most a one-tick asymmetry,
which the coordinator rechecks alongside `maxTickDrift`.

`isRangeAllowed` is a pure view over stored rules: it does not bump the version or mutate state, so
the coordinator can evaluate any number of proposals in a round.

`isInitialRangeAllowed(mandateId, tickLower, tickUpper)` applies rules 1–5 only. It is what
`PositionVault.initializePosition` calls before minting the first range: centre deviation and
containment are measured from a round's reference tick, which does not exist until the vault already
holds a position, so they are enforced on proposals rather than on the position that establishes the
starting range. An active mandate is still required — a paused, closed or unknown mandate rejects the
initial mint. `PositionVaultFactory.createVault` reverts `MandateRegistryNotSet` until the factory's
`mandateRegistry` is configured, so every deployed vault performs this check; there is no
zero-registry path that skips it.

## 6. Cooldown and proposal window

- `recordExecution(mandateId)` — coordinator only (`vault.coordinator()`), active mandates only —
  stamps `lastExecutedAt`. `isCooldownActive` then reports whether
  `block.timestamp < lastExecutedAt + cooldownSeconds`.
- `proposalDeadline(mandateId, openedAt)` = `openedAt + proposalWindowSeconds`;
  `isProposalWindowOpen` additionally requires an active mandate. `uint64` arithmetic is widened to
  `uint256` before the addition, so a far-future timestamp cannot wrap.

## 7. Deliberately out of scope

- Scoring and selection — that is `RebalanceCoordinator`.
- Enforcing `maxTickDrift`, `maxAmount0/1`, `maxSlippageBps`, `maxKeeperReward` at execution: the
  values are stored here and must be rechecked by the coordinator in the executing transaction, next
  to the vault call.
- Reward escrow accounting — that belongs to `RewardEscrow` (see [escrow-design.md](escrow-design.md)).
