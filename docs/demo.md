# Demo

This guide lets a judge test RebalanceX without help, and lets you record a six-minute
demonstration. It uses the live Base Sepolia deployment. Every route, button, value and limit below
was checked against the frontend, the contracts, the deployment manifests and the chain on
**2026-12-03**.

Live site: [https://rebalance-x-uniswap.vercel.app](https://rebalance-x-uniswap.vercel.app)

Base Sepolia chain id `84532`. RXUSD and RXETH are demo tokens with **no monetary value**. RXUSD
is not USDC, and RXETH is not WETH.

## Read this before you record

The five portfolios owned by the recorded demo wallet are all **Closed** today. There is **no open
round** on the deployment, so you cannot submit or execute a new proposal live until a round opens.
Do not show a closed portfolio as active.

- The recorded portfolio is `0xde7be17bf31df71faf848f7c30024302509ff63bdec0ee6248eda5caa5d5b016`.
  Its vault is `0xf9934df049c3d6DBBdE21b613d9D02D20BEECD66`, status **Closed**, with two positions
  at ticks `-600 … 600`.
- Round **12** is **Executed**. It is the correct evidence for selection, execution and reward.
- A new portfolio is **Active** after creation and has no open round until the pool price leaves one
  of its positions. The two RXUSD/RXETH pools are both at tick `0` today, and a new range is centred
  around that tick, so a new round does not open immediately.

That means the reliable recording is:

1. A real two-position portfolio created **before** recording.
2. A live keeper registration during the recording.
3. The stored round 12 for competition, selection, execution and reward, clearly labelled as
   on-chain evidence, not a new transaction.

Creating a fresh portfolio in the recording is possible, but the approvals and deposits take several
wallet confirmations and do not fit in six minutes. Follow Scenario 2 or 3 before recording.

## The three roles

| Role | What it actually does | Wallet |
| --- | --- | --- |
| **Liquidity provider (LP)** | Supplies both pool tokens, writes the mandate (the rules), owns the vault, and can pause, resume, exit and withdraw. | The LP wallet owns the vault. Only this wallet signs owner actions. |
| **Keeper** | An independent wallet that stakes, proposes a new range or a complete plan, and executes only if selected. It never receives the position NFT and cannot withdraw LP funds. | A separate wallet. Never use the LP wallet as the keeper. |
| **Visitor / "investor"** | Can read every public page and connect a wallet to view its own vaults. There is **no pooled investment account, no deposit into someone else's vault, no share token and no separate login**. The `/invest` page says this explicitly. | No role wallet is required. A visitor who wants a position becomes an LP. |

Switch wallets with the wallet's own account picker, or use a separate browser profile for the
keeper. Do not import the LP key into the keeper wallet, and do not share one seed phrase between
roles.

Custody in one sentence: **the LP owns the vault, the vault owns the Uniswap position NFT, and the
coordinator may only move liquidity inside an approved round.**

## 1. Test tokens

You need Base Sepolia ETH for gas and the pool tokens for the scenario you choose.

### Add Base Sepolia to MetaMask

1. Open MetaMask → **Networks** → **Add network** → **Add a network manually**.
2. Enter:

| Field | Value |
| --- | --- |
| Network name | Base Sepolia |
| RPC URL | `https://sepolia.base.org` |
| Chain ID | `84532` |
| Currency symbol | ETH |
| Block explorer | `https://sepolia.basescan.org` |

3. Save and switch to Base Sepolia. The site network indicator must not say **Wrong network**.

### Get test ETH

1. Open the [Coinbase Developer Platform faucet](https://portal.cdp.coinbase.com/onchain-tools/faucet).
2. Select **Base Sepolia** and claim ETH to the wallet you will use.
3. Keep about `0.005` ETH. Each transaction is cheap, but approvals, creation, keeper registration
   and exit all cost gas.

### Mint RXUSD and RXETH on the website

The website has a **Get test tokens** section on `/`, `/dashboard`, `/mandates/new`,
`/portfolios/new` and `/dashboard`. Its anchor is `#get-test-tokens`.

1. Connect the wallet that will hold the tokens.
2. Find the RXUSD card, address `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58`, 18 decimals.
3. Click **Mint 100 RXUSD to my wallet** and confirm. The button calls the token's public `mint`
   from your wallet. It does not use a server key.
4. Find the RXETH card, address `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A`, 18 decimals.
5. Click **Mint 100 RXETH to my wallet** and confirm.
6. Click **Add RXUSD to wallet** and **Add RXETH to wallet**, or **Add demo tokens to wallet**.
   Importing only makes the token visible. It does not mint or transfer anything.
7. Click **Refresh balances** and compare the site's `balanceOf` reading with the wallet.

The site reads balances with `balanceOf`. A token can exist in the wallet before the wallet's asset
list displays it. A row named `RXUSDC` is a different contract and can show zero.

### USDC and WETH for the single-position scenario

The single-position pool is USDC/WETH, not RXUSD/RXETH.

- **USDC**: [Circle faucet](https://faucet.circle.com), choose **USDC** and **Base Sepolia**.
  Address `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, 6 decimals.
- **WETH**: send a small amount of Base Sepolia ETH to the WETH contract
  `0x4200000000000000000000000000000000000006`. That wraps ETH 1:1. Keep ETH for gas.
  WETH has 18 decimals.

These are official Base Sepolia test tokens. They have no value.

### Recommended balances

| Scenario | Hold in the LP wallet | Hold in the keeper wallet |
| --- | --- | --- |
| Single position, Scenario 2 | `32 USDC`, `0.012 WETH`, `0.005 ETH` | `0.02 WETH`, `0.005 ETH` for the single-position registry |
| Two-position portfolio, Scenario 3 | `100 RXUSD`, `100 RXETH`, `0.005 ETH` (about 35.6 RXUSD and 30.6 RXETH are used) | `0.02 RXUSD`, `0.005 ETH` for the portfolio keeper registry |
| Recording | Use the portfolio row above | `0.02 RXUSD`, `0.005 ETH` |

The keeper registries both have a minimum stake of `0.01` of their stake token. The portfolio
registry stakes **RXUSD**. The single-position registry stakes **WETH**, not USDC. Use the portfolio
keeper page in this guide; see the limitation in §8.

### Token facts

| Token | Address | Decimals | Use |
| --- | --- | --- | --- |
| RXUSD | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` | 18 | Portfolio collateral, rewards, escrow, portfolio keeper stake |
| RXETH | `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` | 18 | Second portfolio token |
| USDC | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | 6 | Single-position token 0, single-position reward and escrow |
| WETH | `0x4200000000000000000000000000000000000006` | 18 | Single-position token 1, single-position keeper stake |

Check any balance on the explorer:
`https://sepolia.basescan.org/token/<token>?a=<wallet>`.

## 2. Scenario 1 — First-time LP setup

**Objective:** a judge sees the wallet, network, tokens and the LP dashboard without creating
anything.

**Prerequisites:** a wallet with Base Sepolia ETH. No pool tokens are needed to read the pages.

**Starting page:** `https://rebalance-x-uniswap.vercel.app/`

**Wallet:** the future LP wallet. Nothing is signed in this scenario.

**Exact actions:**

1. Open the live site.
2. Click **Connect wallet** in the header.
3. Choose MetaMask (or the injected wallet) and approve the connection.
4. If the network indicator says **Wrong network**, open the wallet menu or use the network warning,
   choose **Switch to Base Sepolia**, and confirm.
5. Read the address shown in the header. It must match the wallet.
6. Open **Get test tokens** and compare the ETH, RXUSD and RXETH balances with the wallet.
7. Click **Learn** and read one definition, for example **Mandate** or **Tick**.
8. Click **Invest** and read why there is no pooled investment account.
9. Open **Dashboard**. With no vault yet, it says **No vault for this wallet yet**.

**Expected result:** the header shows the connected address and no network warning. The dashboard
does not invent a vault. The token section reads balances on Base Sepolia.

**On-chain verification:** the wallet's ETH balance on
`https://sepolia.basescan.org/address/<wallet>` and its token balances with the explorer links above.

**Reset/reuse:** no transaction, so nothing to reset. Keep this wallet for Scenario 2 or 3.

## 3. Scenario 2 — One managed position

**Objective:** show a real position: deposit two tokens, write the rules, mint the position to a
vault, and fund the keeper reward separately.

This creates a transaction, and it uses test funds.

**Prerequisites:** `32 USDC`, `0.012 WETH` and `0.005 ETH` in the LP wallet. Create the position at
the current tick; the page aligns the range to the pool's tick spacing.

**Starting page:** `/mandates/new`.

**Wallet:** the LP wallet. Not the keeper wallet.

**Exact values:**

| Field (label on the page) | Value | What it means |
| --- | --- | --- |
| Supported Uniswap v4 pool | USDC/WETH · 0.30 % · spacing 60 | The only supported single-position pool. If only one option appears, it is already selected. |
| Initial USDC | `25` | USDC deposited into the vault. |
| Initial WETH | `0.01` | WETH deposited into the same vault. |
| Target range width | `1200` | The first band is 1,200 tick steps wide. |
| Minimum range width | `600` | A keeper may not propose narrower than 600. |
| Maximum range width | `2400` | A keeper may not propose wider than 2,400. |
| How far the band may sit from the price | `300` | The band's centre may be at most 300 ticks from the reference tick. |
| How close to the edge before a round can open | `120` | The round trigger starts when the price is within 120 ticks of an edge or outside the band. |
| Maximum price movement before execution | `60` | If the tick moves more than 60 after submission, the proposal is stale. |
| Price-move protection (%) | `1` | 100 basis points of slippage protection. |
| Price must sit inside the range | Not required | A plan does not have to contain the current price. |
| Maximum keeper reward | `1` | At most 1 USDC per successful move. |
| Reward escrow amount | `5` | 5 USDC is set aside to pay keepers. Escrow must cover the cap. |
| Wait after a successful move | `3600` | One hour between successful moves. |
| Time keepers have to submit | `1800` | 30-minute proposal window. |
| Range-width importance | `25` | 25 % of the score. |
| Price-centre importance | `25` | 25 % of the score. |
| Cheaper-keeper importance | `50` | 50 % of the score. The three percentages add to 100 %. |

At the current tick `334,380` the page builds the range `333,780 … 334,980`, which is exactly 1,200
wide and aligned to spacing 60. If the tick has moved when you open the page, use the range the page
shows; it is computed from the live tick, and `T − 600 … T + 600` for reference tick `T`.

These values pass the contract checks: minimum ≤ target ≤ maximum, width is aligned, the weight
total is 1,000,000 with each weight below 800,000, slippage is at most 10,000 bps, both amounts are
positive, and escrow `5` covers the `1` cap. The wallet needs about `24.98 USDC`, `0.0083 WETH`, plus
a 2 % mint buffer, so `32 USDC` and `0.012 WETH` are enough.

**Exact actions:**

1. Open `/mandates/new`.
2. If a draft id is shown as **not yet created**, click **Prepare a draft**.
3. Select the USDC/WETH pool if it is not selected.
4. Enter the two token amounts and every value in the table.
5. Click **Confirm vault & initial position**.
6. Confirm the transactions in order: create the vault, approve USDC, approve WETH, deposit and mint,
   then fund escrow. Wait for each receipt. A pending transaction is not done.
7. The success card shows the vault address, the PositionManager token id and the mandate id.
8. Open **Position details** or `/positions/<vault>`.

**Expected result:** the success card says the vault was created and the position minted. The
dashboard lists the vault under **Your vaults**. The mandate page shows the range, the limits and the
escrow. No keeper has acted yet.

**On-chain verification:**

- `PositionVaultFactory` `0x83c0d423c623F676770D0539acC69e49A2a64ab9`:
  `isRegisteredVault(vault)` and `vaultOf(mandateId)`.
- `PositionVault` `vault`: `owner()`, `mandateId()`, `positionTokenId()`, `tickLower()`,
  `tickUpper()`, `liquidity()`, `status()`.
- `MandateRegistry` `0x69d998618c7AEA1224C4bc5898519613c86EE42d`: `getMandate(mandateId)`.
- `RewardEscrow` `0x8dCf0b82b61fa6A2D9CDDFb5efC8603367367427`: `escrowOf(mandateId)`.
- The explorer shows the same addresses. Use the **Read contract** tab on Blockscout.

**Reset/reuse:** this does not need redeployment. Another LP can create another vault with a new
draft. To close this one, use Scenario 6: pause, exit and withdraw. Do not create many test vaults
unless you need them.

## 4. Scenario 3 — A two-position portfolio

**Objective:** show one vault holding two positions in the same token pair, with allocation targets,
risk caps, scoring preferences, a reward cap and a cooldown.

This creates a transaction and needs funded tokens.

**Prerequisites:** `100 RXUSD` and `100 RXETH` in the LP wallet, plus `0.005 ETH`. The exact deposit
is about `35.6 RXUSD` and `30.6 RXETH`, including the mint buffer and the 5 RXUSD escrow.

**Starting page:** `/portfolios/new`.

**Wallet:** the LP wallet. A keeper wallet cannot create the LP's portfolio.

**Exact actions and values:**

1. Open `/portfolios/new`.
2. Click **Load example 5**. It fills every field; it does not sign.
3. Check the two selected pools. If they are not selected, click **Add position** on:
   - `RXUSD / RXETH 0.05 % · spacing 10`
   - `RXUSD / RXETH 0.30 % · spacing 60`
4. Check the values below.

| Field (label on the page) | Value | What it means |
| --- | --- | --- |
| Pool 1 | RXUSD/RXETH 0.05 % (spacing 10) | First position's pool. |
| Position 1 RXUSD | `20` | RXUSD deposited for position 1. |
| Position 1 RXETH | `20` | RXETH deposited for position 1. |
| Position 1 band width | `600` | 600 pool steps. At tick 0 it is `-300 … 300`. |
| Position 1 share | `60` | 60 % of the portfolio target. |
| Pool 2 | RXUSD/RXETH 0.30 % (spacing 60) | Second position's pool. |
| Position 2 RXUSD | `10` | RXUSD deposited for position 2. |
| Position 2 RXETH | `10` | RXETH deposited for position 2. |
| Position 2 band width | `600` | 600 pool steps. At tick 0 it is `-300 … 300`. |
| Position 2 share | `40` | 40 % of the portfolio target. |
| Derive caps from these positions | On | The page sets token caps from the worst case of these positions. |
| How far a plan may change the mix (%) | `5` | A position targeted at 60 % may be proposed between 55 % and 65 %. |
| Largest reshuffle in one plan (%) | `50` | One plan may move at most half of the portfolio. |
| Preferred band width | `600` | The target width used in the score. |
| Band width that scores worse | `2400` | Wider bands lose points; this is not a rejection limit. |
| How far a band may sit from the price | `600` | A plan further than this from the reference tick is rejected. |
| Wait after a successful plan (s) | `300` | Five minutes between successful plans. |
| Proposal window (s) | `3600` | One hour for keepers to submit. |
| Execution window (s) | `7200` | Two hours to execute after the round opens. |
| Maximum keeper reward | `1` | At most 1 RXUSD per execution. |
| Escrow funding | `5` | 5 RXUSD set aside for keeper rewards. |
| Allocation importance | `20` | 20 % of the score. |
| Width importance | `20` | 20 % of the score. |
| Centre importance | `20` | 20 % of the score. |
| Reward importance | `20` | 20 % of the score. |
| Budget importance | `20` | 20 % of the score. |

The five scoring weights add to exactly 100 %, and none is above 50 %. The two shares add to 100 %.
Both widths are multiples of their pool's spacing. Execution window ≥ proposal window. Escrow ≥
reward cap. These are the validations the contracts and pages apply.

With the live tick at `0`, both positions are `-300 … 300`. The wallet needs about `30.57 RXUSD` and
`30.57 RXETH` for the mints plus `5 RXUSD` escrow. If the tick has moved, the page shows the aligned
range and the exact buffer amounts.

5. Click **Create portfolio & mint positions**.
6. Confirm the ordered transactions: create portfolio, approve RXUSD, approve RXETH, deposit, add both
   positions, create the mandate, fund escrow. Wait for every receipt.
7. The success card shows the portfolio id, vault id and mandate id.
8. Click **Open portfolio dashboard**, or open `/portfolios/<portfolioId>`.

**Expected result:** the portfolio page shows **Active**, two positions, target shares `60 %` and
`40 %`, ranges `-300 … 300` (if the tick is still 0), escrow `5 RXUSD`, and the mandate's limits.
The dashboard lists the new portfolio. There is no open round yet unless the price has left a band.

**On-chain verification:**

- `PortfolioRegistry` `0x39590C1F8fC9e9B956795D98B686f3a78B1F6689`:
  `portfolioView(portfolioId)` shows `Active` (status `1`) and two positions.
- `PortfolioVault` (the vault in that view): `positions()` returns both token ids and ranges,
  `allocation()` returns `[6000, 4000]`, `riskBudget()` returns the caps.
- `PortfolioMandateRegistry` `0x402634a002405f8aCbA024fCF9bFBb33C92abDBb`:
  `mandateOf(portfolioId)` shows the windows, scoring and reward cap.
- `PortfolioRewardEscrow` `0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83`:
  `escrowOf(portfolioId)` is `5000000000000000000` (5 RXUSD).

**Reset/reuse:** a portfolio is a new object. To run the scenario again, use Scenario 6 to exit and
withdraw the old one, then create a new portfolio with a new draft. Do not redeploy the contracts.

## 5. Scenario 4 — Keeper competition

**Objective:** two independent keepers stake, submit plans for the same round, and the coordinator
selects the lower score. The winner alone may execute.

**Prerequisites:** a **separate keeper wallet** with `0.02 RXUSD` and `0.005 ETH`, plus a target
portfolio. Use the portfolio from Scenario 3. The keeper must not be the LP wallet.

**Starting page:** `/keepers/portfolios/<portfolioId>`.

**Wallet:** keeper A. Later use keeper B in a separate browser profile or wallet account.

### A. Register the keeper

1. Open `/keepers/portfolios/<portfolioId>`.
2. Connect the keeper wallet and confirm Base Sepolia.
3. In **Register as a keeper**, enter `0.02` as the **Stake amount**.
4. Click **Approve & register**. Confirm the RXUSD approval, then the registration.
5. Wait for the confirmation. The panel shows **Registered** and **Eligible yes**, with `0.02 RXUSD`
   staked.

The portfolio registry's minimum is `0.01 RXUSD`; `0.02` is enough. Registration is permissionless,
but a keeper can register only once. The registry rejects a second registration from the same
address.

### B. Submit competing plans

A round exists only when a position is outside its band. The **Open round** button is permissionless,
but it reverts with **TriggerNotMet** while every position is inside its band. Today there is no open
round, so this section has two paths:

**If an open round exists:** the page shows **Submit a complete plan** and one edited leg per slot,
pre-filled from the live positions and the mandate. Use these exact values after checking them:

| Field | Slot 0 | Slot 1 |
| --- | --- | --- |
| Lower price step | `-300` | `-300` |
| Upper price step | `300` | `300` |
| Share of the portfolio (%) | `60` | `40` |
| Liquidity | `1000000000000000000` | `1000000000000000000` |
| Declared 0 | `1000000000000000000` | `1000000000000000000` |
| Declared 1 | `1000000000000000000` | `1000000000000000000` |
| Requested reward | `0.5` RXUSD | |

If the page shows a different reference tick, use the page's aligned values: width 600 around that
tick. Do not type a range that is not aligned to the pool's spacing.

1. Click **Validate & submit plan**. The page hashes and validates the plan before the wallet opens,
   so a rejected plan costs no gas.
2. Connect keeper B (separate wallet), register with `0.02` if needed, and submit a **cheaper** plan:
   the same ranges and shares, but **Requested reward** `0.25` RXUSD. A cheaper request scores better
   when the reward weight is 20 %.
3. Open **/rounds/<roundId>** and compare the rows.

**Selection rules in plain language:** every plan is first checked against the mandate. The plan must
cover every slot, every share must add to 100 %, the ranges must be aligned and inside the width
limits, the centre must be within the centre limit, the reward must not exceed the cap, and the
requested amounts must be inside the token budget. Then the coordinator computes five penalties from
0 to 1: allocation, width, centre, reward and budget. Each is multiplied by its weight (all five add
to 100 %) and summed. **The lowest score wins.** A tie breaks on the lower reward, then the earlier
submission, then the keeper address. A rejected plan is stored as **Rejected** and is never scored.

**If no open round exists (today):** open `/rounds/12`. It is the stored evidence of the recorded
public run. It shows three proposals:

| Proposal | Keeper | Range | Requested reward | Score | Stored status |
| --- | --- | --- | --- | --- | --- |
| 22 | Keeper Beta `0x54E8…b8c3` | `-1200 … 1200` | 0.2 RXUSD | — | Rejected |
| 23 | Keeper Beta `0x54E8…b8c3` | `-1200 … 1200` | 0.2 RXUSD | 0.131666… | Submitted |
| 24 | Keeper Alpha `0x2832…E72C` | `-600 … 600` | 0.1 RXUSD | 0.006666… | Executed |

Proposal 24 won because it is narrower, centred and cheaper. Say clearly: **this is on-chain
evidence from round 12, not a new submission.**

**On-chain verification:** `PortfolioCoordinator.getRound(12)`,
`PortfolioCoordinator.getRoundProposals(12)`, and `getProposal(12, 24)`. The winner is
`selectedProposalId = 24`, the round status is `Executed` (`3`), and the keeper is
`0x2832C4cc4d7D09D92cad52fb986eF777A9aCE72C`.

**Reset/reuse:** a registered keeper cannot register again; use a fresh wallet for another keeper. A
selection can be executed only by the selected keeper. Do not redeploy to repeat the demonstration;
create a new portfolio instead.

## 6. Scenario 5 — Execution, reward and verification

**Objective:** show what a successful execution changes: the selected keeper executes, the vault
moves liquidity, escrow pays once, and the history records it. Show the exact stored result.

**Prerequisites:** a live round that has been finalised and selected. Today the reliable evidence is
round 12; do not submit a new transaction in this scenario if no round is open.

**Starting page:** `/rounds/12`, then `/portfolios/<portfolioId>` and `/positions/<vault>`.

**Wallet:** the selected keeper for a live execution. For the historical evidence, any wallet can
read.

**Exact actions (live, only if a selected round exists):**

1. Open `/keepers/portfolios/<portfolioId>`.
2. Connect the selected keeper wallet. Other wallets see no execute button.
3. Click **Execute portfolio plan** and confirm.
4. Wait for the receipt and the refreshed **Execution progress** panel.
5. Open the portfolio page and the vault page.

**Exact actions (historical evidence, today):**

1. Open `/rounds/12`.
2. Point to **Winning proposal 24**, keeper `0x2832…E72C`, range `-600 … 600`, reward `0.1 RXUSD`,
   score `0.006666…`, status **Executed**.
3. Open the recorded portfolio
   `/portfolios/0xde7be17bf31df71faf848f7c30024302509ff63bdec0ee6248eda5caa5d5b016`.
4. Show **Round 12**, **Executed**, the two positions at `-600 … 600`, token ids `34506` and
   `34507`, liquidity `1e18` each, and status **Closed**.
5. Show the escrow balance `0.9 RXUSD` (1 funded, 0.1 paid once).
6. Open the execution transaction:
   `https://sepolia.basescan.org/tx/0x29aa99766f28a70bf5bcf1c549e6e8b3a9406db1bf58ee36c81cf8b605a7f25a`.
7. Open the finalisation transaction:
   `https://sepolia.basescan.org/tx/0xc6d2521c7c6e80aaf91b8de0fa6c4c9c7cc3d511768115e6ff16f61927f1ec2d`.
8. In the execution transaction, show the hook's `LiquidityModificationAuthorized` events. One event
   per leg is the proof that the hook approved exactly the vault's liquidity change.

**Expected result:** a successful execution records the round as **Executed**, the plan as
**Executed**, pays the keeper from escrow exactly once, and moves the vault's range. A failed batch
moves no position and pays nothing. The portfolio in the recorded run is **Closed** after the
operator's final exit; do not show it as active.

**On-chain verification:** `getRound(12)` returns status `3`; `getProposal(12, 24)` returns status
`3`; `escrowOf(portfolio)` returns `900000000000000000`; the vault's `positions()` matches the plan;
`status()` is `4` (Closed). The transaction hashes above are public and do not require a wallet.

**Reset/reuse:** a closed portfolio cannot be executed again. Do not reuse round 12 for a new
execution. For another run, create a new portfolio and wait for a new round.

## 7. Scenario 6 — Safety controls

**Objective:** show that the LP remains in control and that a keeper cannot withdraw funds.

**Prerequisites:** an **Active** or **Paused** portfolio owned by the connected wallet. Create a new
one (Scenario 3) if all your existing portfolios are Closed.

**Starting page:** `/portfolios/<portfolioId>`.

**Wallet:** the LP owner. A keeper wallet can open the page but the owner buttons are disabled.

**Exact actions:**

1. Open the portfolio page.
2. Click **Pause management**. Confirm. The status becomes **Paused** and new rounds stop.
3. Click **Resume management**. Confirm. The status returns to **Active**.
4. Click **Exit all**, then **Yes, exit all**. This closes every position and sets the portfolio
   **Closed**. It does not transfer tokens out yet.
5. After the status is **Closed**, click **Withdraw** to return both currencies to the LP wallet.
6. Switch to the keeper wallet and reload the page. The pause, resume, exit and withdraw buttons are
   not available; only the owner can sign them.

**Expected result:** the LP can pause, resume and exit, even during an open round. Exit never needs
the coordinator. Withdraw returns the remaining balances only after the portfolio is closed. A keeper
cannot withdraw LP principal.

**On-chain verification:** `PortfolioVault.status()` changes `1 → 2 → 1 → 4`;
`withdraw` transfers the recorded balances to the owner. The owner check is `owner()` on the vault,
not a UI preference.

**Reset/reuse:** create a new portfolio to continue. Do not redeploy. The withdrawal may be partial if
a token balance was already moved; the page shows the actual amounts.

## 8. When a scenario cannot run today

| Situation | Why | Safe alternative |
| --- | --- | --- |
| No open round | Every recorded portfolio is **Closed**, and a new range starts inside the price. | Show `/rounds/12` as stored evidence, labelled historical. |
| You want a live execution | A round must be open, finalised and selected, and only the selected keeper may execute. | Create a new portfolio, wait for the price to leave a band, then follow Scenario 5. Do not force a swap. |
| Single-position keeper market | It is a separate registry with a **WETH** stake and its own rounds. | Use the portfolio keeper page for this guide; the single-position page is available but is not used in the recording. |
| History page is slow on first load | It reads `roundCount()` and `getRound()` from both coordinators. | Wait for the table; press Retry if the RPC fails. |
| A portfolio is closed | A closed portfolio cannot open a round or execute again. | Create a new portfolio; do not redeploy. |

## 9. Verification and limits

What was checked on 2026-12-03:

- The deployer owns five portfolios; every one returns status **Closed**. The recorded portfolio
  `0xde7b…b016` is closed, with two positions at `-600 … 600`, token ids `34506` and `34507`, and
  `0.9 RXUSD` escrow.
- `PortfolioCoordinator.activeRoundOf(recorded)` is `0`, and `isTriggerMet` is false. Round 12 is
  **Executed**; proposal 24 is **Executed**, proposal 23 is **Submitted**, proposal 22 is
  **Rejected**.
- Both portfolio pools are enabled, at tick `0` with fee `500/3000` and spacing `10/60`. The
  single-position pool is at tick `334380`.
- `PortfolioRegistry.maxPositions()` is `4`. Both keeper registries report `0.01` as the minimum
  stake; the portfolio registry's stake token is RXUSD, and the single-position registry's is WETH.
- The client checks for both examples pass `npm run test:web`: all five test scenarios satisfy the
  contract-shaped checks.
- The single-position deposit `25 USDC + 0.01 WETH` produces non-zero liquidity (`15,399,626,295`)
  at the current tick and range `333,780 … 334,980`; the two portfolio positions at `-300 … 300`
  each produce non-zero liquidity at tick `0`.

Not shown by this guide:

- No fee income, profit or yield claim. The score is not a forecast.
- No live keeper submission on a closed portfolio; round 12 is evidence from the recorded run.
- No hosted indexer or API on the live site; the history page reads the two coordinators
  directly and the transaction hash column stays empty.
- No audit; the contracts are unaudited testnet contracts.
- The recording and this guide use the portfolio keeper registry. The single-position market is a
  separate registry with a WETH stake and is not demonstrated here.
