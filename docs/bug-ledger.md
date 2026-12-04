# Open product bugs

This ledger contains current user-facing gaps only. Verified behavior and test scope are in the
[capability matrix](product-capability-matrix.md); prioritized follow-up work is in the
[improvement roadmap](product-improvement-roadmap.md).

| ID | Issue | User impact | Evidence and next step |
| --- | --- | --- | --- |
| B-01 | Public V1 keeper and portfolio opportunity lists rely on the optional API/indexer. | Visitors can see an empty or unavailable opportunity list on the public site even though records exist on chain. | `/keepers` and `/keepers/portfolios` call API-backed catalogs. Keep the explicit unavailable state; measure bounded event-log discovery before replacing the index. |
| B-02 | The History page is a round list, not a full protocol event timeline. | Keeper registration, stake changes, mandate edits and exits are not visible there. The page is limited to the latest 40 rounds per coordinator. | `frontend/lib/chainHistory.ts` reads coordinator counters and round structs. Prototype bounded `eth_getLogs` reads with provenance and a clear RPC error state. |
| B-03 | V1 mandate detail needs the public read API, which is not hosted. | A URL from another page may not resolve to live mandate state. | `/mandates/[id]` shows an unavailable state and hides fixtures. Check the deployed page. |
| B-04 | LP-owned portfolio discovery has no connected-wallet browser check. | Returning LPs may not find an existing portfolio from the dashboard if the registry read fails. | `/dashboard` reads `portfoliosOf(owner)` directly. Typecheck and state tests pass; verify with a connected Base Sepolia wallet. |
| B-05 | The keeper profile route has no browser check on the deployed build. | History links to `/keepers/[address]` are unverified in production. | The route reads both keeper registries. It was checked locally with the recorded keeper; verify the deployed route. |
| B-09 | The header wallet menu reported a role it could not read. | It said "Not registered" or "No positions yet" when a registry read failed, so an owner or keeper could think their role was gone. | Fixed: the header reports `Checking…` or `Unavailable` until the read succeeds and hides both role links. Covered by `keeper-profile-state.test.ts`. |
| B-06 | Wallet flows lack connected-browser coverage. | Account switching, wrong network, rejected signatures, reverted writes, delayed receipts and post-write refresh are not verified with MetaMask. | The available browser has no injected provider. Unit tests cover chain handling and pending receipt classification, but a real wallet session is required before release. |
| B-07 | Mobile regression coverage is manual and partial. | A later layout change could overflow on routes not included in the 390px spot checks. | Add maintained desktop/mobile route smoke tests; include forms, tables, portfolio and keeper details. |
| B-08 | The Vercel commit and build logs are not available from this workspace. | A passing local build does not prove which source is running in production. | The production site was browser-tested on 2026-12-04, but its deployment commit and build logs were not accessible. Restore Vercel project access for release traceability. |
