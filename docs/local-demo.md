# Local demo: deploy, seed and run the keepers

> Historical record. The application no longer starts Anvil or rewrites `.env`. Use
> `docs/frontend-testing-guide.md` and the Base Sepolia commands in the README. The steps below
> describe an old local chain and must not be run against the current keeper keys.

End-to-end local run: an anvil chain, a seeded vault with one active mandate, three funded keeper
wallets, the indexer, the read API and three competing keeper agents. Everything below is scripted —
nothing is done by hand.

Target chain: **Base Sepolia's chain id (84532) simulated locally by anvil**. No testnet funds and no
real network are involved.

## 1. Start the chain

```bash
npm run anvil          # anvil --chain-id 84532 --block-time 2
```

Keep it running in its own terminal (or background it with a log: `npm run anvil > .data/anvil.log 2>&1 &`).

## 2. Deploy and seed

```bash
npm run local:deploy
```

`backend/contracts/script/DeployLocal.s.sol` deploys the full stack — PoolManager, PositionManager,
StateView, the `0xA00` hook (mined through `HookMiner`), vault factory, mandate registry, keeper
registry, reward escrow and coordinator — then:

- installs Permit2 at the canonical address, cleared through `anvil_setCode` (broadcasting the
  `DeployPermit2` call reverts inside `forge script`);
- creates the demo pool and a vault, deposits `1e21` of each token and mints the initial range at
  ticks `-600..600`;
- creates one active mandate (target width 1200, min 600, max 2400, max centre deviation 300,
  trigger buffer 120, max tick drift 60, reward cap `1e18`, cooldown 60 s, proposal window 45 s,
  execution window 300 s) and funds escrow with `5e18`;
- registers three keepers (anvil keys #2–#4) each staking `5e18`.

The addresses and the deployment block are written to `backend/contracts/deployments/local.json`.

## 3. Generate the environment

`local:deploy` already runs this step; run it again after any redeploy:

```bash
npm run local:env
```

`scripts/local-env.mjs` rewrites the root `.env` (backing the previous one up to `.env.bak`) with the
addresses, the three keeper keys and `INDEXER_START_BLOCK` / `KEEPER_START_BLOCK` set to the
deployment block. The anvil development keys are public test constants from the default
`test test test ... junk` mnemonic — they are worthless on any real network and are never used
outside the local chain.

## 4. Start the backend

```bash
npm run indexer        # snapshot into .data/indexer-state.json
npm run api            # http://localhost:4000
```

Check both:

```bash
curl -s localhost:4000/api/health | jq '.status, .indexer.counts'
```

## 5. Move the price to trigger a rebalance

The vault sits at `-600..600` and the pool is created at tick 0, so nothing triggers at first. Move
the pool outside the range (and inside the trigger buffer):

```bash
npm run local:move                # DEMO_TARGET_TICK, default 1500
```

## 6. Run the keepers

```bash
npm run keepers                   # Alpha, Beta, Gamma in one process
# or, for three separate processes:
npm run keeper:alpha & npm run keeper:beta & npm run keeper:gamma
```

Each agent discovers the mandate from `MandateCreated`, sees the trigger, opens a round at the live
tick, proposes, and — once the 45 s proposal window closes — the winner executes:

```text
[keeper:alpha] round 1: proposing 1200..1800 (width 600, centre 1500, reward 400000000000000000)
[keeper:beta]  round 1: proposing  900..2100 (width 1200, centre 1500, reward 600000000000000000)
[keeper:gamma] round 1: proposing  300..2700 (width 2400, centre 1500, reward 250000000000000000)
[keeper:gamma] round 1: selected, executing at tick 1500
```

Every action is appended to `.data/keeper-transactions.jsonl`.

## 7. Verify

```bash
MANDATE=0xe8bf...   # mandates[0].mandateId from deployments/local.json
curl -s "localhost:4000/api/mandates/$MANDATE/rounds" | jq '.data[0]'
curl -s "localhost:4000/api/rounds/1/proposals" | jq '.data.proposals[] | {keeper, tickLower, tickUpper, score}'
curl -s "localhost:4000/api/executions/1" | jq '.data'
```

Onchain confirmation (the vault's range should no longer be `-600..600`):

```bash
cast call <VAULT_ADDRESS> "currentTickLower()(int24)" --rpc-url http://127.0.0.1:8545
cast call <VAULT_ADDRESS> "currentTickUpper()(int24)" --rpc-url http://127.0.0.1:8545
```

## Restarting the demo

Anvil keeps nothing on disk, so a restart wipes the deployment. After starting a fresh anvil:

```bash
npm run local:deploy      # redeploys, reseeds and rewrites .env
rm -f .data/indexer-state.json .data/indexer-health.json
npm run local:move
```

Deleting the snapshot matters: it still points at the old chain's height and would otherwise resume
past the new deployment.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| keepers log "eligible" but never act | no trigger: check the pool tick against the vault range and `npm run local:move` |
| `openRound` reverts for two of three keepers | expected — one keeper wins the race, the other two hit `RoundAlreadyOpen` |
| rounds stay `Selected` then go `Expired` | the selected keeper could not execute in time (tick drift, trigger gone, or a vault revert) |
| API returns `source: "index"` | the chain read failed; check `RPC_URL` and `/api/health` for the indexer's `lastError` |
