# Free deployment

The public site is the Next.js app on Vercel Hobby, reading Base Sepolia through the free public RPC. No other service is hosted. Nothing here requires a credit card, a trial, or a paid plan.

## 1. Architecture

| Piece | Where it runs | Why |
|---|---|---|
| Website | Vercel Hobby | Free for a personal, non-commercial project. Serves the pages and the wallet UI. |
| Chain reads and wallet writes | `https://sepolia.base.org` and the visitor's wallet | Balances, vaults, mandates, and portfolio transactions are read or signed directly. |
| Contracts | Base Sepolia, already deployed | Chain id 84532. They are not redeployed. |
| Indexer and read API | Not hosted | A correct indexer needs a disk that survives restarts and a process that keeps running. The free hosts that offer that either sleep, wipe the disk, or ask for a card. |
| Keepers | Not hosted | Browsing and wallet-signed actions do not need them. The keeper page says no hosted keeper is submitting. |

A visitor does not install the repository, Node, or a local RPC. They open the Vercel URL.

## 2. What still works without an indexer

- Connect a wallet and switch to Base Sepolia.
- Read RXUSD and RXETH balances. RXUSD is `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58`. RXETH is `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A`.
- Import those tokens into the wallet.
- Open the LP dashboard. Vaults are read from the factory for the connected wallet.
- Create a mandate or a portfolio. The pool comes from the public contract addresses, not from a sample list.
- Sign a keeper registration or a proposal with a wallet. The site does not send that transaction by itself.

## 3. What does not work without an indexer

- The home page numbers are labelled example numbers. They are not live mandates.
- The portfolio discovery list stays empty and says the indexer is not hosted. A portfolio opened by its address still reads the chain.
- Execution history is empty.
- No keeper process watches rounds or submits a rebalance. A person can still operate a keeper from their own computer. That process is not part of the public site.

## 4. Providers that were rejected

| Provider | Why it is not used |
|---|---|
| Fly.io | No free tier that keeps a machine and a volume running. `fly.toml` is in the repo so an older note can be recognised. Do not deploy it. |
| Railway | The ongoing free allowance is not a reliable always-on worker, and the trial path is not a permanent free host. |
| Render free web service | Sleeps after inactivity and does not keep the indexer file. |
| A paid RPC account | Alchemy, Infura, and similar keys would be visible in the browser if placed in `NEXT_PUBLIC_RPC_URL`. The public Base endpoint needs no key. |

## 5. Free-tier limits

### Vercel Hobby

From Vercel's Hobby plan page: the plan is $0, has no billing cycle, and does not sell extra usage. Included amounts include 100 GB of fast data transfer and 1,000,000 CDN requests a month. Going over a limit pauses that feature until the window resets. Hobby is for personal, non-commercial use. A paid product, ads, or a client project belongs on a paid plan. This deployment does not upgrade the plan.

The site does not sleep when idle. A fresh serverless call can take longer on a cold start. Page refreshes are handled by Next.js, including nested routes.

### Base public RPC

`https://sepolia.base.org` is the official free Base Sepolia endpoint. Base's own docs describe it as free, rate limited, and best effort, and say it is not a production SLA. A public measurement in November 2026 saw about 25 requests a second before HTTP 429. `eth_getLogs` is tighter. The website uses ordinary contract reads, not an indexer scan, so a visitor's page stays inside that limit unless many people load it at once. When the endpoint refuses a call, the page should show the read error rather than a local fallback.

There is no secret RPC variable.

## 6. Vercel project settings

Import `https://github.com/swanandi-bhende/RebalanceX`, branch `main`.

| Setting | Value |
|---|---|
| Root Directory | `frontend` |
| Framework Preset | Next.js |
| Node.js Version | 22.x |
| Install Command | default `npm install` |
| Build Command | default `next build` |
| Output Directory | leave empty |

These files are in the working tree until you commit and push them. Vercel builds the GitHub branch, not the uncommitted files on this computer.

If the install cannot find `next`, set the Install Command to `cd .. && npm install`.

Paste every row from `docs/vercel-environment-variables.md` into Production and Preview. Do not paste the local `.env`.

## 7. How to check it

1. Run `npm run deploy:check` before you deploy. It should say the free site is ready and that the indexer and keepers are not hosted.
2. Deploy from the Vercel dashboard.
3. Open the URL on a phone that has never cloned the repo.
4. Connect a wallet, switch to Base Sepolia, and open Get test tokens. Balances come from the chain.
5. Open the LP dashboard and create-mandate page.
6. The home page should say the numbers are examples.
7. The address bar must not contain `localhost`.

## 8. Updating

Change the site, push `main`, and Vercel builds again. Contract addresses do not change. Do not run `fly deploy`.

## 9. When a free limit is hit

- Vercel pauses the feature that went over the Hobby allotment. The dashboard shows which one. It resumes when the window resets. There is no automatic charge.
- The public RPC returns a rate-limit error. Wait and reload. Do not put a secret RPC key in a `NEXT_PUBLIC_` variable to get around it.

## 10. Local development is unchanged

`npm run web` still uses the local API at `http://localhost:4000` and the local indexer snapshot. That configuration is not copied to Vercel.
