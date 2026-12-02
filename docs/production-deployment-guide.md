# Production deployment

Do not follow the Fly.io commands in this file. Fly.io is not free. The free deployment is `docs/free-deployment-guide.md`: Vercel Hobby plus `https://sepolia.base.org`, with no indexer and no keepers.

The notes below describe a paid machine that was not created. Leave it uncreated.

## 1. Architecture

| Component | Where it is meant to run | What it does |
|---|---|---|
| Website | Vercel, project root `frontend` | Wallet connection, Base Sepolia reads, token import, and the pages. |
| Read API and indexer | One Fly.io app, `fly.toml` | The indexer writes one JSON snapshot on a volume. The API serves that snapshot and live chain reads. |
| Keepers | Not running | The public site does not need them. Pages say that no hosted keeper is submitting. |
| Contracts | Base Sepolia, chain id 84532 | Already deployed. Do not redeploy. |
| RPC | `https://sepolia.base.org` | Public Base Sepolia endpoint for the browser and, until you choose another, for the API and indexer. |

The API is read-only. It accepts `GET` and `OPTIONS`. Wallet writes are signed in the visitor's wallet and sent to Base Sepolia. The API never holds a key.

## 2. Why this host

Render's free web service sleeps and its disk is ephemeral, so the indexer snapshot would disappear. Railway and Fly.io both bill for an always-on machine and a volume. Fly.io matches the process we have: one container, one HTTPS port, one mounted disk, and a health check on `/api/health`. The image is `Dockerfile`. The process is `node scripts/host.mjs`.

That machine is a paid resource. Fly.io bills the shared 1 CPU / 512 MB machine for the time it runs and bills the 1 GB volume by the gigabyte-month. The dashboard shows the current price before you confirm the volume. This repository does not create either resource.

## 3. Current status

| Component | Provider | Public URL | Status |
|---|---|---|---|
| Frontend | Vercel | none | Prepared locally. Not deployed. |
| Backend API | Fly.io | none | Prepared locally. Not deployed. |
| Indexer | Same Fly.io machine | no public URL of its own | Prepared locally. Not deployed. It does not need an HTTP URL. The API reads its snapshot file. |
| Keepers | none | none | Intentionally not deployed. |

Checked on this computer before stopping:

- `fly`, `railway`, `render`, `vercel`, and `gh` are not installed.
- No Fly, Railway, Render, or Vercel login directory exists.
- No `FLY_API_TOKEN`, `RAILWAY_TOKEN`, or `RENDER_API_KEY` is set.
- Docker is installed and the Docker daemon is not running.

No account was created. No card was charged. No service was claimed to be live.

## 4. What you do before the API can go live

These files are in the working tree and are not on GitHub until you commit and push them. Vercel and Fly.io both build from GitHub, so a push has to happen before either deploy. This session was told not to commit or push.

1. Create a Fly.io account yourself at [https://fly.io/app/sign-up](https://fly.io/app/sign-up). Use your own email. Do not send the password to anyone.
2. Install the CLI: `brew install flyctl`.
3. Sign in: `fly auth login`.
4. Approve the monthly charge described above. Say so explicitly. The machine must not be created before that.
5. From the repository root, after the files are on GitHub:

```bash
fly apps create rebalancex-api
fly volumes create rebalancex_data --region iad --size 1 --app rebalancex-api
fly deploy
```

If `rebalancex-api` is already taken, change `app` in `fly.toml` and use that name in both commands. The public URL becomes `https://<app-name>.fly.dev`.

6. Check it from another network, not from a shell on the server:

```bash
curl -fsS https://<app-name>.fly.dev/api/health
curl -fsS -D - -o /dev/null -H "Origin: https://rebalancex.vercel.app" https://<app-name>.fly.dev/api/health
```

The health body includes `snapshot`. The CORS response includes `access-control-allow-origin: https://rebalancex.vercel.app` only when that origin is allowed. A second request with `Origin: https://evil.example` must not echo that origin.

7. Put `https://<app-name>.fly.dev` in Vercel as `NEXT_PUBLIC_API_URL` for Production and Preview. No trailing slash.

`scripts/host.mjs` refuses `INDEXER_REBUILD=1`, refuses `KEEPER_DRY_RUN=0`, and refuses to start when `/data` is not a real mount. The first boot starts indexing at block `65143460`. Later boots resume the file on the volume. Do not delete that volume.

## 5. Logs, restarts, and updates

```bash
fly logs --app rebalancex-api
fly status --app rebalancex-api
fly machine restart --app rebalancex-api
```

A new version is `git push` followed by `fly deploy`. The volume stays. Keeper keys are not part of this app. Do not set them with `fly secrets`.

`RPC_URL` in `fly.toml` is the public Base Sepolia endpoint. If that endpoint rate-limits the indexer, set a private endpoint as a secret and do not print it:

```bash
fly secrets set RPC_URL=https://your-provider.example/v2/YOUR_KEY --app rebalancex-api
```

The value stays in the Fly.io dashboard. It is not a Vercel variable.

## 6. Keepers

Do not deploy them for the public site. The keeper page tells visitors that no hosted keeper is submitting, and that a transaction happens only after their wallet signs it. Starting a keeper would require `KEEPER_ALPHA_PRIVATE_KEY`, `KEEPER_BETA_PRIVATE_KEY`, and `KEEPER_GAMMA_PRIVATE_KEY` on a separate machine, plus testnet funds in those wallets. Those keys must not go to Vercel or into the API image. Ask before any of those wallets send a transaction. `KEEPER_DRY_RUN` must stay `1` until you explicitly choose otherwise.

## 7. Vercel

Import [https://github.com/swanandi-bhende/RebalanceX](https://github.com/swanandi-bhende/RebalanceX), branch `main`.

| Setting | Value |
|---|---|
| Root Directory | `frontend` |
| Framework Preset | Next.js |
| Node.js Version | 22.x |
| Install Command | default `npm install` |
| Build Command | default `next build` |
| Output Directory | leave empty |

If the install cannot find `next`, set the Install Command to `cd .. && npm install`.

Copy the public variables from `docs/vercel-environment-variables.md`. Add `NEXT_PUBLIC_API_URL` only after step 7 above. Then deploy. The site is HTTPS. Visitors do not install Node or the repository. They connect a wallet that can use Base Sepolia. The browser uses `https://sepolia.base.org` for reads. MetaMask does not need a custom RPC.

Direct routes such as `/mandates/new`, `/portfolios/new`, and `/keepers` are part of the Next.js app, so a refresh is served by Vercel rather than a static file host.

## 8. Secrets that stay off Vercel

| Name | Where it belongs | Where the value comes from |
|---|---|---|
| `RPC_URL` | Fly.io only if you replace the public endpoint | Your RPC provider. The committed default is the public Base endpoint. |
| `KEEPER_ALPHA_PRIVATE_KEY` | A future keeper host, not now | The keeper wallet. Not the LP wallet. |
| `KEEPER_BETA_PRIVATE_KEY` | A future keeper host, not now | A second keeper wallet. |
| `KEEPER_GAMMA_PRIVATE_KEY` | A future keeper host, not now | A third keeper wallet. |
| `DEPLOYER_PRIVATE_KEY` | Nowhere in this deployment | Already used for the existing contracts. |
| `ANVIL_LOCAL_WALLET_KEY` | Local development only | Anvil. |

`DATABASE_URL` is unused by the API. The indexer state is the JSON file on the volume.

## 9. How to test after both deploys

1. Open the Vercel URL on a phone that has never cloned the repository.
2. Connect a wallet and switch to Base Sepolia. The page should show chain id 84532.
3. Open Get test tokens. Balances come from `balanceOf` on RXUSD `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` and RXETH `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A`.
4. Use the wallet import buttons. Import is not a balance.
5. Open the LP dashboard, a mandate page, and a portfolio page. Lists come from the Fly.io API. If the browser reports CORS, the request origin is not `https://*.vercel.app` and is not listed in `API_CORS_ORIGIN`.
6. Open the keeper page. It must say that no hosted keeper is submitting.
7. Search the site for `localhost`. Public calls must not use it.

## 10. Troubleshooting

| What you see | Cause |
|---|---|
| Vercel build says `NEXT_PUBLIC_API_URL` is missing | The API is not deployed yet, or the variable was not saved for that environment. |
| `fly deploy` has nowhere to log in | `fly auth login` has not been completed on this account. |
| Health check fails and `/data` is mentioned in the log | The volume was not created, or its name is not `rebalancex_data`. |
| Lists stay empty and health shows no snapshot | The indexer is still walking from block 65143460. Watch `fly logs`. Do not set `INDEXER_REBUILD`. |
| Lists stay empty after a restart | The machine was deployed without the volume, so the new disk is empty. Attach `rebalancex_data`. |
| CORS error on the Vercel URL | The site is not on `vercel.app`, or `API_CORS_ALLOW_VERCEL_APP` is not `1`. Add the exact origin to `API_CORS_ORIGIN` and redeploy the API. |
| Wallet will not connect | The page must be HTTPS. The local-wallet route stays off because `NEXT_PUBLIC_ENABLE_LOCAL_WALLET` is unset. |
| RPC errors in the browser | `NEXT_PUBLIC_RPC_URL` must be `https://sepolia.base.org` or another Base Sepolia HTTPS URL. |
| A keeper transaction appears without a wallet prompt | That would mean a hosted keeper submitted. This deployment does not start keepers. Stop the extra process and keep `KEEPER_DRY_RUN=1`. |

## 11. Security

- The API has no write route and no admin key.
- CORS echoes one allowed origin. A wildcard header is rejected at startup.
- `API_CORS_ALLOW_VERCEL_APP=1` allows browser calls from `https://*.vercel.app` because the data is already public chain data. It does not allow other sites, and it does not authorize transactions.
- The image does not contain `.env`.
- `scripts/host.mjs` does not read keeper keys and exits if submission is requested.
- Contract addresses in the frontend are the addresses in `backend/contracts/deployments/base-sepolia.json` and `base-sepolia-v2.json`.
- Error responses can include an error message. Do not put a secret in `RPC_URL` unless you accept that a provider error might quote the request URL. Prefer the public endpoint in the browser variable.

## 12. Remaining manual steps

1. Commit and push the hosting files when you want GitHub to contain them.
2. Create and log in to Fly.io.
3. Approve the paid machine and volume.
4. Run the three Fly commands in section 4.
5. Verify `/api/health` from outside the server.
6. Import the GitHub repository into Vercel with the settings in section 7.
7. Paste the variables in `docs/vercel-environment-variables.md`, plus the real `NEXT_PUBLIC_API_URL`.
8. Deploy the frontend yourself.
