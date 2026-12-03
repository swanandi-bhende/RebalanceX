# Demo

A judge or new user can follow this walkthrough on the live site. It takes about 10 minutes, plus
wallet confirmations. Everything runs on Base Sepolia (chain id `84532`); test tokens have no
monetary value.

Live site: [https://rebalance-x-uniswap.vercel.app](https://rebalance-x-uniswap.vercel.app)

## What you are about to see

- An **LP** deposits tokens, writes rules (a *mandate*), and owns a *vault*.
- A **keeper** is a separate wallet that proposes a new range or a complete portfolio plan.
- The protocol filters and scores proposals, selects one, and the vault moves the position.
- The LP can pause, resume and exit at any time. Only the LP can withdraw.

The live site reads chain state directly. It does not host the indexer, the read API or the keeper
agents, so the history page and the portfolio discovery list stay empty there. Every portfolio page
still works from its URL, and every wallet action is real. For indexed lists, run the services on
your own machine; see [setup](setup.md).

## 1. Open the site and connect

1. Open the live site.
2. Choose the server for judges: **Connect wallet**. The page shows your short address.
3. If the header says **Wrong network**, use **Add or switch to Base Sepolia** and confirm in the
   wallet. The page checks chain id `84532`.
4. Keep at least `0.02` ETH in that wallet for gas.

## 2. Get test tokens

1. Open **Get test tokens**.
2. Use the Base Sepolia ETH faucet link for gas.
3. For a **single-position** demo you need USDC and WETH:
   - USDC from the [Circle faucet](https://faucet.circle.com) (Base Sepolia), address
     `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, 6 decimals.
   - WETH by calling `deposit()` on `0x4200000000000000000000000000000000000006` with a little
     test ETH, 18 decimals.
4. For a **portfolio** demo you need RXUSD and RXETH:
   - RXUSD `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58`, 18 decimals.
   - RXETH `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A`, 18 decimals.
   - Press **mint** (100 tokens to your own wallet) or call `mint(yourAddress, 100e18)`.
5. Use **Add RXUSD to wallet** and **Add RXETH to wallet** if the wallet does not list them.
   Importing only displays a token; it does not mint.

These are tokens on Base Sepolia, not separate networks, and they are not USDC or WETH.

## 3. LP: create a single position

Route: **/mandates/new**.

| Field | Value |
| --- | --- |
| Pool | USDC/WETH, 0.30 % fee, tick spacing 60 |
| Deposit | 25 USDC and 0.01 WETH |
| Target width | 1200 ticks |
| Minimum / maximum width | 600 / 2400 |
| Centre deviation | 300 ticks |
| Edge buffer | 120 ticks |
| Maximum drift | 60 ticks |
| Slippage | 1 % |
| Price must sit inside the range | not required |
| Maximum keeper reward | 1 USDC |
| Escrow | 5 USDC |
| Cooldown | 3600 seconds |
| Proposal window | 1800 seconds |
| Weights | width 25 %, centre 25 %, reward 50 % |

The weights must add to 100 %, and escrow must cover the reward cap. Confirm each wallet step in
order: create the vault, approve both tokens, deposit and mint, then fund escrow. Wait for each
receipt; a step with a tick is confirmed.

Result: **/dashboard** lists your vault. **/mandates/[id]** shows the rules and the position. No
keeper has acted yet.

## 4. Keeper: propose and execute

Use a second wallet or browser profile. It must be a different address from the LP.

1. Open **/keepers** and register with a small USDC stake. The page reads the keeper registry and
   reports whether the wallet is eligible.
2. When the price leaves the range, a round can open. The live site cannot force a price move with a
   testnet swap safely, so show this step only when the market has already moved, or on a local chain
   where you control the price.
3. Open **/keepers/propose/[mandateId]**. Choose a range inside the mandate; submit.
4. Open **/rounds/[id]** to compare proposals: each row shows penalties, score, eligibility and
   status. The winner is highlighted.
5. From the selected keeper's wallet, execute. Other wallets do not see the button, and a direct call
   reverts.
6. Check the transaction on the explorer: the vault removed the old range, burned its NFT, minted the
   new range and paid the keeper from escrow.

A confirmed proposal can still be rejected by the protocol: a plan outside the mandate is stored as
**Rejected** with a reason code and is never scored.

## 5. Portfolio: one vault, several positions

Route: **/portfolios/new**.

| Field | Value |
| --- | --- |
| Pool 1 | RXUSD/RXETH 0.05 % (spacing 10) |
| Position 1 | 20 RXUSD, 20 RXETH, width 600, weight 60 % |
| Pool 2 | RXUSD/RXETH 0.30 % (spacing 60) |
| Position 2 | 10 RXUSD, 10 RXETH, width 600, weight 40 % |
| Positions | 2 (the contract allows at most 4) |
| Risk limits | wider than the amounts above |
| Weights | sum to 10,000 bps |
| Maximum keeper reward | 1 RXUSD |
| Escrow | 5 RXUSD |

The page creates the portfolio, approves both tokens, mints both positions to the vault, and funds
escrow. The two positions share one token pair and one mandate. A later plan must cover both slots;
a plan that omits one is rejected as a whole.

Keeper steps: **/keepers/portfolios**, then **/keepers/portfolios/[portfolioId]**. Register with at
least `0.01` RXUSD, submit a complete plan, compare scores, finalize, and execute from the selected
wallet. A failing leg reverts the whole batch, so no position is left half-moved and no reward is paid.

## 6. LP safety and history

On **/portfolios/[portfolioId]**:

- **Pause** stops new rounds; **Resume** restores them.
- **Exit** is available while the portfolio is Active or Paused, even during a round. It closes the
  portfolio and does not pay a keeper for the open round.
- **Withdraw** works only for the owner, after the portfolio is closed. A keeper wallet cannot
  withdraw LP principal.

With the indexer running, **/history** lists executions and payouts. Without it, the round page shows
the same records read from the chain.

## 7. Check the evidence

- Explorer: [base-sepolia.blockscout.com](https://base-sepolia.blockscout.com).
- Contract addresses and verification status: [deployment](deployment.md) §3–§4.
- The recorded LP/keeper run, with transaction hashes and observed values: `deployment.md` §5.

Search the execution transaction for the hook's `LiquidityModificationAuthorized` events. One event per
liquidity leg is the proof that the hook approved exactly what the vault submitted.

## 8. What this demo does not show

- No fee income, profit or yield claim.
- No cross-chain or cross-token-pair management.
- No hosted keeper submits for you; you sign from your own wallet.
- The live site has no hosted indexer, so lists and history are empty; the portfolio pages still read
  the chain.
