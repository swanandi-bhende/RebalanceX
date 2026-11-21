# RebalanceX read API

Read-only HTTP API over a RebalanceX deployment. It answers every request from onchain state and
falls back to the indexer snapshot when the chain read fails, so a stale index degrades the response
instead of taking the endpoint down.

The API is a **view**. It never authorizes a rebalance and never modifies a proposal score: selection
happens in `RebalanceCoordinator`, and execution is signed by the selected keeper's own wallet.

## Endpoints

| Endpoint | Returns |
| --- | --- |
| `GET /api/health` | chain id, RPC URL, configured addresses, head block/time, indexer health, snapshot freshness, record counts |
| `GET /api/pools` | pool, live tick/sqrt price/liquidity, vaults on the pool, support flag |
| `GET /api/mandates` | every mandate, with vault state and current range |
| `GET /api/mandates/:id` | one mandate, its vault, escrow, rounds and outstanding selection |
| `GET /api/mandates/:id/rounds` | that mandate's rounds, newest first |
| `GET /api/rounds/:id/proposals` | the round, every proposal in it and the score breakdown |
| `GET /api/keepers` | registered keepers, stake, executions, rewards |
| `GET /api/keepers/:address` | one keeper: stake (available + locked), reputation, recent events |
| `GET /api/executions/:id` | one execution by round id: old and new token id, new range, tx |

A 404 lists the routes above. Every other method returns `405`; `OPTIONS` returns `204` for CORS.

## Response envelope

List and detail responses carry provenance alongside the payload:

```json
{
  "data": [],
  "source": "onchain",
  "lastIndexedBlock": 912,
  "indexedAt": "2026-11-21T17:07:02.572Z",
  "stale": false,
  "reconciliation": { "lastRunAt": "...", "lastRunBlock": 907, "adjustments": 100 }
}
```

`source` is `onchain` when the handler read the contracts directly and `index` when it served the
indexer snapshot instead. Treat `source: "index"` together with `stale: true` as "possibly behind the
chain" — `lagBlocks` in `/api/health` tells you by how much. `data` is `null` with a `404` when the
record exists in neither source.

## Setup

The API reads the single repository `.env` (loaded with `node --env-file`). Required:

| Variable | Meaning |
| --- | --- |
| `RPC_URL`, `CHAIN_ID` | chain to read |
| `POOL_MANAGER_ADDRESS`, `POSITION_MANAGER_ADDRESS`, `STATE_VIEW_ADDRESS` | Uniswap v4 stack |
| `REBALANCE_HOOK_ADDRESS`, `MANDATE_REGISTRY_ADDRESS`, `KEEPER_REGISTRY_ADDRESS` | RebalanceX core |
| `COORDINATOR_ADDRESS`, `VAULT_FACTORY_ADDRESS`, `REWARD_ESCROW_ADDRESS` | round, vault and escrow addresses |

Optional:

| Variable | Default | Meaning |
| --- | --- | --- |
| `API_PORT` | `4000` | listen port |
| `API_CORS_ORIGIN` | `http://localhost:3000` | allowed browser origin |
| `REWARD_TOKEN_ADDRESS`, `BOND_TOKEN_ADDRESS` | — | shown in health/escrow output |
| `INDEXER_STATE_FILE` | `.data/indexer-state.json` | snapshot read as the fallback source |
| `INDEXER_POLL_MS` | `3000` | indexer poll used by `/api/health` |

## Run

```bash
npm run api                 # from the repository root, listens on :4000
npm run typecheck           # strict TypeScript, no chain needed

curl -s localhost:4000/api/health | jq
curl -s localhost:4000/api/mandates | jq '.data[].mandateId'
```

For a seeded local chain, see [../../docs/local-demo.md](../../docs/local-demo.md).
