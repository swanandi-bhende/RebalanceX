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

### V2 portfolios

| Endpoint | Returns |
| --- | --- |
| `GET /api/portfolios?owner=0x…` | V2 portfolios, newest first; `owner` filters to one LP wallet |
| `GET /api/portfolios/:portfolioId` | identity, lifecycle, mandate, allocation config, risk budget, escrow, recent rounds |
| `GET /api/portfolios/:portfolioId/positions` | every child position with its range, liquidity and pool details (fees, spacing, hook, live tick) |
| `GET /api/portfolios/:portfolioId/allocation` | target weights plus current weights (each slot's liquidity share) and per-slot deviation |
| `GET /api/portfolios/:portfolioId/risk` | mandate and vault risk budgets against worst-case token usage, with violations |
| `GET /api/portfolios/:portfolioId/rounds` | every portfolio round, its proposals and execution |
| `GET /api/portfolios/:portfolioId/rounds/:roundId` | one round and its proposals with plans and score breakdowns |
| `GET /api/portfolios/:portfolioId/executions` | plan executions, capital allocations, reward payouts and escrow ledger |
| `GET /api/keepers/:address/portfolio-performance` | that keeper's V2 proposals, selections, executions, rewards and per-portfolio totals |

V2 routes only ever read the portfolio records. A chain without the V2 contracts answers
`configured: false` with an empty list — it never relabels V1 mandates as portfolios, and a V1
mandate id requested as a portfolio is a `404 portfolio_not_found`.

Risk usage is the **worst-case token split over each position's range**, the same price-free bound
`PortfolioMandateRegistry.validatePlan` uses, so "within budget" means the same thing in both places.
Allocation weights are liquidity shares, not a USD valuation: the contracts never price a portfolio.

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
| `PORTFOLIO_REGISTRY_ADDRESS` | — | V2 portfolio registry; absent disables every V2 route's onchain reads |
| `PORTFOLIO_MANDATE_REGISTRY_ADDRESS` | — | V2 mandate (risk budgets) |
| `PORTFOLIO_COORDINATOR_ADDRESS` | — | V2 round competition |
| `PORTFOLIO_FACTORY_ADDRESS`, `PORTFOLIO_REWARD_ESCROW_ADDRESS` | — | V2 creation and rewards |

## Run

```bash
npm run api                 # from the repository root, listens on :4000
npm run typecheck           # strict TypeScript, no chain needed

curl -s localhost:4000/api/health | jq
curl -s localhost:4000/api/mandates | jq '.data[].mandateId'
```

For a seeded local chain, see [../../docs/local-demo.md](../../docs/local-demo.md).
