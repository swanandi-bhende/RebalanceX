# Tests

How to run the tests and what they cover. The contract tests need no node or network; they deploy
Uniswap v4 in memory. The frontend, indexer and keeper checks are separate.

## 1. Run everything

From the repository root, after the install in [setup](setup.md):

```bash
npm run contracts:test        # Foundry, default profile
npm run contracts:test:ir     # same suite with --via-ir
forge fmt --root backend/contracts --check   # formatting check
npm run typecheck            # all TypeScript workspaces
npm run test:backend         # shared and API tests
npm test --workspace backend/indexer
npm run test:web             # frontend logic tests
npm run build:web            # production build
npm run contracts:build && npm run verify:abis   # ABI drift
npm run self-test --workspace backend/keepers
npm run sdk-check --workspace backend/keepers
```

Run `contracts:build` before `verify:abis`. The ABI check reads `backend/contracts/out`, and
`forge test` does not compile the deploy-script-only imports.

## 2. Contracts

`npm run contracts:test` deploys a real local PoolManager, PositionManager, Permit2 and the mined
hook, then exercises the contracts through the PositionManager. The hook unit and integration suites
use a mock authorization registry; the vault, mandate, coordinator and security suites use the real
factory-to-vault path.

| Area | Suite | What it covers |
| --- | --- | --- |
| Hook | `RebalanceXHook.t.sol` | permission bits, constructor, both callbacks, wrong caller or sender, unsupported pool, malformed data, action mismatch |
| Hook integration | `RebalanceXHookIntegration.t.sol` | real mints and exits, wrapped hook errors, direct PoolManager call rejected |
| Vault and factory | `PositionVault.t.sol` | deposits, initial mint, NFT ownership, atomic migration, exit, withdrawal, pause, ownership |
| Mandate | `MandateRegistry.t.sol` | fields, validation, versioning, lifecycle, range checks, cooldown, proposal window |
| Keepers | `KeeperRegistry.t.sol` | stake split, cooldown, bond, reputation, expiry penalty, jailing, admin |
| Rounds | `RebalanceCoordinator.t.sol` | open, submit, reject, score, select, execute, expire, cancel, escrow |
| Security | `Security.t.sol` | reentrancy, failing tokens, forged contexts, slippage, direct removals |
| Portfolio custody | `PortfolioVault.t.sol`, `PortfolioMembership.t.sol` | multi-position custody, membership, allocation, token pair, budgets, exit |
| Portfolio rules | `PortfolioMandateRegistry.t.sol` | limits, plan validation, hash, stale versions, coverage |
| Portfolio rounds | `PortfolioCoordinator.t.sol` | open, plan submission, scoring, selection, execution, expiry |
| Pure math | `PortfolioAllocationLibTest`, `PortfolioScoringLibTest` | capital bounds, weights, conservation, five-part score |
| Feasibility | `PortfolioFeasibility.t.sol` | multi-pool mint, cross-pool move without ERC20 transfers, gas, no swap action |
| Invariants | `test/invariant/*.t.sol` | LP principal, payouts, portfolio lock, budgets, lifecycle, isolation |

Current result: **500 tests in 22 suites, 0 failed, 0 skipped** (about 70 seconds), in both the
default and `--via-ir` profiles. The formatting check is clean.

### Invariants

Four stateful campaigns drive the real PoolManager through a handler:

- `VaultPrincipalInvariants`: cash plus position value covers deposits, minus documented
  round-trip loss, and the vault always owns the recorded NFT.
- `PayoutInvariants`: no round pays twice, payout totals match, escrow accounting closes.
- `PortfolioInvariants`: round lock agrees across contracts, allocation targets sum to 10,000,
  position count stays within the risk budget, status stays in its lifecycle, and a second portfolio
  is untouched.

They run 300 runs × 512 calls (portfolio) and 64 × 40 (principal and payout). Raise the values in
`foundry.toml` for a longer soak.

## 3. Frontend

`npm run test:web` runs `frontend/test/*.test.ts` with Node's test runner:

- proposal scoring, plan building, weight scaling, staleness and rejection reasons;
- execution verification, pause and exit rules, add-position rollback;
- LP portfolio discovery states, so an RPC error is not shown as a genuinely empty list;
- keeper onboarding states, so a registered wallet below the minimum stake is not shown as unregistered or eligible;
- published portfolio discovery, so a malformed row is skipped, paging never repeats a row, a
  vanished cursor restarts the page, closed, paused and exiting portfolios keep their own status, and
  an old or far-behind file is reported stale instead of live;
- wallet address matching for owner controls and selected keeper execution;
- receipt handling, so a submitted transaction with no readable receipt remains pending rather than being reported as reverted;
- network and token copy, so public pages do not describe old product versions or call demo tokens
  networks.

It does not drive a browser or a real wallet.

## 4. Indexer and keepers

- `backend/indexer/test/portfolio-events.test.ts` encodes real logs, decodes them with the indexer's
  ABI groups and folds them: shuffled and duplicated logs give the same snapshot, unknown logs are
  ignored.
- `npm run test:backend` covers shared replay, API views and snapshot freshness, including a live
  heartbeat with a large chain lag.
- `npm run self-test --workspace backend/keepers` checks strategies, tick alignment and budgets
  offline.
- `npm test --workspace backend/keepers` pins the submission gate: sending needs `KEEPER_SUBMIT=1`
  and `KEEPER_DRY_RUN=0` together, so `KEEPER_DRY_RUN=0` in the root `.env` cannot spend funds.
- `npm run sdk-check --workspace backend/keepers` parses every ABI, round-trips `submitProposal`
  calldata and pins the fixture plan hash.

`npm test --workspace backend/shared` also covers the published discovery format on the writer
side: duplicate ids fold into one row, a file for another chain or version is refused, a page is
capped at 50 rows, and a file older than a day is stale. Current counts: **16** shared tests and
**56** frontend tests.

## 5. ABI drift

`npm run verify:abis` compiles the contracts, canonicalises every function and event string in the
three hand-written ABI files, and looks each one up in the compiled artifacts. Result: **102
signatures used, 0 missing**. It has caught a real drift: `maxTickDrift` was declared as `int24`
instead of `uint24`, producing the wrong selector.

## 6. Regressions fixed

| Defect | Fix | Test |
| --- | --- | --- |
| A partial V2 vault read could look like zero positions or no active round | Require all eleven vault reads before showing empty values or enabling owner actions; show an error and retry state on partial failure | `contract-batch-state.test.ts` |
| Portfolio exit was disabled during a round or after pause, because exit used the management gate | `canEmergencyExit`; exit no longer requires an idle, active vault | `PortfolioVault.t.sol` exit-during-round and exit-while-paused tests; `portfolio-exit.test.ts` |
| The public RPC rejected the indexer's 2,000-block `eth_getLogs` range with HTTP 413 | `INDEXER_CHUNK_BLOCKS`, default 2,000, set to 200 on that RPC | live indexer run; decode tests still pass |
| Indexer reconciliation could not decode `PortfolioVault.allocation()` from the deployed vault | Describe the return as the `Allocation` struct tuple in the shared ABI | `backend/shared/test/portfolio-abi.test.ts`; resumed local reconciliation |
| The indexer logged the full RPC URL | `redactRpc` logs only the host | observed log line |
| A membership test depended on token order | compare canonical v4 ordering | suite passes in any order |
| The header wallet menu said "Not registered" or "No positions yet" when a registry read failed | report `Checking…`/`Unavailable` and hide both role links until the read succeeds | `keeper-profile-state.test.ts` |

## 7. Not covered

- No fork test against the Base Sepolia deployment. All contract evidence is a fresh local v4
  deployment; the public-network run is in [deployment](deployment.md).
- No browser or wallet end-to-end test. The frontend tests cover logic, not signing.
- No live reorg test for the indexer; reorg handling is tested by rebuilding a fork from encoded logs.
- No gas claim for the portfolio plan with the hook enabled; the measured feasibility numbers are
  without the hook.
- No audit and no formal verification.
