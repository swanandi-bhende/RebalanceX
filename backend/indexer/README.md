# RebalanceX event indexer

Tails the deployment's event logs and keeps a JSON snapshot that the API can fall back on. Every
record is derived from contract events only, so the whole snapshot can be thrown away and rebuilt.

## What it indexes

| Source | Events |
| --- | --- |
| `PoolManager` | `Initialize` |
| `PositionVaultFactory` | `VaultCreated` |
| `MandateRegistry` | `MandateCreated`, `MandateUpdated`, `MandatePaused`, `MandateResumed`, `MandateClosed`, `ExecutionRecorded` |
| `KeeperRegistry` | `KeeperRegistered`, `KeeperStakeChanged`, `UnstakeRequested`, `StakeWithdrawn`, `BondLocked`, `BondReleased`, `KeeperExecutionRecorded`, `KeeperCommitmentExpired`, `KeeperJailed` |
| `RebalanceCoordinator` | `RoundOpened`, `ProposalSubmitted`, `ProposalRejected`, `ProposalSelected`, `ProposalExpired`, `RebalanceExecuted`, `RoundCancelled`, `RoundFailed` |
| `RewardEscrow` | `RewardEscrowFunded`, `KeeperRewardPaid` |
| each discovered vault | initial mint, `RebalanceExecuted`, exit and withdrawal events |

Vaults are discovered from `VaultCreated`, so logs from vaults created in the same chunk as their
first mint are picked up in a second pass. Events are applied in `(blockNumber, logIndex)` order.

## Storage

| Path | Contents |
| --- | --- |
| `.data/indexer-state.json` | the snapshot: pools, vaults, mandates, rounds, proposals, keepers, executions, payouts, escrow balances, `lastIndexedBlock`, reconciliation counters |
| `.data/indexer-health.json` | status, chain id, head vs indexed block, `lagBlocks`, last error, record counts |

Both are written atomically and are safe to delete. The snapshot is disposable by design: onchain
state is the source of truth, and nothing is accepted that a log replay would not reproduce.

## Reconciliation

Every tenth cycle the indexer re-reads live state for every mandate, the 50 most recent rounds (with
their proposals and score breakdowns) and every keeper, then corrects any field that drifted from the
contracts. The number of corrections is reported as `reconciliation.adjustments`.

## Rebuild from scratch

```bash
# 1. stop the indexer
# 2. discard the snapshot
rm -f .data/indexer-state.json .data/indexer-health.json
# 3. replay from INDEXER_START_BLOCK
npm run indexer
```

`INDEXER_REBUILD=1 npm run indexer` does the same without deleting files: it ignores the stored
snapshot and replays from the configured start block.

**Always delete the snapshot when the chain is recreated.** A restarted anvil starts again at block 1,
so a snapshot that remembers `lastIndexedBlock: 1203` will resume past the new deployment and index
nothing — the symptom is an empty API against a fully seeded chain.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `RPC_URL`, `CHAIN_ID` | required | chain to follow |
| `INDEXER_START_BLOCK` | head − 1000 | first block scanned; set it to the deployment block |
| `INDEXER_POLL_MS` | `3000` | poll interval |
| `INDEXER_STATE_FILE` | `.data/indexer-state.json` | snapshot path |
| `INDEXER_REBUILD` | — | `1` replays from `INDEXER_START_BLOCK`, ignoring the snapshot |

Contract addresses come from the same shared `ChainConfig` as the API (see
[../api/README.md](../api/README.md)), so both processes always describe the same deployment. A
snapshot written for another chain id is rejected at startup.

```bash
npm run indexer     # from the repository root
```
