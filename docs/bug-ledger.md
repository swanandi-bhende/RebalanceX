# Bug ledger

Defects found while closing the V1/V2 gap on 2026-12-01. Older design notes that disagreed with the
code are called out in [demo-runbook.md](demo-runbook.md), not here.

## RX-1 — Portfolio emergency exit was blocked in the UI

| | |
| --- | --- |
| Severity | High |
| Component | `frontend/app/portfolios/[portfolioId]/page.tsx` |
| Reproduction | Open a portfolio whose `activeRoundId` is non-zero, or pause it, and connect the owner wallet. The desktop and mobile exit buttons stay disabled. Choosing exit while idle-but-paused calls `guardIdle()`, which reverts unless status is Active and no round is open. |
| Actual | The LP cannot send `exitAll` from the app during a round or after pause. |
| Expected | `PortfolioVault.exitAll` is owner-only and allowed in `Active` or `Paused`. It does not read `activeRoundId`. A round lock freezes configuration, not the exit. Pause stays available during a round. |
| Root cause | Exit used `canManage`, which treats an open round as a full lock, and `guardIdle()`, which also requires status Active. |
| Fix | `canEmergencyExit` gates the buttons. `exitAll` re-reads status and no longer calls `guardIdle`. The round banner no longer says exit is locked. |
| Regression | `frontend/test/portfolio-exit.test.ts`. `test_ExitAllDuringOpenRound` and `test_ExitAllWhilePausedDuringOpenRound` in `PortfolioVault.t.sol`. |
| Verification | Frontend tests 15/15. Both Foundry tests passed in the 500-test via-IR run and the `noir` run. |

## RX-2 — Base Sepolia indexer could not read logs

| | |
| --- | --- |
| Severity | Medium |
| Component | `backend/indexer/src/index.ts` |
| Reproduction | Point the indexer at the public Base Sepolia RPC and the V2 manifest, with the default 2,000-block chunk. |
| Actual | Every cycle failed with HTTP 413, `eth_getLogs is limited to a 200 range`. The snapshot did not advance. |
| Expected | The indexer follows the deployment on that RPC. |
| Root cause | `CHUNK_BLOCKS` was fixed at 2,000. The RPC used for this repo rejects a wider range. |
| Fix | `INDEXER_CHUNK_BLOCKS` (default 2,000). One `eth_getLogs` call covers the watched addresses for that range. |
| Regression | Existing indexer decode tests still pass (3/3). A live run with `INDEXER_CHUNK_BLOCKS=200` advanced past the V2 deploy block. |
| Verification | See [demo-runbook.md](demo-runbook.md). The full catch-up to the recorded E2E blocks was still in progress at the end of this pass. |

## RX-3 — Indexer printed the RPC URL

| | |
| --- | --- |
| Severity | Low |
| Component | `backend/indexer/src/index.ts` |
| Reproduction | Start the indexer with an RPC URL that contains an API key. |
| Actual | The startup log included the full URL. |
| Expected | Logs name the host only. |
| Root cause | The URL was interpolated directly. |
| Fix | `redactRpc` logs `protocol//host`. |
| Regression | Observed on the Base Sepolia run: the log line contains `[rpc]` after the process wrapper, and the indexer itself prints only the host. |
| Verification | `.data/base-sepolia-indexer.log` (gitignored). |

## Not a defect

- Both recorded Base Sepolia portfolios are `Closed`. That matches the E2E script's exit phase. Escrow still holds `0.9e18` because `refund` is a separate owner transaction after the mandate is closed.
- `PortfolioVault` remains 24,475 bytes on chain (101 bytes under the 24,576-byte limit). No logic was added to it.
- `test_ExecuteFinalLegFailureRevertsWholeBatch` still shows a bad final leg rolls the batch back, marks the round `Failed`, and pays nothing.
