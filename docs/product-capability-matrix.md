# Product capability matrix

Reviewed 2026-12-04 against the repository, its tests, Base Sepolia (chain id `84532`), and a
disconnected browser session on the live site. “Tested” names the evidence available; it does not
mean every wallet action was sent on the public chain.

| Area | Implemented | Tested | Remaining gaps |
| --- | --- | --- | --- |
| LP experience | `/invest`, `/dashboard`, `/mandates/new`, `/portfolios/new`, V1 vault controls and V2 portfolio management. The working tree adds owner portfolio discovery to `/dashboard` via `portfoliosOf`. | Creation and portfolio-action logic tests; Foundry lifecycle tests; public disconnected routes. A read of the deployed registry returned the LP's five portfolio IDs. | No wallet-connected browser test. The new dashboard list still needs a connected-wallet browser check. Fee collection and yield reporting are not products. |
| Keeper experience | V1 and portfolio keeper registration/stake forms; V1 proposal form; V2 complete-plan form; local keeper agents and SDK. The working tree adds a read-only profile using both registries. | Keeper self-check, SDK calldata/hash check, keeper contract tests, proposal validation tests. Recorded keeper profile loaded locally at desktop and 390px with live registry reads. | Global opportunity discovery depends on the optional API/indexer. The profile route is not yet published. No MetaMask signing test. |
| V1 single-position | Deployed factory, vault, mandate registry, hook, coordinator, keeper registry and reward escrow. | Foundry default and via-IR suites; ABI drift check; manifest address and code checks. | No fork-based contract suite. V1 mandate details and lists need a read API; the contracts have no general public enumeration of mandate IDs. |
| V2 portfolio management | Up to four positions sharing one token pair; creation, membership, allocation, risk budgets, pause/resume and emergency exit. | Foundry lifecycle, feasibility, security and invariant suites; API route tests; live portfolio and keeper detail route checks. | No cross-pair swaps or USD valuation. Public portfolio history and execution bundles use the optional API/indexer. |
| Proposal marketplace | Round pages show stored proposals, validity, scoring components, keeper data where available, and distinguish best score, selection and execution. The working tree adds a keeper profile route. | Proposal comparison and execution-verification tests; Foundry coordinator suites; live Round 12 browser check. | Keeper discovery is not complete without the API/indexer. The new profile route and its links still need publication. |
| Execution lifecycle | Coordinators validate, select, recheck and execute. V2 executes every position in one atomic batch; failed batches do not count as successful. | Contract, invariant, SDK and UI verification tests. Live Round 12 displays Executed with proposal 24 selected. | No transaction is signed by the browser checks. Deployment is testnet-only and unaudited. |
| Rewards and escrow | LP-funded escrow; keeper payout follows successful execution and is bounded by contract rules. Stake, unstake and expiry accounting are implemented. | Foundry payout/staking tests and invariants; keeper strategy checks. | Complete public payout and transaction history requires indexer data. No separate claim flow exists for rewards paid automatically on execution. |
| History and analytics | `/history` reads the latest 40 rounds from each coordinator directly, including status, proposal count and selected keeper when readable. | Chain-history code and error-state review; live History route loaded without client exceptions. | It is not a full event timeline. Contracts do not store transaction hashes; mandate edits, registration, stake changes and exits are not listed there. |
| Wallet integration | wagmi/viem injected wallet, account/network display, Base Sepolia switch, balances, approvals and transaction receipt handling. | Unit tests cover chain checks, token import and mint receipts. | No automated browser test of MetaMask connect/account change/network change or a signed transaction. |
| Mobile experience | Responsive layouts across the main pages and forms. | Live routes loaded at desktop; the prior local check found no horizontal overflow at 390px for home, portfolio, keeper portfolio and round pages. | No maintained viewport regression suite; not every form and table has mobile browser coverage. |

## Frontend route data map

| Route | Main data source | User action or limitation |
| --- | --- | --- |
| `/`, `/invest`, `/learn` | Frontend copy; the homepage's market panel can use the read API. | Explains workflows and supported scope. Sample market values are labelled. |
| `/dashboard` | V1 factory and vault contracts; V2 portfolio registry in the working tree. | Lists LP-owned records and opens their management pages. |
| `/mandates/new`, `/portfolios/new` | Pool API/fallback configuration plus direct contract reads and wallet writes. | Creates only from configured supported pools; signing is wallet-controlled. |
| `/mandates/[id]` | Read API for V1 mandate details; sample fallback is not a verified mandate. | Working tree now hides fallback details and gives a clear unavailable state. |
| `/portfolios/[portfolioId]` | Direct V2 registry, vault, mandate, escrow and pool reads; optional API for historical bundles. | LP portfolio management and emergency exit. |
| `/positions/[vault]` | Direct portfolio-registry lookup, then V1 vault reads when it is not a V2 vault. | V2 vaults link to their portfolio. |
| `/keepers` | API-discovered V1 mandates, direct registry/round reads, wallet writes. | Keeper registration, staking and V1 proposal workflow. |
| `/keepers/portfolios` | API/indexer portfolio list; direct trigger, escrow and keeper-registry reads. | Shows a clear indexer limitation when the public API is absent. |
| `/keepers/portfolios/[portfolioId]` | Direct V2 portfolio, mandate, positions, active round and escrow reads. | Builds and submits a plan only when contract state allows it. |
| `/keepers/propose/[mandateId]` | API-discovered V1 mandate plus direct contract reads. | V1 proposal submission; a portfolio mandate is not accepted as a V1 mandate. |
| `/rounds/[id]` | Direct reads from the V1 or V2 coordinator. | Historical proposal and outcome inspection. |
| `/history` | Direct `roundCount`, `getRound` and selected proposal reads from both coordinators. | Bounded round history; not a full event index. |

The public read API is implemented in `backend/api/src/index.ts`; the rebuildable event indexer is
`backend/indexer/src/index.ts`. Neither service is hosted for the public site. See
[deployment](deployment.md) for the current hosting boundary and contract addresses.
