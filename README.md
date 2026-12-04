# RebalanceX

RebalanceX lets a liquidity provider (LP) manage Uniswap v4 liquidity with rules instead of a bot. The
LP deposits tokens, sets limits, and independent keepers compete to move the position inside those
limits. The vault holds the position NFT, the contracts pick one valid proposal, and the move happens in
one transaction. It is a portfolio project on Base Sepolia: testnet only, unaudited, and the demo tokens
have no monetary value.

## Core features

- **LP-written mandates.** Range width, distance from the price, price drift, slippage, keeper reward,
  cooldown and exit are stored onchain and enforced.
- **One position or a portfolio.** A portfolio manages up to four positions in pools that share one token
  pair, with weights, risk budgets and a single mandate.
- **Keeper competition.** Any registered keeper can propose. Hard checks reject invalid plans, and a
  deterministic integer score selects one winner with published tie-breakers.
- **Contract-enforced execution.** A Uniswap v4 hook authorizes only the exact liquidity legs the vault
  submits, so a keeper cannot move liquidity outside the selected plan.
- **LP control.** Only the owner can deposit, update, pause or exit. Emergency exit works while paused
  or during a round.

## How it works

1. The LP connects a wallet on Base Sepolia, deposits tokens, and creates a mandate.
2. A keeper notices that the position needs to move and opens a round with a proposed range and fee.
3. The coordinator filters proposals against the mandate, scores the valid ones, and selects the best.
4. The selected keeper executes. The vault builds one PositionManager batch: decrease the old
   position, burn its NFT, mint the new range, and settle both currencies.
5. The hook approves each leg. On success the escrow pays the keeper once and reputation moves; on
   failure the whole batch reverts and nothing is paid.

## Documentation

| Guide | Use it for |
| --- | --- |
| [Setup](docs/setup.md) | Install, environment, wallet, test tokens, run the services. |
| [Tests](docs/tests.md) | Commands and what the test suites cover. |
| [Demo](docs/demo.md) | A step-by-step walkthrough for judges and users. |
| [Deployment](docs/deployment.md) | Live site, Base Sepolia addresses, Vercel settings, verification. |
| [Architecture](docs/architecture.md) | How the contracts, keepers, API and frontend fit together. |
| [Capability matrix](docs/product-capability-matrix.md) | Implemented features, verification evidence and route data sources. |
| [Improvement roadmap](docs/product-improvement-roadmap.md) | Prioritized product and reliability work. |
| [Open bug ledger](docs/bug-ledger.md) | Current user-facing gaps and verification steps. |
| [V1 requirements](docs/product-requirements-v1.md) | Original product requirements; superseded for current behavior by the matrix. |

Also see [security](docs/security.md) and [code provenance](docs/code-provenance.md).

## Core components

| Area | Path |
| --- | --- |
| Guardrail hook | `backend/contracts/src/RebalanceXHook.sol` |
| Single-position vault and factory | `backend/contracts/src/PositionVault.sol`, `PositionVaultFactory.sol` |
| Rules, keepers and rewards | `backend/contracts/src/MandateRegistry.sol`, `KeeperRegistry.sol`, `RewardEscrow.sol` |
| Round coordinator | `backend/contracts/src/RebalanceCoordinator.sol` |
| Portfolio contracts | `backend/contracts/src/Portfolio*.sol`, `PortfolioExecutionModule.sol` |
| Keeper agents and SDK | `backend/keepers/src/index.ts`, `backend/keepers/src/portfolio/sdk.ts` |
| Indexer and read API | `backend/indexer/src/index.ts`, `backend/api/src/index.ts` |
| Frontend | `frontend/app/page.tsx`, `frontend/lib/` |

## Deployment

Live site: [https://rebalance-x-uniswap.vercel.app](https://rebalance-x-uniswap.vercel.app)

The site reads Base Sepolia (chain id 84532) directly. History enumerates rounds from both
coordinators, so it needs no backend. Portfolio discovery reads the file the indexer publishes, and
every card's status, round and escrow is read again from the chain. RXUSD and RXETH are test tokens
with no monetary value. The indexer, read API and keeper processes are optional and not hosted; see
[deployment](docs/deployment.md).

## Proof and resources

- Deployment manifests: `backend/contracts/deployments/base-sepolia.json` and
  `base-sepolia-v2.json`.
- Contract addresses, transaction hashes and verification status:
  [docs/deployment.md](docs/deployment.md) §3–§5.
- Explorer: [base-sepolia.blockscout.com](https://base-sepolia.blockscout.com).
- Limitations: no audit, testnet only; a portfolio is limited to four positions in one token pair.

## License

MIT — see [LICENSE](LICENSE).
