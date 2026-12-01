# Frontend testing guide

This is the way to run RebalanceX and test it in a browser. The application talks to the existing
Base Sepolia deployment (chain id `84532`). It does not start Anvil, it does not redeploy, and it
does not write the root `.env`.

Foundry unit, fuzz and invariant tests still run locally in memory. They are listed in Part I.
They are not a substitute for the browser checks below.

## Part A — Initial setup

Requirements:

- Node.js `>= 22.9`
- npm workspaces (installed from the repository root)
- Foundry, only if you want to re-run the contract tests
- A browser wallet extension (MetaMask, Rabby, or another injected wallet)
- Base Sepolia ETH for gas

From the repository root:

```bash
node --version
npm install
```

There is one root `.env`. Do not create `frontend/.env` or any other env file. The startup commands
read secrets from that file and then overlay the public addresses from:

- `backend/contracts/deployments/base-sepolia.json` (V1)
- `backend/contracts/deployments/base-sepolia-v2.json` (V2)

Required values already in `.env` (do not print them):

- `BASE_SEPOLIA_RPC_URL` — public `https://sepolia.base.org` is enough
- `KEEPER_ALPHA_PRIVATE_KEY`, `KEEPER_BETA_PRIVATE_KEY`, `KEEPER_GAMMA_PRIVATE_KEY`
- `DEPLOYER_PRIVATE_KEY` is not used by the running app

The browser receives only `NEXT_PUBLIC_*` values. The startup script forces:

- chain id `84532`, name `Base Sepolia`
- browser RPC `https://sepolia.base.org`
- explorer `https://base-sepolia.blockscout.com`
- the local Anvil wallet connector **off**
- keeper dry-run **on**

Check the environment without revealing secrets:

```bash
node --input-type=module <<'EOF'
process.loadEnvFile(".env");
const need = ["BASE_SEPOLIA_RPC_URL","KEEPER_ALPHA_PRIVATE_KEY","KEEPER_BETA_PRIVATE_KEY","KEEPER_GAMMA_PRIVATE_KEY"];
for (const name of need) {
  const value = process.env[name] ?? "";
  console.log(name, value ? `set (${value.length} chars)` : "MISSING");
}
EOF
```

Every line should say `set`. A key may be 64 hex characters with or without a `0x` prefix. The
startup script accepts both and never writes the prefixed form back to `.env`.

### Contract addresses the app loads

V1, from `base-sepolia.json`. The pool tokens are Circle USDC and Base WETH on the testnet, not the
RX demo tokens.

| Role | Address |
| --- | --- |
| Coordinator | `0x1a784a5d71cC3f237900E8264D11B6534113E16A` |
| Factory | `0x83c0d423c623F676770D0539acC69e49A2a64ab9` |
| Hook | `0xC117fb153dA570Abce61dd01C60F662FDfD90A00` |
| Mandate registry | `0x69d998618c7AEA1224C4bc5898519613c86EE42d` |
| Keeper registry | `0x05bc92B1d0ed23f33b93E298152Ac75E5EEC2139` |
| Reward escrow | `0x8dCf0b82b61fa6A2D9CDDFb5efC8603367367427` |
| USDC (token0, 6 decimals) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| WETH (token1, 18 decimals) | `0x4200000000000000000000000000000000000006` |
| Pool | fee `3000`, tick spacing `60`, id `0x8ca5caf1f9a8ae8973db2c230e055afe8f34d778d04de717d38795303b9c8057` |

V2, from `base-sepolia-v2.json`. The pool tokens are **RXUSD** and **RXETH**. They are testnet demo
tokens. They are not USDC or WETH.

| Role | Address |
| --- | --- |
| Portfolio factory | `0xDBd072957b04Affe64e1Cd60D0Ffe6DE1E788df1` |
| Authorization registry | `0x39590C1F8fC9e9B956795D98B686f3a78B1F6689` |
| Mandate registry | `0x402634a002405f8aCbA024fCF9bFBb33C92abDBb` |
| Coordinator | `0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6` |
| Reward escrow | `0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83` |
| Keeper registry | `0xB0eeBD8004Fe3870E9C8846E4e989255399Cdfa2` |
| Hook | `0x60dCB92eD6080Ab469b3BCc439550345026D8a00` |
| RXUSD (18 decimals) | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` |
| RXETH (18 decimals) | `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` |
| Pool fee 500 / spacing 10 | `0x838a256854cb095ae7c400a5739592e49432a0db7d17db43e575f624d4c8a0b4` |
| Pool fee 3000 / spacing 60 | `0xb0af7d109558a7dddcbd10b53c27786a32759056b05c27e448d063377fc77581` |

Shared Uniswap v4 on Base Sepolia:

| Contract | Address |
| --- | --- |
| PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| PositionManager | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` |
| StateView | `0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

Bytecode was present at every V1 and V2 address above on 2026-12-02, at chain head `66,158,958`.

## Part B — Starting the platform

Use four terminals, all at the repository root. Order matters only in that the API is more useful
after the indexer has started; the frontend can start at any time.

### 1. Indexer

```bash
npm run indexer
```

Expected log: a line beginning `[base-sepolia] indexer chain 84532`, then indexer progress. It
resumes `.data/base-sepolia-v2-indexer-state.json`. It does not rebuild and it does not touch
`.data/indexer-state.json`. Log queries use 200-block chunks because the public RPC rejects wider
`eth_getLogs` calls.

A false tip-hash flicker on the public RPC rewound the snapshot during startup. It is catching up
again and had passed block `65,223,000` with zero portfolios. Portfolio creation events are around
block `65,600,482`, so the
portfolio list stays empty until the indexer passes that block. Leave this terminal running. Progress
is `lastIndexedBlock` in `.data/base-sepolia-v2-indexer-health.json`.

Health file: `.data/base-sepolia-v2-indexer-health.json`.

### 2. API

```bash
npm run api
```

Expected: the process listens on port `4000`.

```bash
curl -sS http://localhost:4000/api/health
curl -sS http://localhost:4000/api/portfolios
```

`/api/health` should include chain id `84532`. `/api/portfolios` is an empty list until the indexer
passes the portfolio creation blocks. Portfolio pages also read the chain directly, so an empty
index does not block creation.

### 3. Keepers (monitoring only)

```bash
npm run keepers
```

Expected: two processes. One logs the V1 agents Alpha, Beta and Gamma against the V1 keeper
registry. The other logs the portfolio agents against the V2 registry. Both run with
`KEEPER_DRY_RUN=1`. You should see plan or idle lines, and you should not see a transaction hash.

`KEEPER_SUBMIT=1 npm run keepers` is refused. The V1 agent and the matching portfolio agent use the
same wallet, so they must not both send transactions.

Keeper addresses (no keys):

| Agent | Address | V2 registry on 2026-12-02 |
| --- | --- | --- |
| Alpha | `0x1ddD3B4B0CAa2fD0A436B976aac8a7DFb719E4d4` | eligible, 0.01 RXUSD staked |
| Beta | `0x36Dc780DA078Ab4b8C5923bEd34eF4546DCb8ce6` | eligible, 0.01 RXUSD staked |
| Gamma | `0xd182af8155f1D4E2A05A4aA811A2056d1b961960` | not registered |

None of these wallets are registered on the V1 keeper registry.

### 4. Frontend

```bash
npm run web
```

Open `http://localhost:3000`. A check from another terminal:

```bash
curl -sS -o /dev/null -w "%{http_code}\n" http://localhost:3000
```

`200` means the dev server answered. The wallet still has to be on Base Sepolia; the page itself
does not prove that.

## Part C — Connecting the wallet

1. Install an injected wallet extension if you do not have one.
2. Add Base Sepolia if it is missing. Chain id `84532`, RPC `https://sepolia.base.org`, explorer
   `https://sepolia.basescan.org` or `https://base-sepolia.blockscout.com`, currency ETH.
3. Use a separate browser profile, or a separate account, for the LP and for a keeper. Do not do
   both jobs with the same connected account if you want to see an authorization failure.
4. In the app, use **Connect wallet**. The Anvil dev wallet button is disabled on this startup.
5. If the app says the network is wrong, switch the wallet to Base Sepolia. Confirm the wallet
   shows chain id `84532` before you sign anything.
6. Check ETH in the wallet. A new mandate or portfolio is several transactions. Keep at least
   `0.02` ETH for gas on each account you will use.
7. Disconnect from the wallet extension or the app button before changing accounts.

### Demo tokens

RXUSD (`0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58`) and RXETH
(`0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A`) are `MockERC20` test tokens. `mint(address,uint256)`
is public. From the wallet that needs tokens, send a transaction to that token:

- function `mint`
- `to`: your own address
- `value`: `1000000000000000000000` for 1000 tokens (18 decimals)

Do this only for RXUSD and RXETH. Do not expect `mint` to work on USDC or WETH.

The LP wallet `0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46` already held about `999,485` RXUSD,
`999,500` RXETH and `0.18` ETH on 2026-12-02. Alpha and Beta each held about `0.10` ETH and about
`1` RXUSD. Gamma held `0.10` ETH and no RXUSD. None of these wallets held USDC or WETH.

V1 uses USDC and WETH:

- USDC comes from the Circle Base Sepolia faucet, or any other faucet you trust for
  `0x036CbD53842c5426634e7929541eC2318f3dCF7e`.
- WETH can be wrapped by calling `deposit()` on `0x4200000000000000000000000000000000000006` with
  a small amount of Base Sepolia ETH.

The previous V2 portfolios are **Closed**. Do not try to run a new execution on them. Create a new
mandate and a new portfolio. Escrow left on a closed portfolio is refunded by a separate owner
`refund` call; it is not reused by a new portfolio.

## Part D — V1 walkthrough

Wallet for this part: the LP account, until a step says otherwise.

The V1 deployment was not seeded. You are creating the first mandate you will use. The pool is
USDC/WETH, fee 3000, tick spacing 60, with the V1 hook. If you have no USDC, stop at the approve
step and use the faucet first. Do not approve RXUSD for the V1 vault.

### D1. Home and dashboard

- Route: `/` then `/dashboard`.
- You should see the app shell and, after connecting, an empty vault list or only vaults this
  wallet already owns. There is no sample mandate.
- Failure: if the page asks for a local network, the frontend was not started with `npm run web`.

### D2. Create a mandate

- Route: `/mandates/new`.
- Badge should say **Base Sepolia**, not Anvil.
- Connect the LP wallet and switch to Base Sepolia.
- Choose the USDC/WETH pool. The form reads the token symbols from chain. If it shows RXUSD, you are
  on the wrong pool.
- Set a range aligned to tick spacing 60. A wide range around tick 0 is the least fragile, for
  example `-600` to `600`.
- Enter deposit amounts you can pay. Start small: a few USDC and a small amount of WETH.
- Click through the page's own steps. Each one is a wallet transaction, in order:
  1. Create the vault.
  2. Approve token0 and token1 for the vault or Permit2, whichever the form requests.
  3. Deposit and mint the position NFT. The vault, not your wallet, holds the NFT.
  4. Approve the reward token and fund escrow. V1 reward token is USDC.
- Confirm each prompt only after the wallet shows the contract you expect. Wait for the receipt
  before the next step. The app must not mark a step done while the transaction is still pending.
- Success: `/dashboard` lists the new vault, and the mandate page `/mandates/[id]` shows an active
  mandate. Check the vault address on Blockscout if you want the on-chain owner.
- Failure: a revert leaves the step in an error state. Read the wallet message. Typical causes are
  no USDC, no WETH, the range not aligned to 60, or the wrong network.

### D3. Keeper marketplace

Switch the browser profile or account to a keeper. Alpha and Beta are already funded with ETH, but
they are **not** registered on the V1 registry, and the V1 stake token is the V1 reward token
(USDC). A keeper needs USDC before Register will succeed.

- Route: `/keepers`.
- The page reads the V1 keeper registry `0x05bc92B1d0ed23f33b93E298152Ac75E5EEC2139`.
- Register with a small USDC stake, then confirm the page says the wallet is eligible.
- Route: `/keepers/propose/[mandateId]` once the LP has a mandate and a round is open.
- If no round is open, the trigger has not been met. Moving the USDC/WETH price on Base Sepolia is
  a real swap and costs funds. Do not do it just to watch a button. The contract tests already cover
  trigger, selection and execution. On testnet, open a round only when the UI says the trigger is met.
- Submit one proposal from Alpha's profile and another from Beta's profile.
- To see a rejection, submit a range that breaks the mandate (wrong tick spacing, or a width outside
  the mandate). The coordinator stores it as rejected. The wallet may still confirm a successful
  transaction; "success" here means the rejection was recorded, not that the plan was accepted.
- Finalize from the keeper page or `/rounds/[id]` when the window allows it.
- The selected keeper's wallet executes. Check the receipt. Then return to the LP dashboard and
  confirm the new range.
- `/history` shows the round after the indexer has ingested it. Until then, the round page is the
  on-chain view.

`npm run keepers` will not send these transactions. You send them from the browser wallet.

## Part E — V2 walkthrough

Wallet: the LP account `0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46`, or any other account that holds
RXUSD, RXETH and ETH. Do not reuse a closed portfolio.

### E1. Create a portfolio

- Route: `/portfolios/new`.
- The header states that the pair is RXUSD/RXETH.
- Select both supported pools (fee 500 spacing 10, and fee 3000 spacing 60). They share RXUSD/RXETH.
- Set two ranges aligned to each pool's tick spacing. Spacing 10 accepts multiples of 10. Spacing 60
  accepts multiples of 60.
- Leave the default equal weights unless you are testing a bad weight on purpose. Weights must sum
  to 10,000 bps.
- Set risk limits wider than the amounts you will deposit. A tight limit is a useful failure test
  later, not the first successful run.
- The page sends, in order: create portfolio, approve RXUSD and RXETH, deposit and mint each
  position, approve RXUSD and fund escrow. Confirm every receipt.
- Success: the app navigates to `/portfolios/[portfolioId]`. Status is Active. Positions show
  liquidity. Escrow is greater than zero.
- Copy the portfolio id from the URL. You will need it for the keeper profile.

### E2. Keeper competition

Switch to a keeper profile.

- Route: `/keepers/portfolios`.
- The page checks the V2 registry, not the V1 one. Alpha and Beta should show eligible. Gamma should
  not, until you mint RXUSD to Gamma and click **Register** with at least `0.01` RXUSD.
- Open `/keepers/portfolios/[portfolioId]`.
- Build a plan that includes every position. A missing leg, a duplicate slot, or a hash from an
  edited plan is rejected by the contract.
- Submit from Alpha. Switch profiles and submit a different valid plan from Beta.
- Submit one invalid plan (for example a reward larger than the escrow, or a tick that is not on
  the pool spacing). The transaction can succeed while the proposal status is Rejected.
- Compare the score breakdown on the page. Lower score wins.
- Finalize when the round allows it. Execute from the **selected** keeper's wallet. Another wallet
  should revert.
- Success, back on the LP portfolio page: every position's range matches the winning plan, the round
  is Executed, and the keeper's reputation moved. The indexer shows the execution after it catches up.
- A failed atomic execution reverts the whole transaction. Positions stay as they were and the
  keeper is not paid. You can see that most safely in the Foundry tests named in Part I. Do not
  drain the new escrow trying to force the last-leg failure on testnet.

### E3. LP safety

Stay on `/portfolios/[portfolioId]` as the owner.

- Pause. Status becomes Paused. A keeper proposal should fail while it stays paused.
- Resume. Status returns to Active.
- Emergency exit is offered while status is Active or Paused, including when a round is open.
  Exit closes the portfolio. It does not pay a keeper for an open round.
- After exit, withdraw as the owner. A second wallet should not see the owner buttons, and a direct
  call from that wallet should revert.
- A keeper wallet cannot withdraw LP principal. The vault owner is the LP.

Closed portfolios from the earlier demo (`0xdC4faDDfE8d14a0b9B1Cd9deF1Cad59373d965DC` and
`0xf9934df049c3d6DBBdE21b613d9D02D20BEECD66`) should show Closed and should not offer a new
execution. Round 12 on the second vault was already executed. Remaining escrow is not a new budget.

## Part F — Two-account testing

Use two browser profiles.

| Action | Connected wallet |
| --- | --- |
| Create mandate, deposit, fund V1 escrow, pause, exit, withdraw | LP |
| Register and stake on `/keepers`, propose, finalize, execute a V1 round | Keeper (Alpha, then Beta in the other profile) |
| Create portfolio, set risk, fund V2 escrow, pause, exit, withdraw | LP |
| Register on `/keepers/portfolios`, propose, execute the selected V2 plan | Keeper |

Do not import a keeper private key into the LP browser profile. The app does not display keys.
If you need a keeper account in the browser, export it from your own password manager. This guide
will not repeat a seed phrase.

The dry-run agents in the terminal are observers. They do not replace the browser transactions.

## Part G — Troubleshooting

| What you see | What to do |
| --- | --- |
| Wrong network | Switch the wallet to Base Sepolia, chain id 84532. Reload. |
| Wallet disconnected | Connect again. Drafts are stored per account and chain. |
| Insufficient ETH | Fund that address from a Base Sepolia faucet. Do not use the deployer key from the app. |
| Insufficient RXUSD or RXETH | `mint` on the demo token to your own address. See Part C. |
| Insufficient USDC or WETH | Faucet for USDC. `deposit()` on WETH. V1 cannot use RXUSD. |
| Insufficient allowance | Repeat the approve step. The spender is the vault, Permit2, the escrow, or the keeper registry named on the form. |
| Transaction reverted | Read the wallet error. Do not click the next step. A revert is not a success. |
| Pending transaction | Wait for the receipt or speed it up in the wallet. Do not start a second copy of the same action. |
| Stale indexer | Read `.data/base-sepolia-v2-indexer-health.json`. If the age is large, the indexer process has stalled. Restart it with `npm run indexer`. Do not delete the state file. |
| Missing portfolio | The index has not reached block `65,600,482` yet, or you created a new one and the indexer is behind the head. The portfolio URL still works from chain reads. |
| No active round | The trigger is not met, or the previous round is finished. Closed portfolios do not open new rounds. |
| Keeper ineligible | V1 and V2 registries are different. Stake on the page you are using. Minimum V2 stake is 0.01 RXUSD. |
| Insufficient escrow | Fund escrow from the LP wallet before finalize. A closed portfolio's leftover balance is not available. |
| Proposal rejected | The plan broke a mandate rule. Fix the ticks, weights, reward, or hash and submit a new proposal. |
| Execution failed | Only the selected keeper can execute, and only before the deadline. A revert pays nothing and does not move positions. |
| Frontend not updating | Hard reload. Confirm `npm run web` is the process you started, on port 3000. |
| RPC errors | The public endpoint limits `eth_getLogs` to 200 blocks. The indexer already uses that chunk size. Retry. Do not paste a private RPC into `NEXT_PUBLIC_RPC_URL`. |

## Part H — Stop and restart

Stop a service with Ctrl+C in its terminal. That does not reset the deployment or the indexer snapshot.

Restart with the same command:

```bash
npm run indexer
npm run api
npm run keepers
npm run web
```

Safe to repeat: starting any of the four processes, connecting a wallet, reading pages.

Do not repeat: a successful deposit, a successful escrow deposit, a successful execution, or a
successful exit. Doing them twice spends funds or reverts. Do not delete
`.data/base-sepolia-v2-indexer-state.json`. Do not run a deploy script. Do not run anything that
rewrites `.env`.

`KEEPER_SUBMIT=1` is refused by `npm run keepers` on purpose.

## Part I — Testing checklist

Status as of 2026-12-02. "Ready" means you can do it in the browser. It does not mean it was already
clicked through with a wallet. No browser wallet was connected during setup.

### Automated

Re-run these yourself if you want a fresh log. The handoff that introduced this guide records the
counts from that session. Do not treat a box here as a new run.

- [ ] Foundry default profile, including fuzz and invariant tests — `npm run contracts:test`
- [ ] Foundry via-IR profile — `npm run contracts:test:ir`
- [ ] TypeScript — `npm run typecheck`
- [ ] Backend and indexer tests — `npm run test:backend` and `npm test --workspace backend/indexer`
- [ ] Keeper tests — `npm test --workspace backend/keepers`
- [ ] Frontend tests — `npm run test:web`
- [ ] ABI check — `npm run verify:abis`
- [ ] Production build — `npm run build:web`

### Base Sepolia, read from chain during setup

- [x] Chain id 84532
- [x] Bytecode at the V1 and V2 addresses in Part A
- [x] RXUSD and RXETH symbols and 18 decimals
- [x] USDC 6 decimals and WETH 18 decimals
- [x] Alpha and Beta eligible on the V2 keeper registry
- [x] Gamma not registered
- [x] No designated wallet registered on the V1 keeper registry
- [x] LP wallet holds RXUSD, RXETH and ETH
- [x] No designated wallet holds USDC or WETH
- [x] Indexer snapshot resumes (it had not yet reached the old portfolio events at the start of the run)

### Ready for you in the browser

- [ ] Connect LP wallet on Base Sepolia
- [ ] V1 mandate create, approve, deposit, mint, fund escrow
- [ ] V1 keeper register, propose, reject an invalid proposal, finalize, execute
- [ ] V2 portfolio create across both pools, risk limits, deposit, fund escrow
- [ ] V2 proposals from two keepers, one invalid plan, finalize, execute
- [ ] Pause, resume, emergency exit, withdraw
- [ ] Stranger wallet cannot exit or withdraw
- [ ] Keeper wallet cannot take LP principal

### Blocked until you add funds or a wallet

- [ ] V1 deposit and V1 keeper stake — blocked on USDC and WETH. LP and keepers had zero of both.
- [ ] Gamma on V2 — blocked until Gamma mints RXUSD and registers. Gas ETH is already there.
- [ ] A new execution on the old closed portfolios — do not attempt. Create a new portfolio.

### Failure cases covered by Foundry, not by a testnet transfer

These are unsafe or expensive to force on Base Sepolia. The suite is the evidence:

- Invalid pool, wrong tick spacing, wrong token pair
- Stale proposal, bad plan hash, under-declared capital, reward above the cap
- Insufficient escrow, unauthorized execution, expired round
- Final-leg revert: the batch reverts, positions stay put, the keeper is not paid
- Exit during an open round, exit while paused, withdraw only after Closed, non-owner exit

Search the contract tests for `ExitAllDuringOpenRound`, `ExitAllWhilePausedDuringOpenRound`, and the
portfolio coordinator revert tests if you want the exact names.
