# Try RebalanceX

This is the walkthrough for a first visit. It does not include terminal setup. If you are running
the app yourself, the local address is **http://localhost:3000**. There is no public deployment yet.
Operators use `docs/developer-operations.md`.

The demo is on **Base Sepolia** (chain id 84532). You need a browser wallet, Base Sepolia ETH for
gas, and the tokens named below. RebalanceX does not promise fees, profit, or that a rebalance will
succeed.

## A. Start here

Concentrated liquidity earns trading fees only while the pool price sits inside a price range.
Someone has to move that range when the price leaves it.

RebalanceX lets a liquidity provider (LP) write the rules, then lets independent keepers compete to
move the range inside those rules.

- **You, as an LP,** own a vault. The vault holds the Uniswap v4 position. You deposit the tokens and you can pause or exit.
- **A keeper** is a different wallet. It stakes, proposes a new range, and may execute if it wins. It never holds your position.
- **A mandate** is the rulebook: how wide a range may be, how far it may sit from the price, how much drift is allowed, how much a keeper may be paid, and how long to wait between moves.
- **A coordinator** scores proposals. Lower score wins. Ties break on a smaller reward, then an earlier submission, then the keeper address.
- **A hook** allows the liquidity change only for that vault's open execution.

A **portfolio** is the same idea for up to four positions that share one token pair. One plan updates all of them in one transaction. If any part fails, nothing is paid and no position changes.

On this demo:

- V1, a single position, uses the registered **USDC / WETH** pool. Those are Base Sepolia test tokens, not mainnet assets.
- V2, a portfolio, uses **RXUSD** and **RXETH**. Those names are test tokens. They are not USDC or WETH.
- Earlier demo portfolios are **Closed**. Do not try to run a new competition on them. Create a new mandate or portfolio.

RXUSD and RXETH can be minted by the wallet that needs them: call `mint` on the token, to your own address, with 18 decimals. USDC has to come from a Base Sepolia faucet you already trust. WETH can be wrapped by depositing Base Sepolia ETH into the WETH contract. This guide does not add a faucet link.

## B. First-time setup

1. Open the homepage.
2. Read **How it works**. The navigation is LP dashboard, New portfolio, Create mandate, Keepers, and History.
3. Click **Connect wallet** and approve the connection in the extension.
4. If a banner says the network is wrong, click **Switch network** and confirm Base Sepolia.
5. The wallet button shows the connected address. The banner disappears only when the chain id is 84532.
6. If the wallet drops, connect again. Drafts on the create pages are stored for that account and chain.
7. Creating a vault, approving a token, depositing, staking, proposing, finalizing, executing, pausing, and exiting each ask the wallet to confirm. Wait for the receipt. A pending transaction is not finished. A revert is not a success.

Use one browser profile for the LP and another for the keeper.

## C. LP walkthrough — one position

Go to **LP dashboard** (`/dashboard`).

What you see depends on the connected wallet:

- Not connected: the page tells you to connect. It does not invent a position.
- Connected, no vault: you have not created a mandate with this wallet. The next action is **Create your first mandate**.
- Connected, with vaults: each card is a vault you own. Open one to see the range, the mandate, and the owner actions.

A vault is the contract that holds the position NFT. A mandate is the rulebook attached to it.

### Create the mandate

Go to **Create mandate** (`/mandates/new`). The badge should say Base Sepolia.

1. **Pool.** Choose the supported USDC/WETH pool. The form shows the token symbols it read from the chain. If it shows RXUSD, stop: that pair belongs on New portfolio.
2. **Deposit amounts.** Enter a small amount of each token you actually hold. Both move into the vault.
3. **Range rules.** Target width is what keepers are scored toward. Minimum and maximum reject ranges outside that band. Centre deviation limits how far the middle of a range may sit from the round's reference price. Trigger buffer is how close the price must get to an edge before a round can open. Drift is how far the price may move before a proposal becomes too old to execute. Slippage is the protection on the token amounts, in basis points (100 = 1%). Tick containment, when required, means the live price must sit inside every proposal.
4. **Reward and timing.** The maximum keeper reward is paid from escrow, not from your position. Escrow must cover that cap before a round can open. Cooldown is the wait after a successful move. The proposal window is how long keepers may submit.
5. **Scoring weights.** Width, centre, and reward weights are parts per million and must sum to exactly 1,000,000. Each must be at most 800,000. A higher weight makes that part of the score matter more. Lower score wins.

The preview shows the initial range. If it says the widths are inconsistent, fix min, target, and max before you sign.

Then confirm the page's transactions in order: create the vault, approve the tokens, deposit and mint the position, approve and fund escrow. After the last receipt, return to the dashboard. The new vault should be listed. Open it.

What the contracts enforce: the pool must be registered, ticks must match the pool spacing, the mandate bounds apply to every later proposal, and only you can pause, resume, or exit.

What can go wrong: no USDC or WETH, a range not aligned to spacing 60, the wrong network, or a rejected approval. Read the wallet error, fix that step, and do not repeat a step that already has a receipt.

### After it exists

On the vault page you can see the current range and the mandate. **Pause** stops new keeper work. **Resume** allows it again. **Exit** closes the position and is owner-only. Keepers cannot withdraw your tokens.

A round appears only when the trigger is met. You do not have to push the market price just to see a button. History fills in after the indexer has seen the events.

## D. Portfolio walkthrough

Go to **New portfolio** (`/portfolios/new`).

A portfolio is one vault with up to **four** positions. Every position must use **RXUSD and RXETH**. You may pick the 0.05% pool and the 0.30% pool. You may not mix in another token pair. There is no swap between pairs and no dollar valuation.

1. Select at least two supported pools.
2. For each, set a tick width that matches that pool's spacing (multiples of 10, or of 60).
3. Set allocation weights in basis points. They are shares of this portfolio and must sum to 10,000.
4. Set per-position, per-pool, and portfolio caps in token units. A plan that needs more than the cap is rejected.
5. Set scoring, cooldown, and the proposal and execution windows. The execution window must be at least as long as the proposal window.
6. Confirm creation, token approvals, deposits, and escrow funding. Escrow is RXUSD. It is not reused from a closed portfolio.

Open `/portfolios/[id]` from the result. You should see Active, one NFT per position, and an escrow balance.

While you are the owner you can edit settings only when no round is locking them, pause, resume, and **exit even if a round is open**. Exit does not pay a keeper. After the portfolio is closed, withdraw as the owner. Another wallet should not see those buttons, and a direct call from that wallet reverts.

A keeper submits one plan that names every position. The coordinator scores it. The selected keeper executes one batch. If any leg fails, the whole transaction reverts: positions stay as they were, and the keeper is not paid.

## E. Keeper walkthrough

Switch to the keeper browser profile. Do not stay on the LP account.

### Single position

Go to **Keepers** (`/keepers`).

1. Connect the keeper wallet on Base Sepolia.
2. If it says you are not eligible, register and stake the V1 reward token. On this deployment that token is USDC, not RXUSD. The minimum is whatever the registry shows.
3. When an LP's mandate has an open round, it appears in the list. Open it.
4. Read the mandate limits on **Submit proposal** (`/keepers/propose/[mandateId]`).
5. Enter a lower tick and an upper tick on the pool spacing, inside the width and centre rules, and a reward at or below the cap.
6. Submit. If the mandate rejects the plan, the transaction can still confirm and the proposal status becomes Rejected. Fix the range and submit another.
7. After the proposal window, finalize the round from the round page (`/rounds/[id]`).
8. The selected keeper's wallet executes. Another wallet should revert.
9. The LP dashboard then shows the new range. The reward comes from escrow. Your stake is not the LP's liquidity.

There may be no open round. That is normal when the price has not reached the trigger. Do not treat an empty list as a broken app.

### Portfolio

Go to **Keepers** and open portfolio rounds (`/keepers/portfolios`), or use the link from the keeper page.

Stake at least **0.01 RXUSD** with **Register** on that page. Alpha and Beta in the prepared demo may already be eligible. Gamma is not, until it mints RXUSD and registers. V1 eligibility does not count here.

Open the new portfolio. Build a complete plan: every slot, ticks on the right spacing, weights, and a reward the escrow can pay. Submit from one keeper, then from a second profile. Submit one invalid plan on purpose and confirm it is rejected. Compare scores. Finalize. Execute from the selected wallet only.

Keepers do not guarantee a better range or a profit. They only compete inside the LP's rules.

## F. History and activity

Go to **History** (`/history`).

You see rounds the indexer has stored: opened, selected, executed, expired, or failed. Filter by mandate when the control is present.

- **Open** — keepers can still submit.
- **Selected** — one proposal won and is waiting for that keeper.
- **Executed** — the vault moved and the reward was paid.
- **Expired** — the execution window ended with no execution.
- **Failed** — execution did not complete. Positions should be unchanged.
- **Rejected** — that proposal broke the mandate. Other proposals in the round can still compete.
- **Cancelled** — the round was cancelled.
- **Paused / Closed** — those words describe the vault or portfolio, not a round.

A transaction hash links to the explorer when one is configured. The vault or portfolio page is the live position. History can be behind the chain. An empty history list does not mean you have no vault.

## G. One path a judge can follow

Prefer the portfolio path if the LP wallet already has RXUSD, RXETH, and ETH. Prefer the single-position path only after that wallet also has USDC and WETH.

1. Homepage. Read How it works.
2. Connect the **LP** wallet. Confirm Base Sepolia.
3. LP dashboard. Confirm this wallet's vault list.
4. New portfolio. Create a **new** portfolio on both RXUSD/RXETH pools. Do not reopen a closed one.
5. Review weights, token caps, and the reward cap. Confirm every receipt.
6. Open the new portfolio. Read the mandate limits and confirm you are the owner.
7. Switch to a **keeper** profile. Do not use the LP wallet.
8. Portfolio keeper page. Confirm eligibility, or register with 0.01 RXUSD.
9. Open the new portfolio. Submit a valid plan.
10. Switch to a second keeper and submit another valid plan. Optionally submit one invalid plan and see it rejected.
11. Finalize when the window allows.
12. Execute from the selected keeper only.
13. Back on the LP portfolio, confirm each position matches the winning plan and the escrow paid that keeper.
14. History. Find the round after the indexer has caught up. Until then, trust the portfolio page.

If no round is open, stop at step 6 and explain the trigger. Do not move the pool price unless you intend to spend testnet funds on a swap.

## H. Troubleshooting

| What you see | What to do |
| --- | --- |
| Wallet will not connect | Use an injected wallet. Reload. Disable other wallets that also inject. |
| Wrong network banner | Switch to Base Sepolia. Do not sign until the banner is gone. |
| Insufficient gas | Add Base Sepolia ETH to that wallet. |
| Missing RXUSD or RXETH | Mint to your own address on that test token. |
| Missing USDC or WETH | A faucet you trust for test USDC, and WETH `deposit()` for WETH. V1 will not take RXUSD. |
| Approval failed | Repeat that approve. Check the spender and the amount. |
| Pending | Wait for the receipt in the wallet. Do not send the same step again. |
| Reverted | Read the wallet message. The usual causes are the wrong network, an unaligned tick, an ineligible keeper, or a closed portfolio. |
| No vault | You are on the keeper wallet, or creation did not finish. Connect the LP wallet and finish the receipts. |
| No open round | The trigger is not met, or the portfolio is closed. Create a new one rather than reusing a closed demo. |
| Not eligible | Stake on the page you are using. V1 and V2 registries are different. |
| Proposal rejected | The plan broke a rule. Read the reason, edit the ticks or reward, and submit again. |
| Round expired | The selected keeper did not execute in time. No reward is paid for that round. |
| Portfolio execution failed | The batch reverted. Positions are unchanged and the keeper is not paid. |
| History empty or stale | The indexer has not reached the block yet. The portfolio page is still the live view. An operator has to keep the indexer running. That is not something the wallet can fix. |
