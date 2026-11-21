# Keeper agents

Three offchain agents — Alpha, Beta and Gamma — compete for the same LP mandates. They share chain
plumbing but not strategy, wallets or decisions. Source: [`backend/keepers`](../backend/keepers),
startup instructions: [`backend/keepers/README.md`](../backend/keepers/README.md).

## Why three agents

The coordinator's score is deterministic and public, so different risk appetites should produce
different proposals rather than one bot racing itself:

| Agent | Width | Centre | Reward posture |
| --- | --- | --- | --- |
| Alpha | ~50 % of `targetWidth` (clamped to `[minWidth, maxWidth]`) | exactly the round reference tick | lowest — competes on price |
| Beta | `targetWidth` | exactly the round reference tick | moderate — balances width penalty and centre penalty |
| Gamma | `maxWidth` | exactly the round reference tick | own configured value — tolerates fewer rebalances for wider ranges |

Each reward is clamped to the mandate's `maxKeeperReward`. Ties resolve on the chain
(lower score → lower reward → earlier submission → keeper address → proposal id), so agents do not
need to coordinate.

## Process structure

```
src/index.ts          CLI: all | alpha | beta | gamma
src/config.ts         env parsing, per-agent wallet + reward, chain definition
src/agent.ts          shared loop: discovery, round lifecycle, execution, tx recording
src/strategy.ts       Strategy interface + shared plan assembly and local validation
src/strategies/*.ts   Alpha / Beta / Gamma width, centre and reward choices
src/range.ts          tick alignment, range construction, validation rules
src/abis.ts           minimal human-readable ABIs (viem parseAbi)
src/types.ts          protocol structs and status enums
src/utils.ts          retry/backoff, logging, JSONL transcripts
```

Strategy code never touches viem clients; the agent never chooses a width. That separation is what
keeps "Keeper Alpha is tight" a one-line description instead of a fork of the runtime.

## Poll lifecycle

```
load mandates (MandateCreated logs → getMandate → Active only)
└─ for each mandate
   ├─ vault.status != Active → skip
   ├─ activeRoundOf == 0
   │  ├─ keeper registry says ineligible → skip
   │  ├─ cooldown active → skip
   │  ├─ trigger not met at StateView tick → skip
   │  └─ openRound(mandateId, tick)
   └─ active round
      ├─ Open + window closed → finalizeRound
      ├─ Open + window open → plan → validate → submitProposal
      ├─ Selected + deadline passed → expireSelectedProposal (permissionless)
      └─ Selected + we are the keeper
         ├─ re-read StateView tick
         ├─ |tick − referenceTick| > proposal.maxTickDrift → skip
         ├─ trigger no longer met → skip
         └─ executeProposal(roundId)
```

The trigger rule mirrors the coordinator: the tick is outside the vault's range, or within
`triggerBufferTicks` of either edge.

## Local validation before submitting

`range.ts` rejects a candidate unless it:

- has `tickLower < tickUpper` and both inside `±887272`;
- is aligned to the mandate's `tickSpacing` on both ends;
- has a width inside `[minWidth, maxWidth]`;
- has a midpoint within `maxCenterDeviation` of the round reference tick;
- contains the current tick when the mandate sets `requireTickContainment`;
- asks for no more than `maxKeeperReward`.

The proposal deadline is the round's `proposalDeadline` plus the coordinator's `executionWindow`,
which is exactly the range the contract accepts.

## Failure handling

| Failure | Behaviour |
| --- | --- |
| RPC read error | retried up to 4 times with exponential backoff; the mandate is skipped for that poll |
| Lost race (`RoundAlreadyOpen`, `TriggerNotMet`, proposal window closed) | logged as a failed transaction; the loop continues |
| Failed `submitProposal` | the round is removed from the in-memory "already proposed" set, so the next poll retries |
| Transaction pending | uses the pending nonce and waits for a receipt (90 s), then records `confirmed` or `failed` |
| Stale tick at execution | local drift/trigger recheck skips execution; the round can then be expired by anyone |
| Agent not registered | startup warns when `KEEPER_REGISTRY_ADDRESS` reports `isEligible == false` |

## Observability

Every action appends one line to `KEEPER_LOG_FILE` (default `.data/keeper-transactions.jsonl`):

```json
{"ts":"2026-11-20T10:00:00.000Z","agent":"alpha","action":"submitProposal","status":"confirmed",
 "mandateId":"0x…","roundId":"7","hash":"0x…"}
```

`KEEPER_DRY_RUN=1` records `dry-run` lines with the intended calldata arguments and sends nothing,
which is the recommended way to verify configuration before a demo.

## Key handling

The keepers read only `KEEPER_{ALPHA,BETA,GAMMA}_PRIVATE_KEY`. They never load an LP key, never ask
the vault for owner rights, and cannot redirect a payout: rewards come from `RewardEscrow` to the
selected keeper, and every settlement in a migration pays the vault. Keys live in the repository
`.env` for the demo; a real deployment should use a keystore or an external signer.
