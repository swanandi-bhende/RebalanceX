# Deployment

The current deployment is the live Next.js site on Vercel Hobby reading Base Sepolia (chain id
`84532`) through the public RPC. The contracts are already deployed; nothing here deploys them as
part of the documentation.

## 1. What runs where

| Component | Where | Status |
| --- | --- | --- |
| Website | Vercel Hobby | live at the URL below |
| Contracts | Base Sepolia | deployed; never redeploy to view the site |
| Chain reads and wallet writes | PublicNode with `https://sepolia.base.org` fallback, and the visitor's wallet | live |
| History, LP and portfolio pages | Vercel Hobby and the public RPC | live; rounds are read from both coordinators |
| Indexer | not hosted on Vercel; local runner active | folds events into its snapshot and writes the published discovery file; needs a persistent disk |
| Read API | optional, not hosted | run locally; it reads the indexer snapshot |
| Keeper agents | not hosted | run locally in dry-run (monitoring only) |
| Uniswap v4 | official Base Sepolia deployment | live |

Live site: [https://rebalance-x-uniswap.vercel.app](https://rebalance-x-uniswap.vercel.app)

The browser reads RXUSD and RXETH balances, vaults and rounds directly from the chain. Reads try
`https://base-sepolia-rpc.publicnode.com` first and fall back to `https://sepolia.base.org`; wallet
network setup advertises both endpoints. Wallet actions are signed by the visitor and sent to Base Sepolia. The history page enumerates
`roundCount()` and `getRound()` on the single-position coordinator and on the portfolio coordinator,
so it lists real rounds on the live site without a backend. The contracts do not store the
transaction hash, so that column stays empty; only the optional indexer records it. On 2026-12-04,
direct browser checks of the live home, LP, keeper, portfolio, vault, and round pages
completed without client exceptions or failed network responses. The recorded portfolio is Closed;
round 12 is Executed and proposal 24 is selected. V2 vault addresses open their portfolio view.
The Vercel deployment commit and build logs were not accessible, so this route check does not identify
the exact deployed commit. Do not assume the latest local keeper and wallet safeguards are live there.
The public read API and indexer are still not hosted. RXUSD and RXETH are test tokens with no monetary
value.

### 1.1 Published discovery file

Neither portfolio registry lists portfolios globally: `portfoliosOf`, `portfolioCountOf` and
`portfolioAt` are owner-scoped, so a public page cannot enumerate them, and a full `eth_getLogs`
sweep is thousands of requests on a public RPC. The indexer therefore publishes what it already
folds:

| Item | Value |
| --- | --- |
| File | `frontend/public/discovery/portfolios.json` |
| Written by | The indexer, after each synchronized chunk and each reconciliation, by writing a temporary file and renaming it, so a reader never sees a half-written list |
| Contents | `version`, `chainId`, `generatedAt`, `lastIndexedBlock` and one row per portfolio: id, owner, vault, indexed status, creation block |
| Served by | Vercel as a static asset; the browser fetches it only when `NEXT_PUBLIC_API_URL` is unset |
| Ordering | Newest first by creation block, then the portfolio id, so every caller pages the same way |
| Limit | 2,000 rows per file; a page is at most 50 rows |

`INDEXER_DISCOVERY_EXPORT=0` turns the export off, and `INDEXER_DISCOVERY_FILE` changes the path.
The export is a separate file: it never writes, trims or replaces `base-sepolia-v2-indexer-state.json`.

It is a discovery hint, not an authority. `/keepers/portfolios` reads the status, active round and
escrow of every card from Base Sepolia, and a file older than a day, or more than 1,000 blocks
behind the chain, is labelled stale with instructions to open a portfolio by its address. A file is
only as fresh as the last indexer run, so a portfolio created after the last export is missing from
the list rather than missing from the chain.

On 2026-12-04, local API health showed that the indexer snapshot was old because no indexer process was
running. The existing snapshot at block `67168537` resumed from block `67168538`; it was not reset or
rebuilt. Reconciliation first exposed a shared ABI bug: `allocation()` returns one struct tuple, while
the read ABI described three separate return values. The shared ABI was corrected and a regression
test added. The indexer resumed from the same snapshot, reconciled successfully, and API health then
reported zero block lag, `stale: false`, and no indexer error. The API freshness check considers both
snapshot age and chain lag. Keep `npm run indexer` running with its persistent snapshot path; Vercel
does not host this process.

## 2. Vercel environment variables

Enter these for **Production** and **Preview**. They are public values and match the manifests in
`backend/contracts/deployments/`. Do not paste the root `.env`, and do not add private keys.

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_CHAIN_ID` | `84532` |
| `NEXT_PUBLIC_CHAIN_NAME` | `Base Sepolia` |
| `NEXT_PUBLIC_RPC_URL` | `https://sepolia.base.org` |
| `NEXT_PUBLIC_EXPLORER_URL` | `https://sepolia.basescan.org` |
| `NEXT_PUBLIC_POOL_MANAGER_ADDRESS` | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| `NEXT_PUBLIC_POSITION_MANAGER_ADDRESS` | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` |
| `NEXT_PUBLIC_STATE_VIEW_ADDRESS` | `0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4` |
| `NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS` | `0xC117fb153dA570Abce61dd01C60F662FDfD90A00` |
| `NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS` | `0x69d998618c7AEA1224C4bc5898519613c86EE42d` |
| `NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS` | `0x05bc92B1d0ed23f33b93E298152Ac75E5EEC2139` |
| `NEXT_PUBLIC_COORDINATOR_ADDRESS` | `0x1a784a5d71cC3f237900E8264D11B6534113E16A` |
| `NEXT_PUBLIC_VAULT_FACTORY_ADDRESS` | `0x83c0d423c623F676770D0539acC69e49A2a64ab9` |
| `NEXT_PUBLIC_REWARD_ESCROW_ADDRESS` | `0x8dCf0b82b61fa6A2D9CDDFb5efC8603367367427` |
| `NEXT_PUBLIC_REWARD_TOKEN_ADDRESS` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (USDC, 6 decimals) |
| `NEXT_PUBLIC_TOKEN0_ADDRESS` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| `NEXT_PUBLIC_TOKEN1_ADDRESS` | `0x4200000000000000000000000000000000000006` |
| `NEXT_PUBLIC_POOL_FEE` | `3000` |
| `NEXT_PUBLIC_POOL_TICK_SPACING` | `60` |
| `NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS` | `0x39590C1F8fC9e9B956795D98B686f3a78B1F6689` |
| `NEXT_PUBLIC_PORTFOLIO_FACTORY_ADDRESS` | `0xDBd072957b04Affe64e1Cd60D0Ffe6DE1E788df1` |
| `NEXT_PUBLIC_PORTFOLIO_MANDATE_REGISTRY_ADDRESS` | `0x402634a002405f8aCbA024fCF9bFBb33C92abDBb` |
| `NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS` | `0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6` |
| `NEXT_PUBLIC_PORTFOLIO_REWARD_ESCROW_ADDRESS` | `0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83` |
| `NEXT_PUBLIC_PORTFOLIO_KEEPER_REGISTRY_ADDRESS` | `0xB0eeBD8004Fe3870E9C8846E4e989255399Cdfa2` |
| `NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS` | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` (RXUSD, 18 decimals) |
| `NEXT_PUBLIC_KEEPER_MIN_STAKE` | `5000000000000000000` (optional; the default shown on the form) |

`NEXT_PUBLIC_API_URL` must stay unset on Vercel unless you host the optional API. The history page
and every other page read chain state, so the live site has nothing to call. A value with a loopback
address breaks the production build on purpose.

Leave these unset as well: `NEXT_PUBLIC_ENABLE_LOCAL_WALLET`,
`NEXT_PUBLIC_KEEPER_ALPHA_ADDRESS`, `NEXT_PUBLIC_KEEPER_BETA_ADDRESS`,
`NEXT_PUBLIC_KEEPER_GAMMA_ADDRESS`. Do not add `RPC_URL`, `DEPLOYER_PRIVATE_KEY`,
`KEEPER_*_PRIVATE_KEY`, `ANVIL_LOCAL_WALLET_KEY` or `DATABASE_URL` to Vercel.

RXETH is `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A`. The site reads it from the token module;
there is no environment variable for it.

### Vercel project settings

| Setting | Value |
| --- | --- |
| Root Directory | `frontend` |
| Framework Preset | Next.js |
| Node.js Version | 22.x |
| Install Command | default `npm install` |
| Build Command | default `next build` |
| Output Directory | leave empty |

If the install cannot find `next`, set the Install Command to `cd .. && npm install` and keep the
Root Directory as `frontend`. Import the repository, add the variables above, then deploy. A missing
public variable fails the production build on purpose.

## 3. Contract addresses

Read all values from the manifests: `backend/contracts/deployments/base-sepolia.json` (one position
per vault) and `base-sepolia-v2.json` (one vault with up to four positions). The shared Uniswap v4
deployment is the official Base Sepolia one.

| Shared contract | Address |
| --- | --- |
| PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| PositionManager | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` |
| StateView | `0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

Single-position deployment, deployed 2026-11-22 at block `62,096,984`:

| Contract | Address |
| --- | --- |
| PositionVaultFactory | `0x83c0d423c623F676770D0539acC69e49A2a64ab9` |
| RebalanceXHook | `0xC117fb153dA570Abce61dd01C60F662FDfD90A00` |
| MandateRegistry | `0x69d998618c7AEA1224C4bc5898519613c86EE42d` |
| RewardEscrow | `0x8dCf0b82b61fa6A2D9CDDFb5efC8603367367427` |
| KeeperRegistry | `0x05bc92B1d0ed23f33b93E298152Ac75E5EEC2139` |
| RebalanceCoordinator | `0x1a784a5d71cC3f237900E8264D11B6534113E16A` |
| LiquidityMathLib (linked) | `0x69Cf560Fa0051880Cd519d72EE23d5e83aF295BD` |
| ScoringLib (linked) | `0x228e802E3699262AFFef4a0C5Dd9436c2d0C449b` |
| USDC (token0) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| WETH (token1, reward and bond) | `0x4200000000000000000000000000000000000006` |
| Pool id (USDC/WETH 0.30 %, hook) | `0x8ca5caf1f9a8ae8973db2c230e055afe8f34d778d04de717d38795303b9c8057` |

This deployment is not seeded: it has no vault, mandate, escrow funding or keeper registration,
because the deployer holds no USDC or WETH. Creating the first one is a user-funded onboarding step
through the site or the same contract calls.

Portfolio deployment, deployed 2026-11-30:

| Contract | Address |
| --- | --- |
| PortfolioAuthorizationRegistry | `0x39590C1F8fC9e9B956795D98B686f3a78B1F6689` |
| PositionVaultFactory (child vaults) | `0x2098088CAbD2A85eA8d3d3390366Ef44050b9a34` |
| PortfolioFactory | `0xDBd072957b04Affe64e1Cd60D0Ffe6DE1E788df1` |
| RebalanceXHook (mined) | `0x60dCB92eD6080Ab469b3BCc439550345026D8a00` |
| PortfolioMandateRegistry | `0x402634a002405f8aCbA024fCF9bFBb33C92abDBb` |
| PortfolioRewardEscrow | `0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83` |
| KeeperRegistry | `0xB0eeBD8004Fe3870E9C8846E4e989255399Cdfa2` |
| PortfolioCoordinator | `0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6` |
| RXUSD (token0, 18 decimals) | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` |
| RXETH (token1, 18 decimals) | `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` |
| Pool id (RXUSD/RXETH 0.05 %, spacing 10) | `0x838a256854cb095ae7c400a5739592e49432a0db7d17db43e575f624d4c8a0b4` |
| Pool id (RXUSD/RXETH 0.30 %, spacing 60) | `0xb0af7d109558a7dddcbd10b53c27786a32759056b05c27e448d063377fc77581` |

The portfolio hook's low 14 bits are `0xa00`, and only `beforeAddLiquidity` and
`beforeRemoveLiquidity` return true. The portfolio deployment is seeded with RXUSD/RXETH and the two
demo keepers below.

## 4. Verification status

Checked on 2026-12-04 against Blockscout on Base Sepolia:

| Contract group | Status |
| --- | --- |
| Portfolio deployment (all ten addresses above, including RXUSD and RXETH) | source verified (`is_verified: true`) |
| Single-position deployment (six RebalanceX addresses above) | deployed, code present, source **not verified** (`is_verified: false`) |

The single-position contracts were resubmitted on 2026-12-04 and are still unverified. The build is
not the cause: every creation input matches the local `[profile.noir]` artifacts byte for byte. The
recovered settings are solc `0.8.26+commit.8a97fa7a`, Cancun, optimizer `44444444`,
`bytecodeHash: none` and via-IR **off**.

| Contract | Creation input | Match |
| --- | --- | --- |
| `PositionVaultFactory` | 23,526 B = 23,430 B init code + PoolManager, PositionManager and Permit2 | exact |
| `MandateRegistry` | 13,159 B = 13,127 B init code + the factory `0x83c0…4ab9` | exact |
| `RewardEscrow` | 5,074 B = 5,010 B init code + the WETH token and the mandate registry | exact |
| `KeeperRegistry` | 9,038 B = 8,878 B init code + WETH, a `0.01` WETH minimum, a 600-second cooldown, a 500 bps penalty and the penalty recipient | exact |
| `RebalanceCoordinator` | 24,417 B = 24,289 B init code + four addresses, with `LiquidityMathLib` and `ScoringLib` linked | exact |
| `RebalanceXHook` | 4,096 B = a 32-byte salt `0x…13c5` and a 3,968-byte init code | exact |

The hook was not truncated. Its creation transaction sends `salt || init code` to the
deterministic-deployment proxy `0x4e59b44847b379578588920cA78FbF26c0B4956C`, so the 4,096-byte
input is proxy calldata: 32 salt bytes and the full 3,968-byte init code, with a PoolManager, a
PositionManager and the `PositionVaultFactory` as arguments. A verifier that expects a plain creation
transaction must be given the inner init code, not the proxy calldata.

The two accepted submissions are not traceable: this instance returns HTTP 404 for their status
paths, so whether they are pending or rejected cannot be read back. It does return the full
`creation_bytecode` for the factory, so a retry does not have to rely on `cast tx`.

Resubmit with the settings above. The `default` profile turns via-IR on, changes the bytecode and
cannot match. Whether this Blockscout instance accepts a submission without an account or an API key
is not established here; that is the remaining unknown, not the build.

Blockscout rate-limits bursts. Verify one contract at a time, with a pause between attempts, and use
the compiler settings the deployment was built with. The portfolio contracts use solc 0.8.26, Cancun,
optimizer 500, no via-IR and `bytecodeHash: none`; `PortfolioCoordinator` is also linked to
`PortfolioScoringLib` (`0x75727d9e…1f93d`). Do not pass `--watch`: it polls the status endpoint and
turns a submission into HTTP 429. Check the result once by hand.

## 5. Recorded public run

A complete portfolio run on Base Sepolia, 2026-12-01. Nothing was faked with local bytecode, and the
same contracts above were reused; only a new portfolio and new keeper wallets were created.

| Role | Address or id |
| --- | --- |
| LP (deployer) | `0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46` |
| Keeper Alpha | `0x2832C4cc4d7D09D92cad52fb986eF777A9aCE72C` |
| Keeper Beta | `0x54E8B0812DaD1E8ee967D9Dfb6F0d9bB59a4b8c3` |
| Portfolio | `0xde7be17bf31df71faf848f7c30024302509ff63bdec0ee6248eda5caa5d5b016` |
| Vault (LP-owned) | `0xf9934df049c3d6DBBdE21b613d9D02D20BEECD66` |
| Round / winner | round 12; proposal 24 (Alpha) beat 23 (Beta) and 22 (rejected) |

| Step | Transaction |
| --- | --- |
| Create portfolio | `0xa771d17fab36d2332b104e921548b89fa85093774f08fab0dee8cf99f44ffad6` |
| Deposits and `addPositions` | `0x924cd121…1038`, `0x8af46791…5294`, `0xb0614604…345f` |
| Create mandate and fund escrow | `0xbc069c08…c556`, `0x77b3ae29…cf2` |
| Open round and register keepers | `0x89c5390e…b0f4`, `0x68840b2e…a259d`, `0xf36ac9cf…87c6` |
| `propose()`: cancel stale round 11, update mandate, open round 12 | `0x7bf8ff14…ef3a`, `0xb20c57e1…cf59`, `0xfbef2d55…8aaf` |
| Invalid plan (rejected) | `0xbe49a186204da3b49b4cb0edfb31b7ad7ffc098c119e0015ed5610e2c1caad65` |
| Keeper Beta / Alpha plans | `0x8e184e4c…19e3`, `0x3069ccaf…192f` |
| Finalize round 12 | `0xc6d2521c7c6e80aaf91b8de0fa6c4c9c7cc3d511768115e6ff16f61927f1ec2d` |
| Execute round 12 | `0x29aa99766f28a70bf5bcf1c549e6e8b3a9406db1bf58ee36c81cf8b605a7f25a` |
| Pause and exit | `0xd04b44b5…b2da2`, `0x6b74df16…609e` |

Values re-read from the contracts after the run:

| Check | Observed |
| --- | --- |
| `getRound(12)` | `Executed`; selected proposal 24; 3 proposals in the round |
| Round 12 proposals | 22 stored as rejected, 23 left submitted, 24 selected |
| Vault status | `Closed` |
| Keeper Alpha | 1 execution, `1e17` RXUSD earned, 0 expired commitments |
| Keeper Beta | 0 executions, 0 earned |
| `escrowOf(portfolio)` | `0.9e18` (1e18 funded, 0.1e18 paid, once) |
| Positions after execution | 2 positions on the 500/10 and 3000/60 pools, ticks `[-600, 600]`, liquidity `1e18` |

The run also covers the failure paths: an invalid plan is stored as rejected, a stale round cannot
execute, a failed batch moves nothing and pays nothing, and pause then exit leave the LP in control.

## 6. Redeploying the contracts

Do not redeploy to view the site. If you need a new deployment, use the scripts and keep the
environment overlay in mind: the running services read the manifests, so a new deployment also needs
new addresses in Vercel.

```bash
cd backend/contracts
BASE_SEPOLIA_RPC_URL=... DEPLOYER_PRIVATE_KEY=... \
  forge script script/DeployBaseSepolia.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast

BASE_SEPOLIA_RPC_URL=... DEPLOYER_PRIVATE_KEY=... \
  forge script script/DeployPortfolioV2.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
```

The deploy scripts check the chain id, the official Uniswap v4 code and the constructor links before
they broadcast. They refuse to run against the wrong network. The single-position script uses canonical
USDC and WETH; `DeployLocal.s.sol` is for a local chain only and must not be used on Base Sepolia.

Order: deploy the hook at a mined address (`0xA00` bits), deploy the registries and escrow, deploy the
coordinator (it takes the escrow and registries), initialize the pool with the hook in its key, then
write the manifest and update the environment. A hook cannot be attached to a pool that already exists.

The phased portfolio run (`E2EPortfolioV2.s.sol`) is split because Forge replays a broadcast's
pre-simulation, so one run cannot submit proposals and then wait out the real proposal window. Wait at
least 320 seconds after `propose()` before `select()`.

```bash
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "run()" --rpc-url ... --broadcast
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "propose()" --rpc-url ... --broadcast
sleep 330
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "select()" --rpc-url ... --broadcast
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "execute()" --rpc-url ... --broadcast
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "exit()" --rpc-url ... --broadcast
```

The phases share `backend/contracts/deployments/base-sepolia-v2-e2e.json`. A fresh run needs fresh
keeper wallets: the registry rejects an address that is already registered.

## 7. Free hosting for the API, indexer and keepers (optional)

The live site does not need them: the history page reads `roundCount()` and `getRound()` from both
coordinators. Host the services only for the execution transaction hashes and the portfolio discovery
list, which the contracts do not store. Every option below has a free plan; none is paid, and none
runs a process forever without a limit.

| Option | Free plan | Limit that matters here |
| --- | --- | --- |
| No backend (current) | free | no transaction hash column; rounds still appear |
| Vercel Hobby route handlers | free | one request must answer from the chain; no polling loop and no disk |
| Cloudflare Workers free | `100,000` requests a day | `10 ms` CPU per request; needs a cron trigger plus D1 or R2 |
| Render free web service | `750` instance hours a month | sleeps after 15 idle minutes (`~1` minute to wake); no free disk |
| Koyeb free plan | one small service | scales to zero; no free volume |
| Oracle Cloud Always Free | one ARM VM | none for this load, but the signup needs a card for identity checks |

Fly.io is not in the table: no free tier keeps a machine and a volume running.

### 7.1 Run the existing supervisor

A host with a real process and a real disk runs the repository unchanged. The Dockerfile starts
`node scripts/host.mjs`, which keeps one snapshot and never starts a keeper.

1. Install Node 22.9 or newer.
2. Run `npm ci`, then `npm run indexer` in one terminal and `npm run api` in another.
3. Set `HOSTED=1` on a hosted service so the supervisor requires `/data` and an https RPC.
4. Leave `KEEPER_SUBMIT` unset until you explicitly choose to submit a transaction. Sending
   needs `KEEPER_SUBMIT=1` and `KEEPER_DRY_RUN=0` together, so one flag cannot spend funds.

Use the same contract addresses without the `NEXT_PUBLIC_` prefix. The API serves port `4000`. Keep
`INDEXER_CHUNK_BLOCKS` at `200` on `https://sepolia.base.org`, which rejects a wider `eth_getLogs`
range. The indexer needs a persistent disk for `base-sepolia-v2-indexer-state.json`; on a host without
one, store the snapshot in a free Postgres (Neon free plan) or rebuild it from the chain.

### 7.2 Connect the site to a hosted API

1. Check `GET /api/health` on the public URL and confirm it answers over https.
2. Set `NEXT_PUBLIC_API_URL` to that origin in Vercel for Production and Preview.
3. Set `API_CORS_ORIGIN` to `https://rebalance-x-uniswap.vercel.app` on the API host.
4. Reload the site and confirm the history page still lists rounds.

The API has no write route and no admin key. It cannot sign or send a transaction.

## 8. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Vercel build fails with a missing `NEXT_PUBLIC_*` value | Add that variable for the environment you are building. |
| Build fails because a URL is localhost | Use the public RPC or leave `NEXT_PUBLIC_API_URL` unset. |
| `npm install` cannot find `next` | Set the Install Command to `cd .. && npm install`. |
| History says it is temporarily unavailable | The public RPC failed or rate-limited the request. Press Retry; the page reads the chain again. |
| History says no activity yet | Neither coordinator reports a round. This is a real empty state, not an error. |
| History shows a transaction hash as a dash | The contracts do not store it. Only the optional indexer records hashes. |
| Lists or history stay empty on the live site | Expected: no hosted indexer. Use a portfolio URL or run the services locally. |
| Wallet will not connect | Use the HTTPS site and Base Sepolia; the local signer does not exist in production. |
| Contract call reverts immediately | Compare the Vercel addresses with the manifests. |
| Token import shows a zero balance | Confirm Base Sepolia, the address and the decimals in [setup](setup.md) §5. |
| CORS error against a self-hosted API | Add the exact site origin to `API_CORS_ORIGIN` and restart the API. |
| Blockscout returns 429 during verification | Wait 60–90 seconds and verify one contract at a time. |
| A keeper sends a transaction on boot | Set `KEEPER_DRY_RUN=1` and restart it. |

## 9. Limitations

- Unaudited testnet deployment. The tokens and rewards have no monetary value.
- The live site has no indexer or API host; the chain is the only source of truth there.
- The single-position contracts are source-unverified on Blockscout, although their deployed
  bytecode is reproducible from the repository and their behavior is tested. Two submissions were
  accepted on 2026-12-04 and did not publish, so a reader cannot read that source in a block
  explorer yet; §4 has the evidence and the next step.
- The portfolio contracts are verified, but the suite is not a fork test; the recorded run above is
  the public-network evidence.
- A portfolio holds at most four positions in one token pair; there is no cross-pair or cross-chain
  path.
