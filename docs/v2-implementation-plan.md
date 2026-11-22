# V2 implementation plan (portfolio-level management)

Planning document for PRD v1.1 §31 ("V2 — Portfolio-level management"), grounded in the code as it
exists on 2026-11-22. No V2 product code has been written. The architecture decision this plan
depends on is recorded in [adr-0001-portfolio-architecture.md](adr-0001-portfolio-architecture.md);
where the two differ, the ADR wins. The V1 baseline is audited in
[v1-implementation-audit.md](v1-implementation-audit.md).

## 1. What the PRD asks for

> **V2 — Portfolio-level management**
> - Multiple positions managed under one LP mandate.
> - Cross-pool capital allocation.
> - Strategy risk budgeting across pools.
> - Portfolio-level keeper competition.
>
> Cross-chain management and portfolio reallocation should only be introduced after the single-position lifecycle and execution safety are proven.

Two readings matter for sequencing:

1. **"Multiple positions under one mandate" is the enabling change.** The other three bullets are
   meaningless until a mandate can address more than one position.
2. **"Cross-chain … only after…"** is a gate, not a V2 item. V2 stays on one chain. Cross-pool is in
   scope; cross-chain is not.

## 2. The three V1 constraints that make V2 a new layer, not a parameter change

These are verified in code, and each one blocks a naive extension:

| Constraint | Where | Why it blocks V2 |
| --- | --- | --- |
| Mandate id **is derived from the vault**, and the factory allows one vault per mandate id | `MandateRegistry.createMandate` reads `positionVault.mandateId()`; `PositionVaultFactory.createVault` reverts with `MandateAlreadyUsed` | a portfolio cannot be "one mandate, several vaults" without breaking mandate identity and the escrow/coordinator keying |
| A vault holds **one pool key and one NFT** | `PositionVault` stores `_poolKey`, `positionTokenId`, `currentTickLower/Upper` | N positions need a new custody model or N vaults per mandate |
| A round is **one vault, one pool, one range** | `RebalanceCoordinator.Round {vault, poolId, referenceTick, selectedProposalId}`; `executeProposal` returns one `newTokenId` | portfolio competition needs a proposal that spans positions, and a round that can settle partially or atomically |

Also relevant: `MAX_LEGS = 2` and the hook's 96-byte data (`vault, executionId, action`) carry no
pool id — the pool is taken from the callback key, and the vault authorizes only its own pool. A
multi-pool vault therefore cannot reuse `PositionVault.isOperationAuthorized` unchanged.

## 3. Feature-gap matrix against PRD §31

Legend — **Reuse**: works as-is for V2. **Extend**: same contract/ABI grows. **New**: separate
component required.

| # | V2 capability | V1 today | Required change | Class | Main risk |
| --- | --- | --- | --- | --- | --- |
| 1 | Multiple positions under one mandate | 1 vault = 1 pool = 1 NFT (`PositionVault.sol`) | Portfolio custody contract holding N PositionManager NFTs, or N vaults under a portfolio mandate; new mandate id namespace | **New** custody + **extend** factory/mandate | identity/back-compat of mandate ids; NFT accounting |
| 2 | Portfolio-level mandate | `MandateParams` are single-pool (width, centre, drift, caps) | Per-position params + portfolio-level caps/budgets; versioning must invalidate all bound proposals | **Extend** `MandateRegistry` (V2 variant) | struct growth vs EIP-170 and UI decoding |
| 3 | Portfolio rounds & proposal schema | `ProposalData` = one range + reward | Proposal = vector of `{poolId, tickLower, tickUpper, maxTickDrift, weight}` + total reward | **New** `PortfolioCoordinator` (or library-heavy extension) | bytecode size, atomicity, partial failure |
| 4 | Cross-pool capital allocation | none; position liquidity is preserved exactly on migration | Allocation plan (target weights), swap legs between currencies, slippage bounds, valuation unit | **New** allocation module + execution actions | valuation without oracle; MEV; Permit2/currency settlement |
| 5 | Strategy risk budgeting | single `maxAmount0/1`, width and centre bounds | Per-pool exposure caps, per-token caps, budget consumption over time, breach checks before execution | **Extend** mandate + **new** budget accounting | accounting correctness under price moves |
| 6 | Portfolio-level keeper competition | one score per range; bond per round | Score aggregates per-position penalties + allocation deviation + total reward; bond sized to portfolio notional | **Extend** scoring/registry, **new** proposal validation | griefing via large vectors; gas per proposal |
| 7 | Portfolio escrow & payouts | one payout per round id, cap = single mandate cap | Portfolio budget with per-round and per-position payouts; still one settlement per round | **Extend** `RewardEscrow` semantics (new deployment) | double-pay and rounding across positions |
| 8 | Hook enforcement for N positions | authorizes exact legs for one vault/pool; `MAX_LEGS = 2` | Authorize a batch of legs across pools, still replay-proof; either a V2 hook or a V2 authorization registry | **Extend/New** hook (ABI-compatible where possible) | leg-window and cross-pool replay |
| 9 | Indexer/API portfolio model | mandate → one vault, one pool; rounds carry single vault | mandate → positions[]; rounds → allocation snapshot; keep V1 endpoints working | **Extend** schema/endpoints (additive) | state migration and API versioning |
| 10 | Frontend portfolio flows | 9 routes, single position per mandate | Portfolio dashboard (N positions), allocation view, portfolio proposal/round views; V1 routes unchanged | **Extend** UI + **new** views | wallet/mobile matrix still unverified |
| 11 | Keeper agents for portfolios | discover mandates, propose one range, execute | monitor N pools, build allocation-aware vectors, execute portfolio rounds, handle partial fills | **Extend** agents, **new** strategy interface | race conditions, gas, liveness |
| 12 | Deployment & ops | one pool, one vault, local only | multi-pool deployment, per-pool allowlist, testnet deploy, fork tests, keeper soak | **Extend** scripts, **new** testnet runbook | no Base Sepolia deployment exists yet |

### Reuse unchanged

- `RebalanceXHook`'s permission flags, caller checks and event shape (a V2 hook can extend data
  without changing how the PoolManager calls it).
- `KeeperRegistry` economics: stake split, cooldown, bond lock/release, counters, jailing.
- `RewardEscrow` primitive (budget per key, one payout per round id) if keyed by a portfolio id.
- `ScoringLib` penalty arithmetic; portfolio scoring can aggregate per-position penalties with the
  same 1e18 scaling.
- Indexer reconciliation pattern, API provenance envelope, tx/wallet UI primitives, local demo scripts.

### Must be implemented separately (do not modify V1 deployments)

- `PortfolioVault` (or equivalent custody) with N NFTs and multi-pool authorization.
- `PortfolioCoordinator` (portfolio rounds, vector proposals, allocation execution).
- Allocation/valuation module (swap legs, weight deviation, slippage accounting).
- `RebalanceXHookV2` **only if** authorization cannot be expressed through the existing factory
  interface; otherwise a factory extension plus a hook pointed at the new factory.
- Portfolio indexer schema/API v2 surface and portfolio UI routes.

## 4. Dependency-ordered implementation plan

Each phase is independently shippable behind the previous one; no phase requires changing a deployed
V1 contract.

### Phase 0 — Proof spikes (no product code)

| Spike | Deliverable | Pass condition |
| --- | --- | --- |
| 0.1 Multi-position execution | Foundry test: one `modifyLiquidities` batch that closes 2–4 positions across 2 pools through the real PositionManager | succeeds, gas measured per position, hook sees every leg |
| 0.2 Hook authorization for N legs | prototype authorization registry returning approval for a set of `(vault, poolId, leg)` | replay across pools impossible; `MAX_LEGS` sizing decided |
| 0.3 Valuation without an oracle | written method + test using execution-time `sqrtPriceX96` and mandate slippage bounds | bounded deviation; no free mint/burn of value in a fuzz run |
| 0.4 Coordinator size | `forge build --sizes` estimate for portfolio logic in a new contract | < 24 KB with libraries, or split design confirmed |
| 0.5 Escrow/round accounting | model for one round paying N positions or one portfolio | no double pay; invariant candidate defined |

**Exit:** a short spike report appended to this document; go/no-go on the portfolio-vault design.

### Phase 1 — Portfolio custody and identity

- New `PortfolioVault` (owner, mandate id namespace, positions array, per-position `{poolKey, tokenId,
  ticks, liquidity}`), same status machine as V1 (Active/Paused/Exiting/Closed).
- Extend factory **additively**: `createPortfolioVault(...)`, register portfolio vaults, keep
  `isRegisteredVault` / `isLiquidityOperationAuthorized` semantics for V1 vaults.
- Portfolio mandate creation in a V2 registry (or a V2 version field) with per-position params.
- Initial mint for N positions (deposit per pool, bounded by mandate caps).

**Exit criteria:** N positions minted to one portfolio vault on a local multi-pool deployment; pause
and exit return every asset to the LP; V1 tests untouched and green.

Depends on: 0.1, 0.2, 0.4.

### Phase 2 — Portfolio rounds and keeper competition

- `PortfolioCoordinator` with a vector proposal type, hard filters per position, aggregate scoring,
  deterministic tie-breakers (portfolio reward, then earliest submission, then keeper).
- Execution settles all positions atomically where possible; partial settlement must be either
  impossible or explicitly accounted — decide in Phase 0.5.
- Bond/slashing rules for a portfolio round; one payout per round from the portfolio escrow budget.
- Keeper agent extension: discover portfolio mandates, propose vectors, execute selected vectors.

**Exit criteria:** three keepers propose portfolio vectors; deterministic winner; every position
migrates in one transaction; payout and reputation update; a rejected vector leaves state unchanged.

Depends on: Phase 1, 0.5.

### Phase 3 — Cross-pool capital allocation

- Allocation plan in the proposal (`targetWeightBps` per position) with a bounded deviation score.
- Execution actions: withdraw from overweight positions, swap to target currencies through a
  configured router, mint underweight positions; all inside the same mandate slippage/caps.
- Valuation rule pinned to execution-time pool state; no external oracle introduced.

**Exit criteria:** fuzz/invariant test proving portfolio value conserved within the documented
rounding/slippage budget across allocations; hook authorizes every leg; exit still restores assets.

Depends on: Phase 2, spike 0.3.

### Phase 4 — Risk budgeting

- Mandate-level budgets: per-pool exposure cap, per-token cap, max allocation turnover per round,
  drawdown-style guard if adopted.
- Pre-execution checks in the coordinator; budget consumption accounting and views for the UI.
- Violation paths: reject proposal vs revert execution, with tests for both.

**Exit criteria:** invariant that no execution exceeds a budget; UI shows budget usage; malicious
proposal cannot bypass via rounding or ordering.

Depends on: Phase 3.

### Phase 5 — Application surfaces

- Indexer: positions arrays, allocation snapshots, portfolio rounds; keep V1 fields populated for
  existing mandates (additive schema version).
- API: `/api/portfolios/...` plus existing routes; provenance envelope unchanged.
- Frontend: portfolio dashboard, allocation editor, portfolio round comparison; V1 pages untouched.

**Exit criteria:** an LP can create, fund, monitor, pause and exit a portfolio; keepers can compete;
API and chain state agree after reconciliation.

Depends on: Phase 2 (read-only surfaces can start after Phase 1).

### Phase 6 — Deployment, operations, hardening

- Multi-pool local deployment script + seeded portfolio demo.
- Base Sepolia deployment (deployer funded, RPC verified) with explicit env switch.
- Fork tests against Base Sepolia; two-account isolation; real browser-extension wallet; mobile
  viewport; keeper restart/soak and RPC-failure drills.

**Exit criteria:** documented testnet addresses and tx hashes; fork suite green; operations checklist
signed off. Cross-chain remains out of scope until this phase is complete.

## 5. Contracts that must remain backward-compatible

These are consumed by deployed V1 contracts, the indexer, the API, the agents or the UI. V2 is
additive: new deployments, no upgrades to these.

1. **`RebalanceXHook`** — callback names/signatures, `getHookPermissions`, the 96-byte hook-data
   layout `(address vault, bytes32 executionId, uint8 action)`, `LiquidityAction` values and the
   `LiquidityModificationAuthorized` event topics/ordering. External tooling and the indexer read it.
2. **`PositionVaultFactory` authorization surface** — `isRegisteredVault(address)`,
   `isSupportedPool(PoolId)`, `isLiquidityOperationAuthorized(LiquidityOperation)`, and the
   `VaultCreated` event. The deployed hook pins this interface; a V2 factory must either keep it or
   ship with its own hook.
3. **`PositionVault`** — status enum values, `isOperationAuthorized`, `positionLiquidity()`,
   `currentTickLower/Upper()`, `poolKey()/poolId()`, `mandateId()`, exit/withdraw behaviour. V1
   mandates and the UI read these.
4. **`MandateRegistry` identity and views** — `mandateId == vault.mandateId()`, `getMandate` struct
   field order, `isRangeAllowed`, `isVersionCurrent`, `canOpenRound`, `isCooldownActive`,
   `proposalDeadline`, and `MandateCreated`'s indexed fields. Escrow and coordinator key off these.
5. **`RewardEscrow`** — `payKeeper(bytes32 mandateId, uint256 roundId, address keeper, uint256
   amount)`, `escrowOf`, `rewardPaid(roundId)` one-shot semantics, and the three escrow events.
6. **`KeeperRegistry`** — operator functions (`lockBond`, `releaseBond`, `recordExecution`,
   `recordExpiry`), `Keeper` struct field order (decoded in TypeScript), `isEligible`,
   `successRateBps`, and event signatures.
7. **`RebalanceCoordinator`** — `Round` / `Proposal` / `ScoreBreakdown` field order, `getRound`,
   `getProposal`, `activeRoundOf`, and the eight round/proposal events consumed by the indexer.
8. **Existing deployment addresses** — V1 contracts stay live and serve the V1 UI/API; V2 must not
   require re-seeding V1 data or rewriting the snapshot.

## 6. Risks requiring technical proof before implementation

| # | Risk | Why it could invalidate the design | Proof required | Blocking phase |
| --- | --- | --- | --- | --- |
| R1 | Atomic multi-position/multi-pool execution | PositionManager actions are per-pool; hook approvals are per-leg; `MAX_LEGS = 2` today | spike 0.1/0.2 with gas + replay tests | 1 |
| R2 | Valuation and allocation without an oracle | swapping between currencies to "allocate" can destroy value if weights are computed wrong or prices move | fuzz invariant on portfolio value + slippage bounds | 3 |
| R3 | Coordinator bytecode limit | V1 coordinator is ~23.7 KB; portfolio logic will not fit | `forge build --sizes` on a library-split prototype | 0/2 |
| R4 | Round atomicity vs partial failure | a portfolio round that half-executes is worse than a failed one | explicit settle-all design + failure tests | 2 |
| R5 | Escrow/payout accounting | one payout per round is assumed by V1 escrow and tests | model + invariants before coding | 0.5/2 |
| R6 | Bond sizing and slashing fairness | a portfolio round risks more capital than a single-position bond covers | economic parameter study + tests for griefing | 2 |
| R7 | Hook replay across pools | same `executionId` could authorize a second pool's leg | exact-match authorization test with two pools | 1 |
| R8 | Indexer schema migration | additive fields can silently break V1 consumers | versioned snapshot + rebuild test | 5 |
| R9 | Keeper liveness at portfolio scale | more legs per round, longer execution, higher gas | soak test, gas ceiling policy, retry semantics | 2/6 |
| R10 | Unverified client matrix | extension wallets, mobile and two accounts were never tested, even in V1 | manual + automated matrix on the testnet build | 6 |
| R11 | No testnet evidence | local-only integration has hidden deployment risks (Permit2, pool creation, hook mining) | Base Sepolia deploy + fork suite | 6 |
| R12 | PRD gating on cross-chain | introducing reallocation across chains early violates the stated gate | keep cross-chain explicitly out of V2 scope | — |

## 7. What V2 explicitly does not do

- No cross-chain management or cross-chain reallocation.
- No arbitrary external PositionManager NFTs, shared vaults or delegated non-custodial positions.
- No ERC-4626 share tokenisation, leverage or borrowed liquidity.
- No arbitrary executable strategy marketplace; proposals remain declarative ranges/weights.
- No predictive model: scoring stays deterministic and auditable.

## 8. Suggested order of record

1. Land Phase 0 spikes and append the report here.
2. Freeze the V2 interfaces (`PortfolioVault`, `PortfolioCoordinator`, proposal vector, budget views)
   and the additive indexer schema.
3. Implement Phase 1 → 2 with tests before any allocation logic.
4. Only then Phase 3 (allocation) and Phase 4 (risk budgets).
5. Ship Phase 5 UI alongside the API, and Phase 6 deployment last.

Any change to the backward-compatibility list in §5 is a breaking change and needs its own migration
plan; the V1 contracts are treated as frozen.
