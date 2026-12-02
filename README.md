# RebalanceX

A permissionless marketplace for active liquidity management on Uniswap v4. An LP writes a management
mandate, independent keepers compete to propose the next tick range, and a custom hook enforces the
selected plan at the moment liquidity actually moves.

UHI11 Hookathon submission — project ID `HK-UHI11-1204`.

**Status:** RebalanceX is one product on Base Sepolia (chain id 84532). It supports single-position
management and multi-position portfolio management, with LP-defined constraints, keeper competition,
contract-enforced execution, and rewards held in escrow. Contracts, indexer, read API, keeper agents
and the Next.js frontend share that network. Complete rounds — open → competing proposals →
deterministic selection → position migration through `PositionManager` → hook authorization → reward
payout → reputation update — have been executed on Base Sepolia
(`docs/deployment.md` §12). Re-verified **2026-12-01** on a clean build: **500 Foundry tests** pass
across 22 suites (0 failed, three invariant campaigns, both the via-IR default and the non-IR
`noir` profile), the ABI drift check is clean, `tsc` passes,
`next build` exits 0, and the keeper self-tests/ABI checks pass. Not audited, testnet-only; see
[Known limitations](#known-limitations).

## Who it is for

One wallet is the identity. There is no username or password.

| Path | What you can do today | What you cannot do |
| --- | --- | --- |
| Invest | Read the limit, then become an LP and own a vault yourself | Deposit into someone else's vault, buy a share of their fees, or open a pooled account |
| Provide liquidity | Create a single-position mandate or a portfolio, deposit the two pool tokens, set the rules, fund keeper rewards, pause, resume, and exit | Hand the position to a keeper. The vault keeps it |
| Keeper | Register, stake, propose a range, and execute only if selected | Use the LP wallet as the keeper, or expect a hosted keeper to submit for you |

Base Sepolia (chain id 84532) is required for every signature. Test ETH pays fees. RXUSD and RXETH are demo tokens for portfolios. The single-position pool uses test USDC and WETH. Start at the site and choose a path before connecting a wallet.

## Problem statement

Concentrated liquidity only earns fees while the price stays inside the position's range, so active
LPs must reposition repeatedly. Today that means one of two bad options: run your own bot, or hand
unbounded discretionary authority to an automation provider. Neither gives the LP a verifiable
rulebook, a competitive price for the work, or a way to audit what was actually executed.

RebalanceX turns repositioning into a market with rules the LP writes and contracts enforce:

- the LP defines width, centre deviation, drift, slippage, reward cap, cooldown and exit;
- any staked keeper can bid a range and a fee for the same round;
- a deterministic integer score picks the winner, with published tie-breakers;
- the vault — not the keeper — owns the position and executes the selected range;
- a hook rejects every liquidity change that is not an authorized vault operation in that pool.

## Product

| Surface | Route | What it does |
| --- | --- | --- |
| Landing | `/` | live mandates, keepers and pool state |
| LP dashboard | `/dashboard` | vault state, range, escrow, pause/resume/exit |
| Create mandate | `/mandates/new` | ordered, refresh-resilient step runner (8 steps) |
| Mandate detail | `/mandates/[id]` | rules, rounds, escrow, position |
| Keeper dashboard | `/keepers` | wallet, registration, stake, counters, available mandates, your proposals |
| Propose | `/keepers/propose/[mandateId]` | inspect the pool/position, preview eligibility and score, submit onchain |
| Proposal comparison | `/rounds/[id]` | every proposal with penalties, score, eligibility and execution status; winner highlighted |
| History | `/history` | executions and payouts from the indexer |

Reads go straight to the contracts; the read API supplies indexed ids (mandates, rounds, proposals)
and the execution ledger. No screen falls back to mock protocol data.

## Architecture

```mermaid
flowchart TB
  subgraph Browser
    UI[Next.js app<br/>wagmi + viem] -->|reads / writes| RPC
    DEV[dev-only signer route<br/>/api/local-wallet] -.->|local chain only| RPC
  end
  subgraph Chain[Anvil 84532 / Base Sepolia]
    RPC[EVM RPC]
    PM[Uniswap v4 PoolManager]
    POSM[PositionManager]
    SV[StateView]
    H[RebalanceXHook]
    F[PositionVaultFactory]
    V[PositionVault]
    MR[MandateRegistry]
    KR[KeeperRegistry]
    RE[RewardEscrow]
    CO[RebalanceCoordinator]
  end
  subgraph Backend
    IX[indexer] -->|event logs| RPC
    IX --> STATE[.data/indexer-state.json]
    API[read API :4000] --> STATE
    K1[keeper Alpha] -->|discover, propose, execute| RPC
    K2[keeper Beta] --> RPC
    K3[keeper Gamma] --> RPC
  end
  UI --> API
  POSM --> H
  H --> F
  F --> V
  CO --> V
  CO --> MR
  CO --> KR
  CO --> RE
  V --> POSM
  POSM --> PM
  SV --> PM
```

Execution path: keeper proposal → coordinator filters and scores → selected keeper calls
`executeProposal` → coordinator rechecks the mandate, drift, trigger and version → vault builds one
`PositionManager.modifyLiquidities` batch (`DECREASE_LIQUIDITY`, `BURN_POSITION`, `MINT_POSITION`,
`CLOSE_CURRENCY`) → hook validates the vault's short-lived execution context → PositionManager mints
the new NFT to the vault → coordinator pays the keeper from escrow and updates reputation.

## Portfolio management

Portfolio management is part of the same product: **one LP mandate over several positions in several
pools that share a token pair**. The contracts are separate
(`PortfolioFactory`, `PortfolioVault`, `PortfolioMandateRegistry`, `PortfolioCoordinator`,
`PortfolioRewardEscrow`, `PortfolioAuthorizationRegistry`, `PortfolioExecutionModule`) and so is the
hook context: each pool in a portfolio is registered against the same portfolio hook, and every liquidity leg
is authorized against the portfolio's open execution.

```mermaid
flowchart LR
  LP[LP] -->|create + fund| PF[PortfolioFactory]
  PF --> PV[PortfolioVault]
  LP -->|positions, weights, risk budget| PV
  LP -->|caps, windows, scoring| MR[PortfolioMandateRegistry]
  K1[keeper A] -->|plan| CO[PortfolioCoordinator]
  K2[keeper B] -->|plan| CO
  CO -->|score, select| CO
  CO -->|executeRound| PV
  PV -->|delegatecall| EM[PortfolioExecutionModule]
  EM -->|one modifyLiquidities batch| POSM[PositionManager]
  POSM -->|beforeAdd / beforeRemove| H[RebalanceXHook]
  H --> AR[PortfolioAuthorizationRegistry]
  CO -->|reward once| RE[PortfolioRewardEscrow]
```

| Feature | Behaviour |
| --- | --- |
| Multi-position portfolio | Up to 4 positions per portfolio, each in a pool that shares the portfolio's single token pair; one mandate covers every slot |
| Cross-pool allocation | Plans carry per-slot range, target liquidity and declared token amounts; `PortfolioVault.allocate` can move capital between two positions in one batch. Weights are liquidity shares, not a USD valuation |
| Risk budgeting | Token-unit caps per position, per pool and per portfolio, permitted pools, weight band, width and centre-deviation limits; usage is the worst-case split over the range, so no oracle or price claim is involved |
| Keeper competition | Open round → one plan per keeper → deterministic integer score (`PortfolioScoringLib`) → one winner → selected keeper executes |
| Atomic execution | One `PositionManager.modifyLiquidities` batch for all decreases, mints and burns; any revert fails the round with no custody change and no payout |
| Reward timing | `PortfolioRewardEscrow` pays once per round id, only after a successful execution; keeper counters and the mandate's cooldown clock move in the same transaction |
| LP control | Owner-only deposits, position changes, mandate updates, pause/resume and `exitAll`; a round lock freezes configuration, never the exit |

Single-position mandates remain available alongside portfolios. The single-position contracts were not
modified when portfolio management was added.

### Portfolio contracts on Base Sepolia

Deployed 2026-11-30 against the official Uniswap v4 deployment (chain id `84532`). The manifest is
`backend/contracts/deployments/base-sepolia-v2.json`; the full record, transactions and onchain
assertions are in [docs/deployment.md](docs/deployment.md) §12.

| Contract | Address |
| --- | --- |
| PortfolioAuthorizationRegistry | `0x39590C1F8fC9e9B956795D98B686f3a78B1F6689` |
| PositionVaultFactory (child vaults) | `0x2098088CAbD2A85eA8d3d3390366Ef44050b9a34` |
| PortfolioFactory | `0xDBd072957b04Affe64e1Cd60D0Ffe6DE1E788df1` |
| RebalanceXHook | `0x60dCB92eD6080Ab469b3BCc439550345026D8a00` |
| PortfolioMandateRegistry | `0x402634a002405f8aCbA024fCF9bFBb33C92abDBb` |
| PortfolioRewardEscrow | `0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83` |
| KeeperRegistry | `0xB0eeBD8004Fe3870E9C8846E4e989255399Cdfa2` |
| PortfolioCoordinator | `0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6` |

Pools: RXUSD/RXETH 500/10 `0x838a2568…a0b4` and 3000/60 `0xb0af7d10…7581`. RXUSD and RXETH are
**testnet MockERC20s**, not official assets; the deployer held no USDC/WETH. The end-to-end run is
recorded in [docs/deployment.md](docs/deployment.md) §12.5 (portfolio
`0x2434baa5…61a0`, vault `0xdC4faDDf…65DC`), a complete rehearsal on a second portfolio with different
keepers is §12.7 (round 12), and the PRD §31 checklist is
[docs/v2-acceptance.md](docs/v2-acceptance.md).

### Portfolio deployment commands

```bash
# deploy against the official Base Sepolia v4 stack (preflight + postflight in the script)
cd backend/contracts && BASE_SEPOLIA_RPC_URL=... DEPLOYER_PRIVATE_KEY=... \
  forge script script/DeployPortfolioV2.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast

# the recorded E2E is phased: open + propose, wait out the proposal window, then select/execute/exit
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "run()" --rpc-url ... --broadcast

npm run keeper:portfolio                       # three portfolio agents, one wallet each
npm run api                                    # /api/portfolios/**
npm run self-test --workspace backend/keepers  # strategy + budget self-tests
npm run sdk-check --workspace backend/keepers  # ABI, calldata and plan-hash checks
```

The external keeper interface, including registration, stake and an operator checklist, is
[docs/keeper-sdk.md](docs/keeper-sdk.md).

## Hook permissions and callback behavior

`RebalanceXHook` is deployed at a CREATE2 address whose low bits encode its permissions. On the live
local deployment:

| Item | Value |
| --- | --- |
| Hook address | `0x9bbA5B5E44092281366181c7EC87737e32e1ca00` |
| `address & 0x3fff` | `0xa00` |
| Required flags | `beforeAddLiquidity` (1 << 11 = `0x800`) + `beforeRemoveLiquidity` (1 << 9 = `0x200`) |
| `getHookPermissions()` | only those two callbacks return true |
| Hook data | 96 bytes: `vault ‖ executionId ‖ action` (`InitialMint`, `Rebalance`, `Exit`) |
| Emitted per authorized leg | `LiquidityModificationAuthorized(vault, poolId, action, executionId, tickLower, tickUpper, liquidityDelta)` |

A callback reverts unless all of the following hold: the caller is the `PoolManager`; the liquidity
sender is the configured `PositionManager`; the pool is supported by the factory; the vault is
factory-registered; the action matches the callback direction (add for `InitialMint`/`Rebalance`,
remove for `Exit`); and the factory reports that this exact leg of this exact execution is open.

## PositionManager integration

The vault never touches PoolManager directly. It builds Uniswap's action byte stream and calls the
official `PositionManager.modifyLiquidities(unlockData, deadline)`:

- **Initial position** — `MINT_POSITION` + `CLOSE_CURRENCY`, after the vault checks width bounds
  against the mandate; the NFT is minted to the vault, which records `positionTokenId` and ticks.
- **Rebalance** — `DECREASE_LIQUIDITY` (old id), `BURN_POSITION`, `MINT_POSITION` (new range),
  `CLOSE_CURRENCY`, in one atomic batch; the old NFT is burned and a new one minted to the vault.
- **Exit** — `DECREASE_LIQUIDITY` + `BURN_POSITION` + `TAKE_PAIR`, then `Closed`; the LP withdraws.

Tokens settle through Permit2 at its canonical address; the vault approves Permit2 only for its two
pool currencies, and only the PositionManager can pull. Verified on the local chain: after round 17
the PositionManager minted token **6** to the vault (both `ownerOf(6)` and
`vault.positionTokenId()` return the vault / `6`), and the vault's ticks are `1980…4380`.

## Proposal scoring formula

Hard filters run first: mandate active, version current, deadline valid
(`now < deadline ≤ proposalDeadline + executionWindow`), reward ≤ cap, drift ≤ mandate drift, tick
ordering and bounds, tick-spacing alignment, width inside `[minWidth, maxWidth]`, centre within
`maxCenterDeviation`, and containment when the mandate requires it. A failing proposal is stored as
`Rejected` with a reason code and is never scored.

Survivors are scored in integers, all values scaled by `1e18`:

```text
widthPenalty   = |(tickUpper - tickLower) - targetWidth| * 1e18 / maxWidth
centerPenalty  = |(tickLower + tickUpper)/2 - referenceTick| * 1e18 / maxCenterDeviation
rewardPenalty  = requestedReward * 1e18 / maxKeeperReward
score          = (widthPenalty*widthWeight + centerPenalty*centerWeight + rewardPenalty*rewardWeight) / 1e6
```

Weights are LP mandate parameters in ppm that must sum to exactly 1,000,000 with an 800,000 per-weight
cap (demo: 25 % width, 25 % centre, 50 % reward). Lower is better. Ties break on lower reward, then
earlier submission, then keeper address, then proposal id. The frontend recomputes every penalty and
score from `ScoringLib`'s formula and flags any divergence from stored state.

## Setup

Requires Node >= 22.9, Foundry, Git.

```bash
npm install
npm run contracts:setup                 # fetch pinned v4-core, v4-periphery, permit2, forge-std
cp .env.example .env                    # one shared env file; never commit it
npm run contracts:build                 # compile
```

The application runs against the existing Base Sepolia deployment (chain id 84532). Do not start
Anvil and do not run a local deploy. `npm run web`, `npm run api`, `npm run indexer` and
`npm run keepers` overlay the addresses in `backend/contracts/deployments/base-sepolia.json` and
`base-sepolia-v2.json` onto the process. They do not write `.env`. Keepers start in dry-run and send
no transactions. Judges should follow `docs/demo-runbook.md`, `docs/wallet-setup.md`, and `docs/getting-test-tokens.md`. Operators use `docs/developer-operations.md` and `docs/frontend-testing-guide.md`.

```bash
npm run indexer    # terminal 1, resumes .data/base-sepolia-v2-indexer-state.json
npm run api        # terminal 2
npm run keepers    # terminal 3, monitoring only
npm run web        # terminal 4, http://localhost:3000
```

Foundry unit, fuzz and invariant tests still run in memory with `npm run contracts:test`. They do not
need a node. `backend/contracts/deployments/local.json` is a historical local record and is not the
application configuration.

## Root `.env` configuration

All processes read the single root `.env` (the frontend loads it in `next.config.mjs`, the API,
indexer and keepers use `--env-file-if-exists`, and Foundry commands go through `run.mjs`).

| Group | Variables | Notes |
| --- | --- | --- |
| Chain | `CHAIN_ID`, `RPC_URL`, `BASE_SEPOLIA_RPC_URL` | application startup uses chain `84532` and `BASE_SEPOLIA_RPC_URL`; it does not rewrite this file |
| Uniswap v4 | `POOL_MANAGER_ADDRESS`, `POSITION_MANAGER_ADDRESS`, `STATE_VIEW_ADDRESS` | official Base Sepolia addresses from the deployment manifests at startup |
| RebalanceX | `REBALANCE_HOOK_ADDRESS`, `MANDATE_REGISTRY_ADDRESS`, `KEEPER_REGISTRY_ADDRESS`, `COORDINATOR_ADDRESS`, `VAULT_FACTORY_ADDRESS`, `REWARD_ESCROW_ADDRESS`, `REWARD_TOKEN_ADDRESS`, `BOND_TOKEN_ADDRESS` | Single-position addresses from `deployments/base-sepolia.json`; portfolio addresses are overlaid separately |
| Browser | `NEXT_PUBLIC_*` (chain, RPC, API URL, explorer, all addresses, pool tokens/fee/spacing, keeper identities, min stake) | only `NEXT_PUBLIC_*` reaches the bundle |
| Local dev wallet | `NEXT_PUBLIC_ENABLE_LOCAL_WALLET`, `ANVIL_LOCAL_WALLET_KEY` | development-only signer; key is server-side and never shipped |
| API / indexer | `API_PORT`, `API_CORS_ORIGIN`, `INDEXER_START_BLOCK`, `INDEXER_POLL_MS` | indexer starts at the deployment block |
| Keepers | `KEEPER_ALPHA/BETA/GAMMA_PRIVATE_KEY`, `KEEPER_*_REWARD`, `KEEPER_POLL_MS`, `KEEPER_START_BLOCK`, `KEEPER_DRY_RUN`, `KEEPER_LOG_FILE` | one dedicated wallet per agent |

Secrets never live in `NEXT_PUBLIC_*`. The local anvil key is read only by
`frontend/app/api/local-wallet/route.ts`, which refuses to run unless `NODE_ENV === "development"`,
the enable flag is set, and both the request host and the RPC are loopback.

## Test commands

```bash
npm run contracts:test        # 500 Foundry tests, 22 suites (single-position, portfolio, security, three invariant campaigns)
npm run contracts:test:ir     # same suite through the via-IR profile
npm run contracts:fmt         # formatting check for contracts
npm run verify:abis           # ABI drift check (102 signatures used, 0 missing)
npm run typecheck             # tsc --noEmit across all workspaces
npm run test:backend          # indexer replay/dedup/reorg tests (node:test)
npm run build:web             # next build
```

## Frontend, API and keeper startup

| Command | Purpose |
| --- | --- |
| `npm run web` | Next.js dev server on `:3000` |
| `npm run api` | read API on `:4000` (`/api/health`, pools, mandates, rounds, proposals, keepers, executions, portfolios under `/api/portfolios`) |
| `npm run indexer` | resumes `.data/base-sepolia-v2-indexer-state.json` on Base Sepolia |
| `npm run keepers` | Single-position and portfolio agents in dry-run. They share three wallets, so this launcher sends no transactions |
| `npm run keeper:alpha` / `keeper:beta` / `keeper:gamma` | one single-position agent using `.env` as written; prefer `npm run keepers` |
| `npm run keeper:portfolio` | three portfolio agents using `.env` as written; prefer `npm run keepers` |
| `npm run deploy:base-sepolia` | redeploys. Do not run it for ordinary testing |

Start the four processes from the Setup section, then open `http://localhost:3000`. The browser
public walkthrough is `docs/demo-runbook.md`. Operator commands are in `docs/developer-operations.md`.

```bash
npm run indexer
npm run api
npm run keepers
npm run web
```

## Contract addresses and transaction evidence (historical local chain)

Not the running application. From `backend/contracts/deployments/local.json`; every address has code and its references were
read back (see [docs/smart-contracts.md](docs/smart-contracts.md) §4).

| Contract | Address |
| --- | --- |
| PoolManager | `0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9` |
| PositionManager | `0x5FC8d32690cc91D4c39d9d3abcBD16989F875707` |
| StateView | `0x0165878A594ca255338adfa4d48449f69242Eb8F` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| RebalanceXHook | `0x9bbA5B5E44092281366181c7EC87737e32e1ca00` |
| PositionVaultFactory | `0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6` |
| MandateRegistry | `0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0` |
| RewardEscrow | `0x9A676e781A523b5d0C0e43731313A708CB607508` |
| KeeperRegistry | `0x0B306BF915C4d645ff596e518fAf3F9669b97016` |
| RebalanceCoordinator | `0x959922bE3CAee4b8Cd9a407cc3ac1C251C2007B1` |
| PositionVault (demo mandate) | `0x94099942864EA81cCF197E9D71ac53310b1468D8` |
| RXA / RXB (token0 / token1) | `0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0` / `0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9` |
| Pool id (RXA/RXB 0.30 %, spacing 60, hook) | `0x8841a6a0fe949ac82f944993bc21f23e48b7e77a627489ee9f0ffa7d517cf0d7` |
| Demo mandate id | `0xe8bffda6bee0ddd2f6e183f60f7eeeba448b0f855ec39b2805771d5bba22c33b` |

Deployment and seeding transactions (`forge script` broadcast, block 8+):

| Step | Transaction |
| --- | --- |
| Hook CREATE2 | `0x89c7ce1ab07da482bb034e580f02518f828b42eeeecda3192d89af04cb6c94bc` |
| Pool initialize (with hook in the pool key) | `0x6a8a31eb51f07050e94f94d3976648741628ad1910985866955fb84137ba73eb` |
| Vault create | `0xe58e91faf6f3c9e916cc53a3d30f26146104f2607419a778c9e1b4af9e360484` |
| LP deposit | `0x9c8a2659dd4f2a51877da33cd1fe8be500d89053bc33076cd0843cced0db6e7c` |
| Mandate create | `0x00d040feceeebb9ba8721a17500e7eee9bd99096a70859be2f605c0afcd1102f` |
| Initial position mint (hook-authorized) | `0xd1f3d2a6aef30be79e17c299fe1b5f6ff95fca1999673789ab07232132dbbb17` |
| Reward escrow funding | `0xa6f1c8e30b05c1212a45f515fbf4b2e09bc9d247a2157b580a211449c58357d5` |
| Keeper registrations (Alpha / Beta / Gamma) | `0x1e1335b3f3101639f28bbc9ce33502ef79c5fabd2f8f8bf3518c3c409afe8e4d` / `0x961fcd9ef4706b890b75d0b517b2c90daaf5013470287ed428a44c83691284ad` / `0x4ebda13ae80c1ee24e797013eaa82f12f0780269e48a323e9a1d5acd189e4fb5` |

Round 17 — three proposals, deterministic selection, migration, payout:

| Step | Transaction |
| --- | --- |
| `openRound` | `0x3e61067b6fbdae546d88ef8043e23b97a5e5a184aacfae8b0a41068fb670d539` |
| Proposal 32 (Gamma) | `0x475cdf49986733921eb173e952f2152bee381125d8e481310fadb86756dcb5b8` |
| Proposal 33 (Alpha) | `0x9198b5060112869cb4d25d32667228ab9be907cc2ee0ca44c464f6b5dc3c4b8c` |
| Proposal 34 (Beta) | `0x1721afdaf199df530ea3c6da8b6d0341e20e250c72385aff91e5003db85a5555` |
| `finalizeRound` (selects 32) | `0x1a72939c81a6c1685441f70bdc7c61b98f6180f0b9018616305121e22799456f` |
| `executeProposal` + payout + hook authorizations | `0x53dcaa15a5855732f7c2079ee619909d132c856271b7af49ef44df2d4c96608e` |

Result: NFT 5 → 6, ticks `1980…4380`, the new NFT owned by the vault, keeper Gamma at 3 successful
executions and 0.75 RX earned. LP pause/resume: `0xfbef1f4d692355b9be85a6ee2b8bc5dba5646fce4dacf4a6fb958f7dfd5c785c`
(status Active → Paused) and `0x6d11e3285fb9433145b8bd9c2c550a228904bab0276e595f1b3a772751391cde`
(Paused → Active). Full evidence and reproduction steps: [docs/testing.md](docs/testing.md) §14.

### Target testnet (Base Sepolia, 84532)

Official Uniswap v4 addresses were re-confirmed against the Uniswap deployments feed and verified
on chain on 2026-11-21 (bytecode present, `poolManager()` cross-checked):

| Contract | Address |
| --- | --- |
| PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| PositionManager | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` |
| StateView | `0x571291b572ed32ce6751a2cb2486ebee8defb9b4` |
| Universal Router | `0x492e6456d9528771018deb9e87ef7750ef184104` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

**RebalanceX is deployed to Base Sepolia** (2026-11-22, block 62,096,984) against these official v4
contracts with canonical USDC/WETH and no mock tokens. Manifest:
`backend/contracts/deployments/base-sepolia.json`.

| Contract | Base Sepolia address |
| --- | --- |
| PositionVaultFactory | `0x83c0d423c623F676770D0539acC69e49A2a64ab9` |
| RebalanceXHook | `0xC117fb153dA570Abce61dd01C60F662FDfD90A00` |
| MandateRegistry | `0x69d998618c7AEA1224C4bc5898519613c86EE42d` |
| RewardEscrow | `0x8dCf0b82b61fa6A2D9CDDFb5efC8603367367427` |
| KeeperRegistry | `0x05bc92B1d0ed23f33b93E298152Ac75E5EEC2139` |
| RebalanceCoordinator | `0x1a784a5d71cC3f237900E8264D11B6534113E16A` |
| Pool id (USDC/WETH 0.30 %, hook) | `0x8ca5caf1f9a8ae8973db2c230e055afe8f34d778d04de717d38795303b9c8057` |

Key transactions: hook CREATE2 `0xf58e3e2d86acf0ec2447d7d8ea277a6a99b7874177daafd1a4d847aa6f57cb51`,
pool initialize `0xd02718f99eb28107ddbce9fc6dd8855e9a7aa71de4907affe361c7b0f481128d`,
coordinator `0x479334452663d91f621ed86655cdabad5c6a346d24995be4228c9921b4768863`. The hook's low
bits are `0xa00`, `factory.isSupportedPool(poolId)` is true, and `StateView.getSlot0` reports tick
`334380` with `lpFee 3000`. Full address/transaction tables and verification results:
[docs/deployment.md](docs/deployment.md) §12.

Status: **deployed but not seeded** (`seeded: false`). No LP vault, mandate, escrow funding or keeper
registration exists there yet, because the deployer holds no testnet USDC and adding a position needs
both pool currencies. That is a user-funded onboarding step, not a mock-token demo.

## Partner integrations

**No partner integrations.** No sponsor SDK, hosted service or API key from a partner is used. The
only external protocol is Uniswap v4 itself (PoolManager, PositionManager, StateView, Permit2), used
directly through its deployed contracts and pinned open-source packages
(`backend/contracts/src/PositionVault.sol`, `RebalanceXHook.sol`, `script/DeployLocal.s.sol`).

## Known limitations

- Hackathon MVP, unaudited. Testnet/local only.
- One pool and one position per vault; no cross-chain or external-NFT management.
- The vault holds the position NFT while a mandate is active; the LP's exit is the escape hatch.
- No fee accounting beyond "fees stay in the vault"; no performance fee, no yield claim.
- Keepers are trusted for liveness only; a selected keeper can let the round expire and pay a
  bounded penalty.
- Scoring is deterministic and integer-based, not an optimization or forecasting model.
- The three keeper agents are demo strategies in one process, not production operators.
- Local demo tokens are solmate-derived `MockERC20` (AGPL-3.0). On Base Sepolia, RXUSD and RXETH are
testnet-only demo tokens, not official assets. See
  [docs/code-provenance.md](docs/code-provenance.md).
- No fork test; the local v4 stack plus the recorded Base Sepolia run are the evidence base.
- A portfolio holds at most 4 positions and only pools sharing one token pair. It is not a
general-purpose manager and does not support arbitrary pools, token pairs, cross-pair swaps or
cross-chain positions.
- The single-position Base Sepolia deployment (§ above) is live but unseeded. The portfolio deployment is seeded only with
testnet demo tokens and two demo keepers.
- Blockscout source verification now includes `KeeperRegistry`, `PortfolioCoordinator` and RXUSD,
  submitted with the no-IR, 500-run compiler settings that match their bytecode. RXETH is the
  remaining miss (rate limit, then a profile mismatch). See [docs/deployment.md](docs/deployment.md) §12.3.
- The browser write paths (wallet-signed submit/execute) were not exercised against the live portfolio
deployment; frontend evidence is logic/component level.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | components, decisions, verified v4 interfaces, target chain |
| [docs/smart-contracts.md](docs/smart-contracts.md) | contract reference, wiring, ABI verification |
| [docs/keeper-system.md](docs/keeper-system.md) | registry economics, agent loop, evidence |
| [docs/scoring.md](docs/scoring.md) | formula, weights, tie-breakers, worked examples |
| [docs/security.md](docs/security.md) | authority matrix, adversarial cases, residual risk |
| [docs/testing.md](docs/testing.md) | test breakdown, invariants, integrated runs |
| [docs/bug-ledger.md](docs/bug-ledger.md) | defects found in the gap-closure pass |
| [docs/demo-runbook.md](docs/demo-runbook.md) | judge handbook and five filled-in scenarios |
| [docs/getting-test-tokens.md](docs/getting-test-tokens.md) | Base Sepolia ETH, USDC, WETH, RXUSD, and RXETH |
| [docs/wallet-setup.md](docs/wallet-setup.md) | Add and select Base Sepolia in a wallet |
| [docs/vercel-deployment.md](docs/vercel-deployment.md) | Vercel settings and the separate API, indexer, and keeper hosts |
| [docs/vercel-environment-variables.md](docs/vercel-environment-variables.md) | Exact public values to paste into Vercel |
| [docs/free-deployment-guide.md](docs/free-deployment-guide.md) | Free public site: Vercel Hobby and the public Base Sepolia RPC |
| [docs/production-deployment-guide.md](docs/production-deployment-guide.md) | Paid host notes. Do not use them for the free deployment |
| [docs/portfolio-allocation.md](docs/portfolio-allocation.md) | portfolio allocation and risk math: capital bounds, budgets, weights, conservation, worked examples |
| [docs/portfolio-scoring.md](docs/portfolio-scoring.md) | portfolio proposal score: components, scales, aggregation consequences, tie-breakers, worked example |
| [docs/portfolio-coordinator.md](docs/portfolio-coordinator.md) | Portfolio round lifecycle, scoring wiring, execution rechecks, execution module, escrow, size measurements |
| [docs/keeper-sdk.md](docs/keeper-sdk.md) | external keeper SDK, plan validation/hash, operator onboarding and checklist |
| [docs/v2-acceptance.md](docs/v2-acceptance.md) | Historical acceptance checklist mapped to PRD §31, with evidence and non-claims |
| [docs/deployment.md](docs/deployment.md) | runbook, env, local record, testnet plan |
| [docs/code-provenance.md](docs/code-provenance.md) | authorship, vendored code, licenses |
| [docs/v1-implementation-audit.md](docs/v1-implementation-audit.md) | Historical implementation audit, gaps, and tooling review |
| [docs/v2-implementation-plan.md](docs/v2-implementation-plan.md) | Historical gap matrix, dependency order, compatibility list |
| [docs/portfolio-design.md](docs/portfolio-design.md) | Portfolio data model, interfaces, authorization evidence, implementation status |
| [docs/adr-0001-portfolio-architecture.md](docs/adr-0001-portfolio-architecture.md) | Portfolio architecture, feasibility evidence, authority boundaries, unresolved risks |
| [docs/local-demo.md](docs/local-demo.md) | step-by-step local demo |
| [docs/hook-design.md](docs/hook-design.md) · [vault-design.md](docs/vault-design.md) · [mandate-design.md](docs/mandate-design.md) · [coordinator-design.md](docs/coordinator-design.md) · [escrow-design.md](docs/escrow-design.md) · [keeper-design.md](docs/keeper-design.md) · [keeper-agents.md](docs/keeper-agents.md) · [keeper-sdk.md](docs/keeper-sdk.md) | design rationale per module |

## License

MIT — see [LICENSE](LICENSE).
