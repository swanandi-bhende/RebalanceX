# RebalanceX judge handbook

Base Sepolia only. Chain id 84532. Open the app at `http://localhost:3000` after `npm run web`.

Test tokens have no monetary value. Nothing here is a promise of fees, a profit, or an audit. A keeper is not guaranteed to submit. The automated keepers on this machine watch only; they do not send transactions unless an operator turns that on separately.

Token steps: [getting-test-tokens.md](getting-test-tokens.md). Wallet network: [wallet-setup.md](wallet-setup.md). The header shows the wallet's real chain once a wallet is connected. Base Sepolia is chain 84532, not a wallet that merely says Ethereum.

## Part 1 — Getting ready

RebalanceX lets a liquidity provider write rules, then lets keepers compete to move a Uniswap v4 position inside those rules.

- An **LP** deposits tokens and writes the rules.
- A **keeper** proposes a new range. The keeper does not hold the LP's tokens.
- A **mandate** is the saved rule set.
- A **vault** is the contract the LP owns. It holds the tokens and the position receipt.
- A **portfolio** is one vault with up to four positions in the same token pair.

Use Base Sepolia. A single-position mandate on the deployed pool uses official test USDC and WETH. A portfolio uses the RebalanceX demo tokens RXUSD and RXETH. Those are tokens on Base Sepolia, not separate networks.

Connect a wallet from the button in the header. The header shows a short form of the connected address. If the network banner appears, switch to Base Sepolia before signing.

## Part 2 — Getting tokens

Follow [getting-test-tokens.md](getting-test-tokens.md).

Minimum suggested balance to try every scenario once from one wallet:

| Asset | Why | Suggested |
| --- | --- | --- |
| Base Sepolia ETH | gas | 0.02 or more |
| USDC | Single-position deposits and escrow | 120 |
| WETH | Single-position deposits | 0.05 |
| RXUSD | Portfolio deposits, escrow, and 0.01 keeper stake | 80 |
| RXETH | Portfolio deposits | 40 |

The same amounts work for an LP wallet and a keeper wallet. A keeper who only registers does not need the full deposit, but having it means that wallet can also try the LP steps.

## Part 3 — Five scenarios

Load an example from the form when you can. Loading fills the boxes and does not sign. If the form already has numbers, the page asks before replacing them.

The pool symbols follow the pool you select. On the mandate page that is USDC and WETH. On the portfolio page that is RXUSD and RXETH.

### Scenario 1 — Balanced first position

Purpose: one position, moderate rules.

Role: LP wallet. Page: **Create mandate**.

| Field | Value |
| --- | --- |
| Pool | USDC/WETH, 0.30% fee, step size 60 |
| Initial USDC | 25 |
| Initial WETH | 0.01 |
| Target width | 1200 |
| Minimum width | 600 |
| Maximum width | 2400 |
| How far the band may sit from the price | 300 |
| How close to the edge before a round can open | 120 |
| Maximum price movement before execution | 60 |
| Price-move protection | 1% |
| Price must sit inside the range | Not required |
| Maximum keeper reward | 1 USDC |
| Escrow | 5 USDC |
| Wait after a move | 3600 seconds |
| Time keepers have to submit | 1800 seconds |
| Range-width importance | 25% |
| Price-centre importance | 25% |
| Cheaper-keeper importance | 50% |

Before signing: the three percentages add to 100, and escrow is at least the reward cap.

Wallet: several confirmations. An approval is permission. Tokens move on the deposit and escrow steps. Wait until each step shows a tick, which means the receipt succeeded.

After that, open the LP dashboard. You should see a vault you own. No keeper has acted yet.

Blocked if the wallet has no USDC, no WETH, or no ETH for gas.

### Scenario 2 — Tighter limits

Purpose: show a mandate that rejects more proposals.

Role: LP. Page: **Create mandate**. Load example 2.

| Field | Value |
| --- | --- |
| Initial USDC | 10 |
| Initial WETH | 0.005 |
| Target / minimum / maximum width | 600 / 240 / 900 |
| How far the band may sit from the price | 120 |
| Edge buffer | 60 |
| Maximum price movement before execution | 30 |
| Price-move protection | 0.5% |
| Price inside the range | Required |
| Maximum keeper reward | 0.5 USDC |
| Escrow | 2 USDC |
| Wait | 7200 seconds |
| Submission time | 900 seconds |
| Width / centre / cheaper-keeper | 40% / 40% / 20% |

The LP is saying: stay close to the current price, and do not accept a band that misses the price. If the price moves more than 30 steps before execution, that proposal cannot be used. The dashboard shows the tighter numbers on the mandate. A later keeper proposal outside them is rejected even if the transaction confirms.

### Scenario 3 — Wider band, less often

Purpose: more room, and a full day between successful moves.

Role: LP. Page: **Create mandate**. Load example 3.

| Field | Value |
| --- | --- |
| Initial USDC | 50 |
| Initial WETH | 0.02 |
| Target / minimum / maximum width | 3600 / 1800 / 7200 |
| How far the band may sit from the price | 1200 |
| Edge buffer | 600 |
| Maximum price movement before execution | 300 |
| Price-move protection | 2% |
| Price inside the range | Not required |
| Maximum keeper reward | 2 USDC |
| Escrow | 10 USDC |
| Wait | 86400 seconds (one day) |
| Submission time | 3600 seconds |
| Width / centre / cheaper-keeper | 20% / 20% / 60% |

A wider band gives keepers more choices. A longer wait means another successful move cannot finish until the day has passed. Neither setting promises higher fees.

### Scenario 4 — How proposals are compared

Purpose: the LP chooses what matters. This example puts 80% of the comparison on a cheaper keeper.

Role: LP first, then a different keeper wallet. Page: **Create mandate**, then the keeper proposal page for that vault.

| Field | Value |
| --- | --- |
| Initial USDC | 20 |
| Initial WETH | 0.01 |
| Target / minimum / maximum width | 1200 / 600 / 2400 |
| How far the band may sit from the price | 480 |
| Edge buffer | 180 |
| Maximum price movement before execution | 120 |
| Price-move protection | 1% |
| Price inside the range | Not required |
| Maximum keeper reward | 3 USDC |
| Escrow | 12 USDC |
| Wait | 1800 seconds |
| Submission time | 1200 seconds |
| Width / centre / cheaper-keeper | 10% / 10% / 80% |

A suitable band that asks for a small reward scores better than an equally suitable band that asks for a large reward, because 80% of the score is the reward. A band outside the width or centre limits is not eligible, however cheap it is. The coordinator picks the best eligible score. Equal scores are broken by a fixed rule, not by who submitted first. Do not expect a named keeper to win before the actual proposals exist.

### Scenario 5 — Two-position portfolio

Purpose: one vault, two RXUSD/RXETH pools, one plan later.

Role: LP. Page: **New portfolio**. Load example 5. Leave **Derive caps from these positions** on.

| Field | Value |
| --- | --- |
| Position 1 pool | RXUSD/RXETH 0.05% (step 10) |
| Position 1 RXUSD / RXETH | 20 / 20 |
| Position 1 band width | 600 |
| Position 1 share | 60% |
| Position 2 pool | RXUSD/RXETH 0.30% (step 60) |
| Position 2 RXUSD / RXETH | 10 / 10 |
| Position 2 band width | 600 |
| Position 2 share | 40% |
| Mix change allowed | 5% |
| Largest reshuffle | 50% |
| Positions | 2 (the contract allows at most 4) |
| Preferred band width | 600 |
| Width that scores worse | 2400 |
| How far a band may sit from the price | 600 |
| Wait | 300 seconds |
| Mix / width / centre / reward / budget importance | 20% each |
| Time to submit | 3600 seconds |
| Time to execute | 7200 seconds |
| Maximum keeper reward | 1 RXUSD |
| Escrow | 5 RXUSD |

The two positions belong to one portfolio and one vault. The shares say how the mix should be split. A later plan is accepted or rejected as a whole. If any part would fail, the whole transaction reverts. Nothing is left half-updated, and no reward is paid for a failed plan.

The token caps shown after you load the example are calculated from the positions. They are not zero, and they are not a display of "<0.0001" unless the amount really is that small. The token symbol next to them is RXUSD or RXETH.

## Part 4 — Two wallets

1. Connect wallet A. The header address changes to A.
2. Create the mandate or portfolio from the tables above.
3. Disconnect, or switch account in the wallet, and connect wallet B. The header must show B, not A.
4. B registers as a keeper. For a portfolio, B stakes at least 0.01 RXUSD. B must not be the same address as the LP when the registry requires a different keeper.
5. When a round is open, B submits a proposal from the keeper page.
6. Switch back to A to watch the vault. A does not need to sign the keeper's proposal.

The site does not run both wallets at once. The connected address is the only one that can sign.

## Part 5 — What success looks like

- **Submitted** means the wallet accepted the request. The step still says confirming.
- **Confirmed** means the receipt succeeded. The step shows a tick only then.
- **Accepted by the protocol** means a proposal passed the mandate checks. A confirmed transaction can still record a rejected proposal.
- **Executed** means the vault moved the position and, if a reward was owed, escrow paid it.

Old portfolios that are closed are history. They are not an active demo. Create a new one from scenario 5.

## Part 6 — If something stops you

| What you see | What to do |
| --- | --- |
| Wrong network | Switch to Base Sepolia, chain id 84532. |
| No ETH | Use the Coinbase faucet in the token guide. Tokens do not pay gas. |
| No USDC or WETH on the mandate page | That pool uses official test USDC and WETH. Use the Circle faucet and wrap ETH. RXUSD is a different token, used for portfolios. |
| No RXUSD or RXETH on the portfolio page | Mint the demo tokens, then add them to the wallet. They are tokens on Base Sepolia, not networks, and they are not USDC or WETH. |
| Shares or score percentages do not add to 100 | The contract rejects the mandate. Adjust until the hint says 100%. |
| Escrow below the reward | A vault may still be created, but a round cannot open. Fund at least the reward cap. |
| Max positions looks empty | That means you have not selected pools yet. The contract allows up to 4. Zero is not the limit. |
| A transaction was submitted but the step is not done | Wait for the receipt. If it reverts, the step shows the error and nothing from that step was saved. |
| Keeper cannot submit | The round may be closed, the cooldown may not have passed, or the keeper may be the LP or may not have staked. |
