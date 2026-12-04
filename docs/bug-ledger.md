# Open product bugs

This ledger contains current user-facing gaps only. Verified behavior and test scope are in the
[capability matrix](product-capability-matrix.md); prioritized follow-up work is in the
[improvement roadmap](product-improvement-roadmap.md).

| ID | Issue | User impact | Evidence and next step |
| --- | --- | --- | --- |
| B-01 | Public V1 keeper and portfolio opportunity lists rely on the optional API/indexer. | Visitors can see an empty or unavailable opportunity list on the public site even though records exist on chain. | `/keepers` and `/keepers/portfolios` call API-backed catalogs. Keep the explicit unavailable state; measure bounded event-log discovery before replacing the index. |
| B-02 | The History page is a round list, not a full protocol event timeline. | Keeper registration, stake changes, mandate edits and exits are not visible there. The page is limited to the latest 40 rounds per coordinator. | `frontend/lib/chainHistory.ts` reads coordinator counters and round structs. Prototype bounded `eth_getLogs` reads with provenance and a clear RPC error state. |
| B-03 | V1 mandate detail needs the public read API, which is not hosted. | A URL from another page may not resolve to live mandate state. | In the working tree, `/mandates/[id]` now shows an unavailable state and hides fixtures. Check the deployed page after publishing. |
| B-04 | LP-owned portfolio discovery is not yet published. | Returning LPs may not find an existing portfolio from the dashboard. | The working tree adds a direct `portfoliosOf(owner)` read to `/dashboard`. Typecheck and state tests pass; verify with a connected Base Sepolia wallet after publishing. |
| B-05 | The keeper profile route is not yet published. | History links to `/keepers/[address]` can return a not-found page on the deployed site. | The working tree adds a read-only profile using both keeper registries. It was checked locally with the recorded keeper; publish and verify the production route. |
| B-06 | Wallet flows lack connected-browser coverage. | Account switching, wrong network, rejected signatures, reverted writes, delayed receipts and post-write refresh are not verified with MetaMask. | The available browser has no injected provider. Unit tests cover chain handling and pending receipt classification, but a real wallet session is required before release. |
| B-07 | Mobile regression coverage is manual and partial. | A later layout change could overflow on routes not included in the 390px spot checks. | Add maintained desktop/mobile route smoke tests; include forms, tables, portfolio and keeper details. |
| B-08 | The Vercel commit and build logs are not available from this workspace. | A passing local build does not prove which source is running in production. | The production site was browser-tested on 2026-12-04, but its deployment commit and build logs were not accessible. Restore Vercel project access for release traceability. |
