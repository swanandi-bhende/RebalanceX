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

| V2 source | Events |
| --- | --- |
| `PortfolioFactory` | `PortfolioCreated` |
| `PortfolioAuthorizationRegistry` | `PortfolioRegistered`, `PoolRegistered`, `PoolSupportUpdated`, `ExecutionOpened`, `ExecutionClosed`, configuration events |
| `PortfolioMandateRegistry` | `MandateCreated`, `MandateUpdated`, `MandatePaused`, `MandateResumed`, `MandateClosed`, `ExecutionRecorded` |
| each discovered portfolio vault | `PortfolioStatusChanged`, `PositionAdded`, `PositionRemoved`, `PositionUpdated`, `ChildVaultAdded`, `ChildVaultRemoved`, `AllocationUpdated`, `RiskBudgetUpdated`, `CapitalAllocated`, `PlanExecuted`, `CoordinatorUpdated`, pause/resume and flows |
| `PortfolioCoordinator` | `RoundOpened`, `ProposalSubmitted`, `ProposalRejected`, `ProposalSelected`, `PlanExecuted`, `RoundExpired`, `RoundCancelled`, `RoundFailed` |
| `PortfolioRewardEscrow` | `EscrowFunded`, `KeeperRewardPaid`, `EscrowRefunded` |

Vaults are discovered from `VaultCreated` (V1) or a factory/registry creation event (V2), so logs
from vaults created in the same chunk as their first mint are picked up in a second pass. Events are
applied in `(blockNumber, logIndex)` order.

### Ordering, duplicates and reorgs

The V2 fold is designed to converge:

- logs are sorted by `(blockNumber, logIndex)` before they are applied, so the same set delivered in
  any order produces the same snapshot;
- every applied log is recorded by `txHash:logIndex` in an idempotency ledger (`portfolio.applied`),
  so a restart that re-reads a block, or a duplicate log, changes nothing;
- round and proposal statuses are monotonic, so a replayed `RoundOpened` cannot undo a selection or
  execution that was already folded;
- the ledger is pruned behind a 512-block window;
- the last indexed block hash is stored in `tip`. If it no longer matches the chain, the indexer logs
  a reorg and rebuilds the whole snapshot from `INDEXER_START_BLOCK` (at most once a minute), because
  a disposable cache can always be rebuilt and merging two forks cannot.

`npm run test:backend` replays a full round in reverse, interleaved and duplicated order, and
rebuilds a fork, asserting identical snapshots.

## Storage

| Path | Contents |
| --- | --- |
| `.data/indexer-state.json` | the snapshot: V1 pools/vaults/mandates/rounds/proposals/keepers/executions/payouts/escrows, the separate V2 `portfolio` slice, `lastIndexedBlock`, `tip`, reconciliation counters |
| `.data/indexer-health.json` | status, chain id, head vs indexed block, `lagBlocks`, last error, record counts |

Both are written atomically and are safe to delete. The snapshot is disposable by design: onchain
state is the source of truth, and nothing is accepted that a log replay would not reproduce.

## Reconciliation

Every tenth cycle the indexer re-reads live state for every mandate, the 50 most recent rounds (with
their proposals and score breakdowns) and every keeper, then corrects any field that drifted from the
contracts. The number of corrections is reported as `reconciliation.adjustments`.

V2 portfolios get their own pass: the 25 newest portfolios are re-read through
`portfolioView`, `positions()`, `allocation()`, `riskBudget()` and the mandate registry, and the 10
most recent rounds per portfolio through `getRound`/`getProposal`. Positions removed outside the
indexed window are dropped. The event-derived escrow ledger is compared with `escrowOf` and a
mismatch is logged and counted, but the ledger itself is never rewritten from the chain.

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
| `INDEXER_CHUNK_BLOCKS` | `2000` | blocks per `eth_getLogs` request. Some RPCs reject ranges above 200; set `200` there |
| `INDEXER_STATE_FILE` | `.data/indexer-state.json` | snapshot path |
| `INDEXER_REBUILD` | — | `1` replays from `INDEXER_START_BLOCK`, ignoring the snapshot |
| `PORTFOLIO_REGISTRY_ADDRESS`, `PORTFOLIO_FACTORY_ADDRESS`, `PORTFOLIO_MANDATE_REGISTRY_ADDRESS`, `PORTFOLIO_COORDINATOR_ADDRESS`, `PORTFOLIO_REWARD_ESCROW_ADDRESS` | — | V2 contracts; unset means V1 only, and the V2 slice stays empty |

Contract addresses come from the same shared `ChainConfig` as the API (see
[../api/README.md](../api/README.md)), so both processes always describe the same deployment. A
snapshot written for another chain id is rejected at startup.

```bash
npm run indexer     # from the repository root
```
