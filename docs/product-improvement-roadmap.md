# Product improvement roadmap

This roadmap tracks the work needed to make the LP, keeper and public reader journeys feel like one
product. It does not promise a release date. The source of truth for current capability is the
[product capability matrix](product-capability-matrix.md).

## P0 — Keep the public site honest and recoverable

1. Browser-check LP portfolio discovery with a connected wallet. Public discovery itself is done: the
   indexer publishes `frontend/public/discovery/portfolios.json`, the page pages and filters it, reads
   status, round and escrow from chain, and reports an old file as stale. The keeper profile route and
   the unavailable mandate state were checked on the deployed build on 2026-12-04. The remaining browser
   work needs a connected wallet. Keep the unrelated thumbnail out of the release.
2. Verify History and proposal links to keeper profiles; no link should send a visitor to a missing
   route.
3. Keep API/indexer failure distinct from an empty result. The API now considers block lag as well as
   snapshot age, and `/api/portfolios` reports `total`, `nextCursor` and `restarted`. The saved Base
   Sepolia snapshot resumed and reconciled after correcting the deployed `allocation()` tuple ABI;
   check the 1,000-block threshold against hosting poll settings.
4. Complete the manual MetaMask checks listed in `docs/setup.md` before releasing wallet changes.

**Done when:** each route has a clear loading, error or empty state; direct refresh works; no sample
record is presented as live chain state.

## P1 — Give keepers reliable public discovery

1. ~~Investigate bounded `eth_getLogs` discovery.~~ Settled on 2026-12-04: a complete sweep from the
   deployment block is thousands of requests, so the indexer is the discovery source and no page
   scans history. `/api/portfolios` pages with a cursor; the public site reads the published file.
2. Keep the API/indexer optional and free-compatible. A stale or missing file is labelled, never
   filled with an empty list that looks like “no portfolios exist”. Do not introduce paid
   infrastructure.
3. Add recent round outcomes to the keeper profile where the coordinators expose enough on-chain data.

**Done when:** a visitor can tell whether the list is live, empty or unavailable; a keeper can open a
profile and see only verified registration, stake and round facts.

## P1 — Make the LP lifecycle continuous

1. Browser-test the connected LP dashboard with MetaMask on Base Sepolia, without signing a write.
2. Test portfolio creation and management form states at desktop and mobile widths, including wrong
   network, insufficient balance, RPC timeout and rejected wallet prompts.
3. Show the V1 and V2 choice in the creation flow using user-facing terms: one position or a portfolio
   of up to four positions sharing a token pair.
4. Ensure every transaction preview names the token units, contract action, maximum amounts and
   resulting owner/custody state before the wallet prompt.

**Done when:** an LP can discover existing records after reconnecting and can tell what a proposed
write will do before signing it.

## P2 — Make proposal comparison consistent

1. Use one comparison vocabulary across V1 and V2: score, selected, executed, rejected and stale are
   separate states.
2. Keep the displayed score breakdown and eligibility reasons tied to the stored contract values.
3. Link proposal keepers to their public profile. Keep reputation marked unavailable when the registry
   cannot provide it.

**Done when:** a reader can compare the current range, proposed ranges, token-budget use, score,
   selection and final execution without interpreting a score as a yield forecast.

## P2 — Expand on-chain history carefully

1. Prototype event reads for portfolio creation, mandate changes, keeper registration, proposal
   submission/selection, execution, escrow payouts, pause/resume and exit.
2. Bound each query by deployment block and a measured block chunk. Deduplicate logs by
   `transactionHash:logIndex`; expose the RPC source and time read.
3. Link each event to its entity and Base Sepolia explorer transaction when the event actually
   provides that transaction hash.
4. Keep the existing direct coordinator history as the fallback. Never report “no activity” when an
   RPC query failed.

**Done when:** event coverage is documented, every row has provenance, and provider limits do not
   make the page unreliable.

## P3 — Add repeatable browser coverage

1. Add browser checks for all static and dynamic routes at desktop and mobile widths. A 390 px check
   of the deployed `/keepers/portfolios` page on 2026-12-04 found no horizontal overflow.
2. Cover disconnected and wrong-network states with a controlled wallet provider; test real MetaMask
   manually before a release that changes wallet flows.
3. Capture console errors and failed requests. Keep write tests on a local fork or unit harness; do not
   sign production wallet transactions as part of routine CI.

**Done when:** a production build and route smoke suite pass, and wallet tests clearly separate
   simulated provider behavior from a real wallet session.

## Security boundary

The deployed contracts and demo tokens remain on Base Sepolia. The protocol is not audited. Do not
redeploy contracts, change manifests, claim production safety, or add paid infrastructure as part of
this roadmap without an explicit decision.
