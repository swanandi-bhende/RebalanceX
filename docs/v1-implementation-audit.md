# V1 implementation audit

Reality check of the repository as it stands on **2026-11-22**, before any V2 work. Every claim below
was checked against source or a fresh run; the progress documentation was treated as a hypothesis,
not evidence.

## 1. Method

- Read all seven contracts and their interfaces, the two deploy scripts, all eight test files plus the
  two invariant campaigns, the indexer/API/shared TypeScript, the keeper package, the nine Next.js
  pages and the shared `.env`.
- Re-ran the suite and the production build today (results in §2).
- Re-ran the ABI checker and reviewed it (§8).
- Checked the live local deployment and the Base Sepolia RPC where a claim depended on chain state.
- No source file was modified for this audit.

## 2. Fresh verification (2026-11-22)

| Check | Command | Result |
| --- | --- | --- |
| Foundry suite | `npm run contracts:test` | **221 V1 tests passed, 0 failed, 0 skipped**, 10 suites, 38.2 s, exit 0 (227 today including the six V2 feasibility tests added later) |
| Production build | `npm run build:web` | Next.js 16.4.6, compiled successfully, **exit 0**; all nine routes emitted (`/`, `/dashboard`, `/history`, `/keepers`, `/keepers/propose/[mandateId]`, `/mandates/[id]`, `/mandates/new`, `/positions/[vault]`, `/rounds/[id]`) |
| ABI drift | `node scripts/check-abis.mjs` | 1,251 compiled signatures, 102 used, **0 missing**, exit 0 |
| Local chain | `cast` against `127.0.0.1:8545` | round 17: reference tick 3200, 3 proposals, status 3 (Executed), selection 32 |
| Base Sepolia | `cast chain-id` / `cast balance` | chain 84532 reachable; configured deployer `0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46` holds **0.1 ETH** |

Both quoted numbers in the README (`221` tests, clean build) hold today.

## 3. What V1 actually implements

### 3.1 Contracts (`backend/contracts/src`, 7 contracts + 2 linked libraries)

| Contract | Real capability | Evidence |
| --- | --- | --- |
| `RebalanceXHook` | `beforeAddLiquidity` / `beforeRemoveLiquidity` only; requires PoolManager caller, PositionManager sender, supported pool, registered vault, exact active execution leg; emits `LiquidityModificationAuthorized` | `RebalanceXHook.sol:58–160`, mined address `0x9bbA…ca00`, flags `0xa00` |
| `PositionVault` | One pool, **one** PositionManager NFT, one mandate id; statuses Initializing/Active/Paused/Exiting/Closed; deposit, initial mint, atomic rebalance batch, pause/resume, exit, withdraw | `PositionVault.sol`, `MAX_LEGS = 2` (line 96) |
| `PositionVaultFactory` | One vault per mandate id, pool allowlist, hook pin, authorization source for the hook, pause for new vaults | `PositionVaultFactory.sol:82–160` |
| `MandateRegistry` | Params, versioning, pause/close, cooldown, range checks; mandate id is read from the vault, so mandate ↔ vault is 1:1 | `MandateRegistry.sol:62–95` |
| `KeeperRegistry` | Registration, stake with available/locked split, unstake cooldown, bond lock/release by operator, executions, expiry penalty, jailing | `KeeperRegistry.sol` |
| `RebalanceCoordinator` | One round per mandate, hard filters, stored rejects, integer scoring, deterministic selection, execution rechecks, expiry/penalty, cancel | `RebalanceCoordinator.sol:212–470` |
| `RewardEscrow` | Per-mandate budget, one payout per round id, cap check against the mandate, refund after close | `RewardEscrow.sol` |

### 3.2 Tests (8 files + 2 invariant campaigns)

Hook unit (19) and hook integration (9), vault/factory (39), mandate (45), keeper (35), coordinator
(56), security (12), plus `VaultPrincipalInvariants` (4) and `PayoutInvariants` (2) = 221. The hooks
are exercised through the real `PoolManager`; there is no direct-callback shortcut.

### 3.3 Off-chain services

| Component | Capability | Evidence |
| --- | --- | --- |
| Indexer | Tails PoolManager, factory, mandate registry, keeper registry, coordinator, escrow and every discovered vault; derives pools/vaults/mandates/rounds/proposals/keepers/executions/payouts; reconciliation every tenth cycle | `backend/indexer/src/index.ts`, `backend/shared/src/apply.ts` |
| API | 9 read-only endpoints with `source`/`stale` provenance; onchain read with snapshot fallback | `backend/api/src/index.ts`, `backend/api/README.md` |
| Keepers | Chain discovery of `MandateCreated`, StateView tick reads, three strategies (tight/target/max width), local validation, open/finalize/submit/execute/expire, JSONL transcript, dry-run | `backend/keepers/src/**` |
| Frontend | 9 routes covering landing, LP dashboard, create mandate wizard, mandate detail, keeper dashboard, propose, round comparison, positions, history; wallet connect + dev signer fallback | `frontend/app/**` |

### 3.4 Repo-level assets

- Deployment: `DeployLocal.s.sol` deploys the v4 stack, installs Permit2 bytecode at the canonical
  address, deploys the seven contracts, creates one vault/mandate, mints the position, funds escrow,
  registers three keepers and writes `deployments/local.json`.
- Env: one root `.env`, generated by `scripts/local-env.mjs`; `.env.example` documents every variable.
- Docs: README plus 17 documents under `docs/` (reference, design, testing, security, provenance).

## 4. PRD v1.1 conformance (V1 scope)

| PRD requirement | Status | Notes |
| --- | --- | --- |
| One LP creates a managed v4 position | Implemented | local demo + frontend wizard |
| One mandate stored onchain | Implemented | `MandateRegistry` |
| Three keepers submit proposals | Implemented | round 17 evidence, three distinct wallets |
| Invalid proposal rejected | Implemented | stored `Rejected` with reason codes; UI shows them |
| Deterministic selection | Implemented | integer scoring + tie-breakers |
| Real PositionManager migration | Implemented | NFT 5 → 6, ticks 1980…4380 |
| Hook validates modification | Implemented | 8 authorizations recorded through the real PoolManager |
| Pay only after execution | Implemented | escrow payout in the execution tx; `rewardPaid` |
| LP pause and exit | Implemented | pause/resume live; exit covered by 7 tests |
| Keeper stake + reputation | Implemented | available/locked stake, counters |
| Indexer/API/frontend reconciliation | Implemented | provenance envelope, reconciliation counters |
| Mandate constraints (width, centre, drift, slippage, reward, cooldown) | Implemented | all enforced in filter + recheck |
| Multiple pools | Not implemented | factory can allowlist additional pools; no product flow, single pool seeded |

## 5. Roadmap items already present in V1 (PRD §31)

Worth recording because they are often quoted as "future" work:

| Item | Present? | Where |
| --- | --- | --- |
| Lock/bond system | Yes, partial | selection bond lock/release, expiry slashing (`KeeperRegistry`) |
| Slashing for attributable non-performance | Yes, bounded | `recordExpiry` + `expiryPenaltyBps` |
| Keeper service history | Partial | counters + success rate; no time-series |
| More strategy templates | Partial (demo only) | three fixed strategies, no per-mandate templates |
| Multiple pools | Infrastructure only | `setPoolSupport`, pool-key-aware hook/vault; no multi-pool UX or rounds |

Absent: commit-reveal/private proposals, TWAP/oracle drift, dynamic reward markets, per-mandate
allow/deny lists, fee analytics, external NFT delegation, event-driven monitoring, public keeper SDK,
portfolio management, cross-chain anything.

## 6. Known gaps (explicitly unverified)

1. **No RebalanceX deployment on Base Sepolia.** The official v4 addresses there are verified;
   RebalanceX contracts exist only on the local chain. A deployer key with 0.1 ETH is configured and
   the RPC answers, so the blocker is execution, not funding.
2. **No real browser-extension wallet test.** Every local write went through the development signer;
   MetaMask/Rabby/WalletConnect were not exercised, so chain-switch prompts, rejection handling and
   signature UX are unproven.
3. **Mobile not verified.** No viewport, touch or mobile-wallet testing was performed.
4. **Two-account isolation not verified.** A second LP vault/mandate exists from frontend testing, but
   no scripted two-account run proves that one account cannot see or act on another's data, and
   keeper-vs-LP role separation was never tested with independent real wallets.
5. **Production keeper operations unproven.** Three demo processes on one host; no restart, reorg,
   nonce-collision, RPC-failover or long-run soak evidence.
6. **No fork tests.** All integration evidence is against a freshly deployed local v4 stack.
7. **No frontend E2E tests.** No Playwright/Cypress suites exist; the build is the only automated
   frontend check.
8. **Escrow payout uniqueness is global per round id**, not per (mandate, round); acceptable today
   because round ids are global, but it constrains a future portfolio model.

## 7. Environment and deployment readiness

| Item | Current value | Consequence |
| --- | --- | --- |
| `CHAIN_ID`, `RPC_URL` | 84532, `http://127.0.0.1:8545` | all addresses in `.env` are the local Anvil set |
| v4 addresses | local PoolManager/PositionManager/StateView | a testnet switch must replace these with the verified Base Sepolia set (`docs/architecture.md` §5) |
| RebalanceX addresses | local addresses | must be replaced by a fresh deployment |
| `DEPLOYER_PRIVATE_KEY` | set; address `0x28FB…1F46`, 0.1 ETH on Base Sepolia | deployment is funded |
| `BASE_SEPOLIA_RPC_URL` | `https://sepolia.base.org` | reachable (chain 84532 confirmed) |
| `.env.bak` | present | stale copy; do not source it |

`DeployLocal.s.sol` is local-specific in three ways: it deploys MockERC20 tokens, installs Permit2
bytecode with `anvil_setCode`, and derives fixed demo values. A Base Sepolia deployment needs a
separate script or a network branch that skips the token/Permit2 steps (Permit2 already exists there).

## 8. Review: `scripts/check-abis.mjs`

The checker works and is worth keeping: it caught a real `uint24` vs `int24` drift. But it carries
redundancy and two latent correctness gaps.

### Redundant today

1. **The tuple branch in `canonical()` is unreachable.** None of the three ABI files contains
   `tuple(...)` or nested parentheses (checked by grep). The recursion
   `canonical(\`f(${inner})\`).slice(2, -1)` plus the `depth` tracker is dead weight for the current
   ABIs; a flat `split(",")` would produce identical results.
2. **It parses every JSON under `out/`**, including `out/build-info/**` (no `abi`, skipped after a
   full parse) and duplicated artifacts such as `out/MockERC20.sol/*.json` and
   `out/mocks/MockERC20.sol/*.json`. A Set hides the duplicates but tens of files are read and
   JSON-parsed for nothing.
3. **The `used` map stores a `Set` of source files** only to print extra lines on failure. A plain Set
   for matching plus a separate map for the failure report would be simpler.
4. **Hard-coded `SOURCES`** duplicates knowledge that a glob (`**/abis.ts`) already has; adding a
   fourth package with an `abis.ts` silently escapes the check.

### Latent bugs (not triggered today)

5. **Tuple arrays are canonicalised wrong in the compiled side**: `input.type.startsWith("tuple")`
   emits `(components)` and drops the `[]` suffix, so a `tuple[]` input would be compared against a
   used `(a,b)[]` and falsely reported missing.
6. **The name+types comparison is global**: a typo could match an unrelated contract's function with
   the same name and argument types. Scoping by contract would be stricter, but the three files do
   not say which contract each signature belongs to, so this is a design limit rather than a bug.

### Suggested cleanup (not applied)

Replace the tuple branch with a `splitTypes()` helper that always splits on top-level commas and
preserves `[]`; skip `out/build-info`; dedupe artifacts by `contractName` + source path; optionally
glob sources. The `returns` stripping is necessary and should stay.

## 9. Documentation drift found

| Document | Claim | Reality |
| --- | --- | --- |
| `docs/smart-contracts.md` §3.1 | "at most `MAX_LEGS` (4) legs" | `MAX_LEGS = 2`; an initial mint or rebalance uses one add and one remove leg, so 2 is correct and the doc is wrong |
| README / docs | "221 tests" | correct today (§2) |
| `docs/testing.md` §6–§12 | per-suite counts 19/9/39/45/35/56/12/6 | total 221 holds; minor suite naming drift in the log output |

Fixed: the `MAX_LEGS` line in `docs/smart-contracts.md`, and a "verified 2026-11-22" marker added to
the status sections. Nothing else was changed.

## 10. Reuse summary for V2

- **Reuse unchanged:** hook callback contract and permission flags, keeper registry economics,
  escrow primitive, scoring library semantics, indexer reconciliation pattern, API envelope,
  wallet/tx UI primitives.
- **Extend:** factory (portfolio vault), vault (N positions), coordinator (portfolio rounds),
  mandate registry (portfolio params + per-pool budgets), indexer/API/frontend (position arrays).
- **New:** cross-pool allocation and valuation module, risk-budget accounting, portfolio proposal
  schema, portfolio keeper strategy, multi-pool deployment + fork tests.

The detailed matrix, dependency order, compatibility constraints and proof obligations are in
[v2-implementation-plan.md](v2-implementation-plan.md).
