# Deploy RebalanceX

The free public site is Vercel Hobby plus the public Base Sepolia RPC. Do not deploy `fly.toml`. Exact values are in `docs/vercel-environment-variables.md`. Limits and the reason there is no indexer are in `docs/free-deployment-guide.md`.

The contracts are already on Base Sepolia (chain id 84532). This guide does not deploy anything.

`npm run deploy:check` reports whether this checkout is safe to put on Vercel. It does not print secret values and it does not send transactions.

## What runs where

| Component | Where it runs | Why |
|---|---|---|
| Next.js site (`frontend/`) | Vercel | It is a standard Next.js app. It does not import the other workspaces. |
| Read API (`backend/api`) | A long-running Node 22 process | It reads the indexer snapshot from disk and answers the browser. A serverless function would not share that file. |
| Indexer (`backend/indexer`) | A long-running Node 22 process with a persistent disk | It follows Base Sepolia and writes `.data/base-sepolia-v2-indexer-state.json`. Vercel disk is ephemeral. |
| Keepers (`backend/keepers`) | A long-running Node 22 process | They poll chain state. They must start in monitoring mode. |
| Contracts | Base Sepolia, already deployed | Do not redeploy for this setup. |
| RPC | `https://sepolia.base.org`, or your own Base Sepolia HTTPS endpoint | The browser uses `NEXT_PUBLIC_RPC_URL`. The API, indexer, and keepers use `RPC_URL`. |

The browser calls the API directly. The API must allow the exact Vercel origin. There is no authentication on the API. It only accepts `GET` and `OPTIONS`.

## Vercel project settings

Use these settings when you import the GitHub repository. Do not deploy until the environment variables below are filled.

| Setting | Value |
|---|---|
| Root Directory | `frontend` |
| Framework Preset | Next.js |
| Node.js Version | 22.x |
| Install Command | default `npm install` |
| Build Command | default `next build` (or `npm run build`) |
| Output Directory | leave empty. Next.js sets this. |
| `vercel.json` | not used |

If Vercel says it cannot find `next`, set the Install Command to `cd .. && npm install` so the root workspace lockfile is used, and keep the Root Directory as `frontend`.

The production build refuses to finish on Vercel when `NEXT_PUBLIC_RPC_URL` is missing or contains `localhost` or `127.0.0.1`, when a required contract address is missing, when the chain id is not 84532, or when `NEXT_PUBLIC_ENABLE_LOCAL_WALLET` is `1`. `NEXT_PUBLIC_API_URL` stays unset for the free site. A localhost value in that variable still fails the build.

## Part A — Import the GitHub repository

1. Open [https://vercel.com](https://vercel.com) and sign in.
2. Choose **Add New…** then **Project**.
3. Import the RebalanceX GitHub repository.
4. Select the branch you want to ship. Production usually tracks `main`.
5. Set the project settings in the table above.
6. Open **Environment Variables** and enter the frontend variables in Part B before the first deploy.
7. Leave the deploy until those variables are saved. A build without them fails on purpose.

Apply the frontend variables to **Production** and **Preview**. Development on Vercel is optional. Your laptop keeps using the root `.env`.

## Part B — Variables you enter in Vercel

These names are the ones the site reads. Values in the address rows are the public Base Sepolia deployments in `backend/contracts/deployments/`. They are not secrets. Copy them exactly.

Do not add private keys, `DEPLOYER_PRIVATE_KEY`, `KEEPER_*_PRIVATE_KEY`, `ANVIL_LOCAL_WALLET_KEY`, or `DATABASE_URL` to Vercel.

| Variable | Required | Public | What to enter |
|---|---|---|---|
| `NEXT_PUBLIC_CHAIN_ID` | yes | public | `84532` |
| `NEXT_PUBLIC_CHAIN_NAME` | yes | public | `Base Sepolia` |
| `NEXT_PUBLIC_RPC_URL` | yes | public | `https://sepolia.base.org` or your own Base Sepolia HTTPS URL. A URL with an API key becomes visible in the browser. Prefer the public endpoint here. |
| `NEXT_PUBLIC_API_URL` | leave unset | public | The free site has no indexer. Do not set this to localhost. |
| `NEXT_PUBLIC_EXPLORER_URL` | yes | public | `https://sepolia.basescan.org` |
| `NEXT_PUBLIC_POOL_MANAGER_ADDRESS` | yes | public | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| `NEXT_PUBLIC_POSITION_MANAGER_ADDRESS` | yes | public | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` |
| `NEXT_PUBLIC_STATE_VIEW_ADDRESS` | yes | public | `0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4` |
| `NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS` | yes | public | `0xC117fb153dA570Abce61dd01C60F662FDfD90A00` |
| `NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS` | yes | public | `0x69d998618c7AEA1224C4bc5898519613c86EE42d` |
| `NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS` | yes | public | `0x05bc92B1d0ed23f33b93E298152Ac75E5EEC2139` |
| `NEXT_PUBLIC_COORDINATOR_ADDRESS` | yes | public | `0x1a784a5d71cC3f237900E8264D11B6534113E16A` |
| `NEXT_PUBLIC_VAULT_FACTORY_ADDRESS` | yes | public | `0x83c0d423c623F676770D0539acC69e49A2a64ab9` |
| `NEXT_PUBLIC_REWARD_ESCROW_ADDRESS` | yes | public | `0x8dCf0b82b61fa6A2D9CDDFb5efC8603367367427` |
| `NEXT_PUBLIC_REWARD_TOKEN_ADDRESS` | yes | public | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (Circle test USDC, 6 decimals) |
| `NEXT_PUBLIC_TOKEN0_ADDRESS` | yes | public | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| `NEXT_PUBLIC_TOKEN1_ADDRESS` | yes | public | `0x4200000000000000000000000000000000000006` |
| `NEXT_PUBLIC_POOL_FEE` | yes | public | `3000` |
| `NEXT_PUBLIC_POOL_TICK_SPACING` | yes | public | `60` |
| `NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS` | yes | public | `0x39590C1F8fC9e9B956795D98B686f3a78B1F6689` |
| `NEXT_PUBLIC_PORTFOLIO_FACTORY_ADDRESS` | yes | public | `0xDBd072957b04Affe64e1Cd60D0Ffe6DE1E788df1` |
| `NEXT_PUBLIC_PORTFOLIO_MANDATE_REGISTRY_ADDRESS` | yes | public | `0x402634a002405f8aCbA024fCF9bFBb33C92abDBb` |
| `NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS` | yes | public | `0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6` |
| `NEXT_PUBLIC_PORTFOLIO_REWARD_ESCROW_ADDRESS` | yes | public | `0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83` |
| `NEXT_PUBLIC_PORTFOLIO_KEEPER_REGISTRY_ADDRESS` | yes | public | `0xB0eeBD8004Fe3870E9C8846E4e989255399Cdfa2` |
| `NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS` | yes | public | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` (RXUSD, 18 decimals) |
| `NEXT_PUBLIC_KEEPER_MIN_STAKE` | no | public | `5000000000000000000` |
| `NEXT_PUBLIC_KEEPER_ALPHA_ADDRESS` | no | public | The Alpha keeper address, if you want it labelled. Not the private key. |
| `NEXT_PUBLIC_KEEPER_BETA_ADDRESS` | no | public | The Beta keeper address. |
| `NEXT_PUBLIC_KEEPER_GAMMA_ADDRESS` | no | public | The Gamma keeper address. |
| `NEXT_PUBLIC_ENABLE_LOCAL_WALLET` | must stay unset | public | Do not set this on Vercel. |

RXETH, used by portfolios with RXUSD, is `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A`. The site reads that address from the token module, not from an environment variable.

## Part C — API, indexer, and keepers

Host these yourself. They are not on Vercel. Use Node 22.9 or newer, install from the repository root with `npm install`, and give the API and indexer the same contract addresses.

### Read API

Start:

```bash
npm run start --workspace backend/api
```

Required environment, in addition to the contract addresses without the `NEXT_PUBLIC_` prefix (`RPC_URL`, `CHAIN_ID`, `POOL_MANAGER_ADDRESS`, and the rest of the non-public block in `.env.example`):

| Variable | Required | Secret | Purpose |
|---|---|---|---|
| `RPC_URL` | yes | secret if it contains a key | Base Sepolia HTTP RPC used by the server. |
| `CHAIN_ID` | yes | no | `84532` |
| `API_PORT` | no | no | Defaults to `4000`. |
| `API_CORS_ORIGIN` | yes | no | Comma-separated exact origins. Example: `https://your-app.vercel.app`. Do not use `*`. |
| `INDEXER_STATE_FILE` | yes | no | Same path the indexer writes. Default in `.env.example` is `.data/base-sepolia-v2-indexer-state.json`. |

Health: `GET /api/health`. The browser calls `/api/pools`, `/api/mandates`, `/api/keepers`, `/api/executions/:id`, and `/api/portfolios/...`. Requests time out after 8 seconds in the browser.

After Vercel assigns a URL, add that exact origin to `API_CORS_ORIGIN` and restart the API. Preview deployments have their own origins. Add each one. The API echoes only a listed origin.

Wallet actions do not go through this API. They go to Base Sepolia through the connected wallet.

### Indexer

Start:

```bash
npm run start --workspace backend/indexer
```

| Variable | Required | Purpose |
|---|---|---|
| `RPC_URL`, `CHAIN_ID`, contract addresses | yes | Same deployment as the API. |
| `INDEXER_STATE_FILE` | yes | Persistent snapshot. Keep it on a real disk. Do not point it at a temporary directory. |
| `INDEXER_START_BLOCK` | yes for a new disk | `65143460` matches the portfolio deployment. An existing snapshot resumes from its own cursor. |
| `INDEXER_POLL_MS` | no | Default `4000`. |
| `INDEXER_CHUNK_BLOCKS` | no | Use `200` when the RPC limits `eth_getLogs`. |

The process writes a health file next to the snapshot. `SIGTERM` and `SIGINT` stop it. Restart it with a process manager if it exits. Do not set `INDEXER_REBUILD=1` against the existing Base Sepolia snapshot unless you intend to rebuild it.

Logs are the process stdout. Watch the health file's `lagBlocks` and `lastError`.

### Keepers

Start only when you want monitoring:

```bash
npm run start --workspace backend/keepers
```

Leave `KEEPER_DRY_RUN` unset or set it to `1`. The agents plan and log. They do not submit. Set `KEEPER_DRY_RUN=0` only when you have decided that this host may send transactions. `npm run keepers` from the repository root also refuses to submit both keeper sets together.

| Variable | Required | Secret | Purpose |
|---|---|---|---|
| `KEEPER_ALPHA_PRIVATE_KEY` | yes to start an agent | yes | 32-byte hex. Never put this in Vercel. |
| `KEEPER_BETA_PRIVATE_KEY` | yes | yes | Dedicated wallet. |
| `KEEPER_GAMMA_PRIVATE_KEY` | yes | yes | Dedicated wallet. |
| `KEEPER_DRY_RUN` | yes | no | `1` until you explicitly want submissions. |
| `KEEPER_POLL_MS` | no | no | Default `5000`. |
| `KEEPER_START_BLOCK` | no | no | First block to scan. |
| `KEEPER_SCAN_BLOCKS` | no | no | `200` is a safe chunk. |
| `KEEPER_LOG_FILE` | no | no | Defaults to `.data/keeper-transactions.jsonl`. |
| `RPC_URL`, `CHAIN_ID`, registry and coordinator addresses | yes | RPC may be secret | Same Base Sepolia deployment. |

`SIGTERM` stops the agents. Restart them with a process manager. Watch stdout for dry-run lines. A transaction hash means they are not in monitoring mode.

## Part D — Deploy

1. Run `npm run deploy:check` on your computer. It exits `1` when a frontend variable is missing, still `localhost`, or does not match the manifests. It exits `2` when the frontend variables are public and safe but the API, indexer, or keepers are not up. It exits `0` only when the API health check also succeeds.
2. Fix any `MISSING` or `UNSAFE` line. `EXTERNAL` lines are the services in Part C.
3. In Vercel, confirm every required variable from Part B is present for Production and Preview.
4. Start the deployment from the Vercel project page.
5. Wait until the deployment is Ready and open the URL.
6. Connect MetaMask.
7. Switch to Base Sepolia. The site should show chain id 84532.
8. Open **Get test tokens** and confirm the RXUSD and RXETH balances match the chain, not a zero wallet row.
9. Use **Add RXUSD to wallet** and **Add RXETH to wallet** if MetaMask does not list those contract addresses.
10. Open the LP dashboard, **New mandate**, and **New portfolio**.
11. Confirm lists load from your API host. If the browser console shows a CORS error, add the Vercel origin to `API_CORS_ORIGIN` and restart the API.
12. Search the deployed site for `localhost`. Wallet reads and API calls must not use it.

## Part E — Troubleshooting

| What you see | What to do |
|---|---|
| Build fails with `Missing NEXT_PUBLIC_...` | Add that variable in Vercel for the environment you are building. Redeploy. |
| Build fails because a URL is localhost | Replace it with the public API or RPC origin. |
| `npm install` cannot find `next` | Set the Install Command to `cd .. && npm install`. |
| Workspace error during install | Root Directory must stay `frontend`. Do not set the root of the monorepo as a Next.js app. |
| Browser says the API failed, or the console shows CORS | The API is down, or `API_CORS_ORIGIN` does not include `https://` plus the exact host in the address bar. |
| Pages load and lists stay empty | The indexer has not caught up, or `INDEXER_STATE_FILE` is not the file the API reads. Check `GET /api/health`. |
| Wallet will not connect | Use the production URL over HTTPS. The local-wallet route does not exist in production. |
| Wrong network | Switch the wallet to Base Sepolia, chain id 84532. |
| RPC errors | `NEXT_PUBLIC_RPC_URL` must be a Base Sepolia HTTPS endpoint. |
| Contract calls fail immediately | Compare the Vercel addresses with `backend/contracts/deployments/base-sepolia.json` and `base-sepolia-v2.json`. |
| Token import shows the wrong symbol or a zero balance | Import `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` (RXUSD) and `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` (RXETH). RXUSDC is not this deployment. |
| Keepers send transactions on boot | Set `KEEPER_DRY_RUN=1` and restart them. |
| Indexer lag stays high | Confirm `INDEXER_CHUNK_BLOCKS=200` and that the RPC allows `eth_getLogs`. |
