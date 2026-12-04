# Setup

How to install RebalanceX, configure it, get test tokens, and start the four local processes.
The application uses Base Sepolia (chain id `84532`) and the existing contracts on that network.

## 1. Requirements

| Tool | Version | Notes |
| --- | --- | --- |
| Node.js | 22.9 or newer | The services use `--env-file-if-exists`. |
| npm | 10 or newer | Installs from the repository root, with workspaces. |
| Foundry | 1.5.1 | `forge`, `anvil` and `cast`, only if you run the contract tests. |
| Browser wallet | any injected wallet | MetaMask, Coinbase Wallet or Rabby. |

You also need a small amount of Base Sepolia ETH for gas. Test tokens have no monetary value.

## 2. Install and build

From the repository root:

```bash
npm install
npm run contracts:setup     # fetches pinned Uniswap v4 and forge-std sources
cp .env.example .env        # one env file; never commit it
npm run contracts:build
```

`npm run contracts:setup` downloads about 90 MB into `backend/contracts/lib`, which is not
committed. It is safe to run again; it returns at once when the tree is complete.

## 3. Configuration

There is exactly one `.env`, at the repository root. Do not create `frontend/.env` or any other
env file. The frontend loads it in `frontend/next.config.mjs`, the API, indexer and keepers use
`node --env-file-if-exists`, and Foundry commands go through `run.mjs`.

| Group | Variables | Notes |
| --- | --- | --- |
| Chain | `CHAIN_ID`, `RPC_URL`, `BASE_SEPOLIA_RPC_URL` | `84532` and `https://sepolia.base.org`. |
| Uniswap v4 | `POOL_MANAGER_ADDRESS`, `POSITION_MANAGER_ADDRESS`, `STATE_VIEW_ADDRESS` | Official Base Sepolia addresses. |
| Single-position contracts | `REBALANCE_HOOK_ADDRESS`, `MANDATE_REGISTRY_ADDRESS`, `KEEPER_REGISTRY_ADDRESS`, `COORDINATOR_ADDRESS`, `VAULT_FACTORY_ADDRESS`, `REWARD_ESCROW_ADDRESS`, `REWARD_TOKEN_ADDRESS`, `BOND_TOKEN_ADDRESS` | From `backend/contracts/deployments/base-sepolia.json`. |
| Portfolio contracts | `PORTFOLIO_REGISTRY_ADDRESS`, `PORTFOLIO_FACTORY_ADDRESS`, `PORTFOLIO_MANDATE_REGISTRY_ADDRESS`, `PORTFOLIO_COORDINATOR_ADDRESS`, `PORTFOLIO_REWARD_ESCROW_ADDRESS` | From `backend/contracts/deployments/base-sepolia-v2.json`. Leave empty to disable the portfolio routes. |
| Browser | every `NEXT_PUBLIC_*` value | Only these reach the browser. |
| API and indexer | `API_PORT`, `API_CORS_ORIGIN`, `INDEXER_START_BLOCK`, `INDEXER_POLL_MS`, `INDEXER_CHUNK_BLOCKS` | Defaults work on Base Sepolia. |
| Discovery export | `INDEXER_DISCOVERY_EXPORT`, `INDEXER_DISCOVERY_FILE` | The indexer writes `frontend/public/discovery/portfolios.json`; `0` turns it off and the path moves it. |
| Keepers | `KEEPER_ALPHA_PRIVATE_KEY`, `KEEPER_BETA_PRIVATE_KEY`, `KEEPER_GAMMA_PRIVATE_KEY`, `KEEPER_DRY_RUN` | One dedicated wallet per agent. Never an LP key. |
| Local only | `NEXT_PUBLIC_ENABLE_LOCAL_WALLET`, `ANVIL_LOCAL_WALLET_KEY` | Development signer; never set on a hosted site. |

The startup scripts overlay the public addresses from the two deployment manifests. They do not
write `.env`. Private keys stay out of `NEXT_PUBLIC_*` and out of the browser bundle.

Check that the required values are set, without printing them:

```bash
node --input-type=module <<'EOF'
process.loadEnvFile(".env");
for (const name of ["BASE_SEPOLIA_RPC_URL", "KEEPER_ALPHA_PRIVATE_KEY", "KEEPER_BETA_PRIVATE_KEY", "KEEPER_GAMMA_PRIVATE_KEY"]) {
  console.log(name, (process.env[name] ?? "") ? "set" : "MISSING");
}
EOF
```

## 4. Wallet and network

| Setting | Value |
| --- | --- |
| Network | Base Sepolia |
| RPC | `https://sepolia.base.org` |
| Chain id | `84532` (`0x14a34`) |
| Currency | ETH |
| Explorer | `https://sepolia.basescan.org` |

1. Open the app and choose **Connect wallet** in the navigation.
2. If the wallet is not on Base Sepolia, choose **Switch to Base Sepolia** in the wallet menu or
   the network warning. The site checks
   `eth_chainId` before and after the switch.
3. A wallet prompt that says **Ethereum** is not Base Sepolia. Do not sign; switch first.
4. The network indicator should show Base Sepolia; open the wallet menu to confirm chain `84532`.

MetaMask: Settings, Networks, Add a custom network. Coinbase Wallet: Settings, Networks.
Rabby: the network menu, Custom Network. Use the values in the table and confirm the chain id.
Adding the network does not transfer funds.

### Manual wallet check before a release

The automated suite does not drive MetaMask. Use a dedicated browser profile and never share a seed
phrase or private key.

Steps 1–5 and 7 create no transaction and need no test tokens. Step 6 opens one wallet prompt,
needs Base Sepolia ETH for gas, and is rejected on purpose, so nothing is sent. Steps 8 and 9 need
a funded wallet and explicit approval.

1. Connect the recorded LP wallet and confirm the address and Base Sepolia chain id `84532`.
2. Open `/dashboard`. Confirm its portfolio IDs match `portfoliosOf(wallet)` on Base Sepolia. Open a
   portfolio and compare owner, status, positions and version with the explorer.
3. Switch to a different wallet that does not own that portfolio. Confirm the page becomes view-only
   and management actions are disabled. Switch back and confirm ownership returns.
4. Switch the wallet to a wrong network. Confirm the network warning appears and write actions are
   disabled. Switch back, disconnect, reconnect, and confirm the account and read state refresh.
5. Connect a dedicated keeper wallet on `/keepers` and `/keepers/portfolios`. Confirm the onboarding
   line matches the relevant registry: `Not registered`, `Registered, stake below the minimum`,
   `Registered, not eligible`, `Registered and eligible` or `Jailed`. A read failure must say
   `Registration unavailable`; it must never say `Not registered`. Check that proposal submission
   stays disabled unless the registry reports eligibility and the round is open. A closed portfolio
   must show `Closed by the LP` and no round button.
6. To check wallet rejection handling, start a registration only far enough to open MetaMask and
   reject the prompt. Confirm the page reports rejection and does not show success. Do not approve a
   transaction as part of this check.
7. To check an invalid transaction without spending anything, open a write form and enter an amount
   above the wallet's token balance. The wallet or the node refuses it before it is mined. Confirm
   the page reports the error and keeps the previous state.
8. To observe a pending transaction, send a small registration or stake with low gas. Confirm the
   page shows the hash as pending until the receipt arrives, then shows the confirmed result. This
   step spends Base Sepolia ETH and tokens.
9. To check the refresh after a write, confirm that step 8 updates the registry reads on the page
   without a manual reload, and that the new state matches the explorer. A receipt that cannot be
   read must keep the transaction pending, never reported as reverted.

The check on 2026-12-04 could not run any of these steps: neither the local browser nor the
deployed site has an injected wallet (`window.ethereum` is `undefined`), so nothing here is reported
as verified. Steps 1–7 spend nothing; step 6 needs Base Sepolia ETH and is rejected on purpose.

Steps 8 and 9 need a funded test wallet and an actual transaction. Do not run them without explicit
approval. No transaction is needed
to verify the read-only LP ownership and keeper eligibility states above.

## 5. Test tokens

These are Base Sepolia test assets. They are tokens, not networks, and they have no monetary
value. Do not send mainnet assets to these contracts.

| Asset | Address | Decimals | How to get it |
| --- | --- | --- | --- |
| Base Sepolia ETH | — | 18 | [Coinbase faucet](https://portal.cdp.coinbase.com/onchain-tools/faucet), or another Base faucet from [docs.base.org](https://docs.base.org/get-started/get-funds). Small amounts per claim. |
| USDC (Circle test) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | 6 | [Circle faucet](https://faucet.circle.com), USDC on Base Sepolia. |
| WETH (Base) | `0x4200000000000000000000000000000000000006` | 18 | Call `deposit()` on the WETH contract with Base Sepolia ETH. |
| RXUSD (demo) | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` | 18 | Call the public `mint(yourAddress, amount)`, or use **Get test tokens** on the site. |
| RXETH (demo) | `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` | 18 | Same `mint` call, or the site button. |

RXUSD and RXETH are separate tokens on Base Sepolia, not separate networks. There is no private
mint key in the website. A portfolio keeper needs at least `0.01` RXUSD staked in the portfolio
keeper registry.

Faucet limits change. On 2026-12-04 the Coinbase faucet published about `0.0001` ETH per claim,
and the Circle faucet about `20` test USDC per address per network every two hours. Wrap about
`0.05` ETH into WETH for one pass of the demo scenarios.

If a balance still reads zero, check three things before asking for help: the wallet is on Base
Sepolia (`84532`), it is the same address that received the tokens, and the contract address is
the one in the table above. `RXUSD` and `RXUSDC` are different contracts, and hiding a wrong
token row in the wallet does not burn a balance. A token can be in the wallet before the wallet's
asset list shows it.

Import a token in the wallet only to display it. Importing does not mint or transfer anything.
MetaMask: **Import tokens**, paste the address, check the symbol and decimals. Coinbase Wallet:
Settings, Manage assets, plus button. Rabby usually suggests the token after you receive it; if not,
add the custom token address. The site's **Add to wallet** button uses `wallet_watchAsset` for the
same contract address.

A suggested starting balance is 0.02 ETH, 120 USDC, 0.05 WETH, 80 RXUSD and 40 RXETH. One
wallet can act as the LP and as a keeper, but use separate wallets to see the role checks.

## 6. Start the services

Four terminals, all at the repository root. The indexer and API are optional: the website reads Base
Sepolia directly, including the history page. Start them only for the indexed lists and the execution
transaction hashes.

```bash
npm run web        # Next.js on :3000
```

```bash
npm run indexer    # resumes .data/base-sepolia-v2-indexer-state.json
npm run api        # read API on :4000
npm run keepers    # three agents, dry-run, monitoring only
npm run web        # Next.js on :3000
```

Check them:

```bash
curl -sS http://localhost:4000/api/health
curl -sS -o /dev/null -w "%{http_code}\n" http://localhost:3000
```

`npm run keepers` plans and logs but sends nothing. Sending a transaction needs two flags set at
once: `KEEPER_SUBMIT=1` and `KEEPER_DRY_RUN=0`. The root `.env` records `KEEPER_DRY_RUN=0`, so
leave `KEEPER_SUBMIT` unset and no keeper can spend funds. Do not set `KEEPER_SUBMIT=1`: the
single-position agents and the portfolio agents share wallets on this demo.

## 7. Stop, restart and fix

Stop a process with Ctrl+C. Restart it with the same command. Restarting does not reset the chain
or the indexer snapshot.

| Symptom | Fix |
| --- | --- |
| `Source "v4-core/..." not found` | Run `npm run contracts:setup`. |
| `--env-file-if-exists` is unknown | Upgrade Node to 22.9 or newer. |
| RPC value is empty in Foundry | Use `node run.mjs forge ...` so the root `.env` is loaded. |
| Indexer returns HTTP 413 from `eth_getLogs` | Set `INDEXER_CHUNK_BLOCKS=200`. |
| API returns `source: "index"` | The chain read failed; check `RPC_URL` and `/api/health`. |
| Lists stay empty after a redeploy | Check `/api/health` and the indexer's `lastIndexedBlock`. Preserve the existing snapshot. For a new deployment, use a separate state file and verified start block; never delete or rebuild the active snapshot as a routine fix. |
| Build fails in production with a missing `NEXT_PUBLIC_*` value | Set it in Vercel; see [deployment](deployment.md). |
| Wrong network in the wallet | Switch to Base Sepolia (84532), then reload. |

Contract tests run in memory and need no node; see [tests](tests.md).
