# Developer operations

This is the operator note. Judges and first-time users should follow `docs/demo-runbook.md`.
Browser QA steps stay in `docs/frontend-testing-guide.md`.

The application runs on Base Sepolia, chain id `84532`. Do not start Anvil. Do not run a command that
rewrites `.env` or the keeper keys. Do not redeploy to test the UI.

## Start

From the repository root, four terminals:

```bash
npm run indexer
npm run api
npm run keepers
npm run web
```

Open `http://localhost:3000`. There is no public deployment URL yet.

`npm run keepers` is dry-run. It does not submit transactions. `KEEPER_SUBMIT=1` is refused because
the V1 and portfolio agents share wallets.

Addresses come from `backend/contracts/deployments/base-sepolia.json` and
`base-sepolia-v2.json`. The process overlay does not write `.env`.

## Health

```bash
curl -sS http://localhost:4000/api/health
curl -sS -o /dev/null -w "%{http_code}\n" http://localhost:3000
```

Indexer progress is `.data/base-sepolia-v2-indexer-health.json`. Do not delete
`.data/base-sepolia-v2-indexer-state.json`. A public RPC rejects `eth_getLogs` wider than 200 blocks.
The indexer and keepers already use that chunk size.

## Stop

Ctrl+C in each terminal. Restart with the same four commands. Do not repeat a successful deposit,
escrow funding, execution, or exit.

## Tests

```bash
npm run typecheck
npm run test:web
npm run build:web
npm run contracts:test
```

Foundry tests run in memory. They do not need Anvil.
