# V2 portfolio data model and interfaces

Status: **Phases 1 and 2 implemented** (factory creation, custody, child-vault membership,
configuration, authorization context; portfolio rounds, proposal scoring and keeper execution).
`PortfolioVault.executePlan` delegatecalls `PortfolioExecutionModule`, which performs the whole
multi-pool batch against the vault's slot-0 storage.

Related: [ADR-0001](adr-0001-portfolio-architecture.md) (decision and feasibility gas),
[V2 implementation plan](v2-implementation-plan.md), [smart contracts](smart-contracts.md).

## 1. Scope

A **portfolio** is one LP-owned management relationship that contains multiple managed liquidity
positions. Each position is a single-pool PositionManager NFT held by the portfolio vault. The
portfolio exists so that:

- one mandate and one risk budget cover every position;
- one transaction can move liquidity across pools without ERC20 transfers between contracts;
- one keeper competition prices a complete, portfolio-wide plan;
- the indexer and frontend can identify every position by the same tuple as before.

Phase 1 deliberately excludes: portfolio rounds, keeper scoring, plan execution, cross-pair swaps,
and any ERC20 transfer path other than owner withdrawal.

## 2. Position identity

A position is always identifiable by five values:

| Field | Meaning |
| --- | --- |
| `vault` | Custody contract holding the NFT. For Phase 1 this is the portfolio vault itself. |
| `mandateId` | Mandate governing the position (the portfolio mandate). |
| `poolId` | v4 pool id (`keccak256(abi.encode(PoolKey))`). |
| `tokenId` | PositionManager ERC-721 id. |
| tick range | `tickLower`, `tickUpper`, plus `liquidity` and `epoch` for state. |

`positionId = keccak256(abi.encode(portfolioId, poolId, tokenId))` is the stable offchain key.
`vault` is stored per position rather than assumed, so the identity tuple survives a future move to
external child vaults; Phase 1 writes `address(this)`.

Rationale for one portfolio vault rather than parent + child vaults is in
[ADR-0001 §4](adr-0001-portfolio-architecture.md): independent child vaults are separate
PositionManager lockers, so their deltas cannot net inside one batch and a rebalance across them
would need ERC20 transfers plus two hook contexts.

## 3. Data model

Types live in [`backend/contracts/src/portfolio/PortfolioTypes.sol`](../backend/contracts/src/portfolio/PortfolioTypes.sol).

### Portfolio

```solidity
struct PortfolioView {
    bytes32 portfolioId;
    address owner;
    bytes32 mandateId;
    Status status;          // None, Active, Paused, Exiting, Closed
    uint32 version;          // config/mandate version
    uint32 membershipVersion;
    bytes32 membershipHash;
    uint64 createdAt;
    uint64 updatedAt;
    uint256 activeRoundId;   // 0 when idle (Phase 2)
    uint8 positionCount;
}
```

- `portfolioId` is derived offchain as `keccak256(abi.encode(owner, mandateId, salt))` and bound at
  registration; the vault takes it as a constructor argument.
- `version` starts at 1 and increments on every allocation, risk-budget, competition or mandate
  change. It is the staleness key for plans.
- `membershipVersion` starts at 1 and increments on every structural membership change.
- `status` transitions: `Active → Paused → Active`, `Active|Paused → Exiting → Closed`. `Exiting` is
  reserved for the Phase 2 multi-transaction path; Phase 1 `exitAll` is atomic and goes straight to
  `Closed`.

### Position

```solidity
struct Position {
    bytes32 positionId;
    address vault;
    bytes32 mandateId;
    PoolId poolId;
    address currency0;
    address currency1;
    uint256 tokenId;
    int24 tickLower;
    int24 tickUpper;
    uint128 liquidity;
    uint32 epoch;
    uint16 targetWeightBps;
}
```

`targetWeightBps` is the per-position weight from the last allocation configuration (0 until set).
`currency0`/`currency1` are cached from the pool key so `exitAll` can build `CLOSE_CURRENCY` actions
without an extra pool-key lookup.

### Allocation

```solidity
struct Allocation {
    uint16[] targetWeightBps;      // one per slot, empty until set, sum = 10_000
    uint16 maxWeightDeviationBps;
    uint32 updatedAt;
}
```

Weights apply only to positions sharing a currency pair (same-pair multi-pool), because relative
value between two different pairs needs an oracle. Token-unit caps are the cross-pair mechanism.

### Risk budget

```solidity
struct RiskBudget {
    uint128 maxAmount0PerPosition;
    uint128 maxAmount1PerPosition;
    uint256 maxPortfolioAmount0;
    uint256 maxPortfolioAmount1;
    uint16 maxTurnoverBps;
    uint16 maxWeightDeviationBps;
    uint8 maxPositions;
}
```

All hard limits are token units; no price is implied. `maxPositions` is additionally capped by the
registry's gas-measured maximum (4).

### Portfolio mandate and risk budget

`PortfolioMandateRegistry` is the authoritative portfolio-level rulebook: one record per
`portfolioId`, owned by that portfolio's LP. It is a rulebook, not custody — it never holds tokens
and never calls PositionManager. `PortfolioVault.riskBudget` stays as the runtime guard used by the
direct `allocate` call; the mandate is the portfolio-wide budget that `validatePlan` enforces across
every position in a plan.

| Field | Unit | Rule |
| --- | --- | --- |
| `maxActivePositions` | count | `1..registry.maxPositions()` (4); a plan must have exactly this many or fewer positions |
| `maxAmount0PerPosition` / `maxAmount1PerPosition` | token units | `> 0`; each planned position's `amount0`/`amount1` must fit, and each must also cover the position's capital bound |
| `maxPortfolioAmount0` / `maxPortfolioAmount1` | token units | `> 0` and `>=` the per-position cap; the sum over the plan must fit |
| `permittedPools[]` | pool ids | `1..16` unique **registered** pools; every planned slot's pool must be a member |
| `poolMaxAmount0[]` / `poolMaxAmount1[]` | token units | parallel to `permittedPools`, `> 0` and `<=` the portfolio cap; the per-pool sum in a plan must fit |
| `targetWeightBps[]` | basis points (10,000 = 100 %) | empty, or exactly `maxActivePositions` entries summing to 10,000 |
| `maxWeightDeviationBps` | basis points | `<= 10,000`; with targets, a planned slot weight must sit in `target ± deviation` |
| `maxKeeperReward` | token units | the plan's `requestedReward` must fit |
| `proposalWindowSeconds` | seconds | `1..30 days`; how long proposals may be solicited |
| `executionWindowSeconds` | seconds | `1..30 days`; also bounds a plan deadline from validation time |
| `cooldownSeconds` | seconds | `0..30 days` between recorded executions |
| `status` | enum | `Active`, `Paused`, `Closed` (`None` before creation) |
| `version` | `uint32` | starts at 1, increments on every update |
| `portfolioId`, `owner`, `vault` | identity | set at creation; the owner must equal `vault.owner()` |
| `createdAt`, `updatedAt`, `lastExecutedAt` | unix seconds | `lastExecutedAt` is 0 until the coordinator reports an execution |

Every limit is an integer token amount or basis-point share. No oracle, price feed or USD value is
read anywhere, so the budgets are deterministic for any pair of arbitrary decimals: token amounts
are only compared with token amounts of the same currency, and percentages are only compared with
percentages. A portfolio whose two currencies have different decimals simply needs budgets expressed
in each currency's own units.

Creating a mandate requires the caller to equal the vault's `owner()` and the portfolio to be
registered. `updateMandate`, `pauseMandate`, `resumeMandate` and `closeMandate` are owner-only;
updates are blocked while `activeRoundId != 0`, and `Closed` is terminal. Closing or pausing a
mandate never touches custody: the LP can still `exitAll` and withdraw.

**Versioning and stale proposals.** A plan binds `mandateVersion`, `portfolioVersion` (the vault's
configuration version), `membershipVersion` + `membershipHash`, `roundId` and `keeper`, all inside the
plan hash. `updateMandate` bumps `mandateVersion`; `setAllocation`/`setRiskBudget` and membership
changes bump the vault fields. Any membership, permitted-pool or risk-budget change therefore
invalidates in-flight proposals through `STALE_MANDATE`, `STALE_PORTFOLIO` or `STALE_MEMBERSHIP`, and
a new round invalidates them through `STALE_ROUND`, without a history table: only the live value can
match. An edit after scoring is caught by `PLAN_HASH_MISMATCH`, and a plan presented against another
portfolio by `PORTFOLIO_ID_MISMATCH`.

**Adding, removing and replacing positions.** Adding goes through `PortfolioVault.addPositions`:
owner-only, idle, at most 4, one pair, enabled pools, and each new position must land in the
mandate's permitted set and inside `maxActivePositions` or the next plan is rejected. Phase 1 has no
per-slot removal; unwinding is portfolio-wide through `exitAll`. Replacing a position is therefore
an add of a new slot (while capacity exists) followed by a full exit/re-create when capacity is
needed; every membership change bumps `membershipVersion` and `membershipHash` and invalidates plans.

`proposalWindowSeconds` is stored and bounded here; opening and closing the actual proposal window is
the Phase 2 coordinator's call. `executionWindowSeconds` is already enforced by `validatePlan`
(deadline must lie in `now .. now + executionWindow`), and `cooldownSeconds` is anchored by
`recordExecution`.

**Enforcement boundary.** Plan validation enforces the mandate over the whole position vector: count,
per-position caps, per-pool sums, portfolio sums, permitted pools, weight band and weight sum, reward
cap, deadline and all three versions. The custody-level guards stay in place underneath: pair
invariant, pool registration/enablement, the 4-position bound and the vault's per-position risk
budget on direct `allocate`. A direct controller `allocate` is bounded by the vault `RiskBudget`;
mandate budgets apply to plan-driven allocation, which is the Phase 2 path.

### Proposal model

V1's proposal is one new range. A V2 portfolio proposal is a **complete plan over the whole managed
position set**: every live slot appears exactly once, and each leg states the range, the reference
price, the drift budget, the target weight, the target capital and the token amounts that capital
needs.

```solidity
struct PortfolioPlan {
    bytes32 portfolioId;         // portfolio this plan belongs to
    uint32 mandateVersion;       // mandate rules it was scored against
    uint32 portfolioVersion;     // vault configuration version (allocation + risk budget)
    uint32 membershipVersion;    // position-set version
    uint256 roundId;             // portfolio round it was scored for
    address keeper;              // keeper that produced the plan
    bytes32 membershipHash;      // commitment to the position set (pools, token ids, child vaults)
    bytes32 planHash;            // commitment to every other field; see below
    PositionPlan[] positions;    // one leg per live slot, no gaps and no duplicates
    uint256 requestedReward;     // keeper reward, capped by the mandate
    uint64 proposalDeadline;     // last moment the proposal may be accepted for scoring
    uint64 executionDeadline;    // last moment an accepted plan may execute
}

struct PositionPlan {
    uint8 slot;
    address vault;               // vault that must currently hold the slot
    int24 tickLower;
    int24 tickUpper;
    int24 referenceTick;         // tick the range was chosen against
    uint24 maxTickDrift;         // permitted drift from the reference, at most the range width
    uint16 targetWeightBps;
    uint128 targetLiquidity;     // capital the plan wants in the slot (0 closes it)
    uint128 amount0;             // declared token0 need; never trusted
    uint128 amount1;             // declared token1 need; never trusted
}
```

**What a proposal binds to.** Every field above is a binding, and each one is checked against live
state before any budget is trusted: the portfolio id (a plan for one portfolio is rejected by any
other), the three version fields, the round (must equal `activeRoundId`), the keeper (covered by the
hash; keeper *eligibility* belongs to the coordinator's keeper registry, not to the plan), the
membership hash, and — per leg — the custody vault that currently holds that slot. `proposalDeadline`
must lie in `now .. now + proposalWindowSeconds` and `executionDeadline` in
`proposalDeadline .. now + executionWindowSeconds`, so a plan can never be scored after it stopped
being fresh or executed after its window closed. Both deadline failures share `DEADLINE_INVALID`, and
`_validateParams` requires `executionWindowSeconds >= proposalWindowSeconds`: a shorter execution
window could otherwise make a valid proposal deadline unsatisfiable.

**Full coverage, no ambiguity.** `positions.length` must equal `vault.positionCount()`, be at most the
mandate's `maxActivePositions` and at most the hard cap `MAX_PLAN_POSITIONS = 4`. Each slot must be in
range, appear exactly once, and name the vault that holds it. A partial plan cannot express what
happens to the slots it omits, so it is rejected (`POSITION_COUNT`) instead of being executed as a
fragment — and the same code covers an oversized plan, since more than four legs cannot describe a
portfolio either. An unknown slot is `SLOT_OUT_OF_RANGE`, a repeated one `DUPLICATE_SLOT`, and a slot
whose custody vault no longer matches is `POSITION_NOT_MEMBER`. The mandate is not repeated per leg:
one portfolio has one immutable mandate, already bound by `mandateVersion`.

**Range and reference.** `tickLower < tickUpper`, both inside `TickMath` bounds (`RANGE_INVALID`).
`referenceTick` must lie inside the planned range and `maxTickDrift` may not exceed the range width, so
the reference cannot sit outside the range it justifies and the drift budget is never wider than the
position itself (`REFERENCE_TICK_INVALID`).

**Deterministic plan hash.** `planHash` is the commitment `PortfolioTypes.hashPlan` builds from every
other field: one `keccak256(abi.encode(...))` over the header (`portfolioId`, versions, `roundId`,
`keeper`, `membershipHash`, reward, both deadlines), then one `keccak256(abi.encode(previous, <leg
fields>))` per leg in plan order. Because the header commits to the portfolio, round and keeper, a
plan cannot be replayed against another portfolio or round or presented under another keeper's name;
because the leg count is folded in, no two different plans share a hash. `validatePlan` recomputes it
and returns `PLAN_HASH_MISMATCH` on any edit after scoring, including a forged `planHash` field.
`PortfolioMandateRegistry.planHash(plan)` exposes the same value for keepers and the frontend.

**No free-form strategy text.** The structs contain no strings, notes or strategy metadata. A
proposal's permissions come only from the numeric fields above, so prose in an API payload or a
description field can never influence what executes. Offchain descriptions are display data and are
not part of the hash.

**Check order** (first failing check wins, so a reason code is stable): portfolio id, portfolio
liveness, mandate and vault liveness, `mandateVersion`, `portfolioVersion`, `membershipVersion` +
`membershipHash`, `roundId`, `planHash`, reward cap, proposal and execution deadlines, coverage and
hard size cap, slot range/duplicates, then per leg: membership, range, reference/drift, liquidity
domain, capital bound, per-position cap, weight band, permitted pool; then per-pool sums, portfolio
sums and the weight sum.

`activeRoundId` in `PortfolioView` is the portfolio-level round pointer. It is 0 in Phase 1 and
nonzero only while a round is open in Phase 2; plans are validated *during* a round, so an open round
is never itself a rejection reason — only a round mismatch is.

`amount0`/`amount1` are not trusted declarations. `validatePlan` computes each leg's worst-case
capital from `max(position.liquidity, targetLiquidity)` over the planned range
(`PortfolioAllocationLib.effectiveAmountBounds`) and rejects a leg that declares less
(`UNDER_DECLARED_AMOUNT`). The current-liquidity side stops a cheap declaration from hiding existing
capital; the `targetLiquidity` side stops a growth plan from allocating capital it never declared, so
new deposits cannot be pushed past a pool or portfolio budget by a plan scored against today's small
position. The allocation and risk arithmetic lives in
[`PortfolioAllocationLib`](../backend/contracts/src/portfolio/PortfolioAllocationLib.sol), documented
in [portfolio-allocation.md](portfolio-allocation.md); it is not part of `RebalanceCoordinator`.

Scoring is a second library, [`PortfolioScoringLib`](../backend/contracts/src/portfolio/PortfolioScoringLib.sol),
which ranks validated plans on allocation deviation, range width, centre deviation, reward and
risk-budget utilisation. It is linked rather than inlined, and documented in
[portfolio-scoring.md](portfolio-scoring.md). Round competition lives in the separate
[`PortfolioCoordinator`](../backend/contracts/src/PortfolioCoordinator.sol) (V1 `RebalanceCoordinator`
untouched), documented in [portfolio-coordinator.md](portfolio-coordinator.md): it snapshots mandate,
portfolio and membership versions at open, stores the scoring breakdown per proposal, and re-checks
versions, membership, current pool ticks, keeper eligibility and reward funding immediately before
execution.

## 4. Interfaces

| Interface | Responsibility |
| --- | --- |
| [`IPortfolioFactory`](../backend/contracts/src/interfaces/IPortfolioFactory.sol) | the only portfolio creation path; owner-scoped counts, creation pause |
| [`IPortfolioRegistry`](../backend/contracts/src/interfaces/IPortfolioRegistry.sol) | factory-only registration, vault lookup, owner-scoped lists, hook/PoolManager/PositionManager/Permit2 addresses, supported-pool registry (full-key validation, duplicates, deactivation), max positions |
| [`IPortfolioMembership`](../backend/contracts/src/interfaces/IPortfolioMembership.sol) | `positionCount`, `positionAt`, `positions`, `membershipHash`, `membershipVersion`; add/remove/update events |
| [`IPortfolioAllocation`](../backend/contracts/src/interfaces/IPortfolioAllocation.sol) | allocation reads, per-slot weight, owner-only `setAllocation` |
| [`IPortfolioRiskBudget`](../backend/contracts/src/interfaces/IPortfolioRiskBudget.sol) | risk-budget read and owner-only `setRiskBudget` |
| [`IPortfolioProposalValidation`](../backend/contracts/src/interfaces/IPortfolioProposalValidation.sol) | stateless `validatePlan` and `planHash`; reason codes in `PortfolioPlanReasons` |
| [`IPortfolioExecution`](../backend/contracts/src/interfaces/IPortfolioExecution.sol) | coordinator-only `openRound`/`closeRound`/`executePlan`, `exitAll`, `deposit`, `withdraw`, status, active round, execution events |
| [`IPortfolioRewardEscrow`](../backend/contracts/src/interfaces/IPortfolioRewardEscrow.sol) | per-portfolio reward account: permissionless `deposit`, coordinator-only `payKeeper` (once per round), LP `refund` after closure |
| [`IPortfolioMandate`](../backend/contracts/src/interfaces/IPortfolioMandate.sol) | portfolio rulebook: create/update/pause/resume/close, budgets, permitted pools, weights, keeper limits, versioned `validatePlan` |
| [`IPortfolioVault`](../backend/contracts/src/interfaces/IPortfolioVault.sol) | aggregate custody surface: identity, membership, allocation weights, risk budgets, coordinator, `addPositions`, `allocate` |

`PortfolioTypes.PortfolioPlan` and `PositionPlan` are validated onchain by the mandate registry;
plan *execution* remains the Phase 2 coordinator's job.

## 5. Registration and membership

### Registration and creation

`PortfolioFactory.createPortfolio(mandateId)` is the only creation path:

1. `portfolioId = keccak256(abi.encode(msg.sender, mandateId, perOwnerNonce))`; the creator cannot
   choose the id, and another LP cannot pre-claim or reproduce it;
2. the factory deploys an EIP-1167 clone of one `PortfolioVault` implementation and calls
   `initialize(owner, registry, mandateId, portfolioId, childVaultFactory)`; initialization is
   callable only by the registry's factory and only once;
3. the factory calls `registry.registerPortfolio`, which reverts unless `msg.sender == factory`;
4. the registry stores the vault, the owner and an owner-scoped id list, then emits
   `PortfolioRegistered`; the factory emits `PortfolioCreated`.

Ownership is immutable: `owner` is set once at initialization and there is no transfer function.
Owner-scoped lookup (`portfoliosOf`, `portfolioCountOf`, `portfolioAt`) is keyed by that address; a
foreign LP sees an empty list and every vault mutation reverts `Unauthorized`.

`setCreationPaused(bool)` is admin-only. It blocks new creations only: existing vaults keep deposit,
configuration, pause/resume, membership and `exitAll` rights because those paths never call the
factory.

Clones keep the factory at 2,563 B runtime and the implementation at 24,475 B (101 B of EIP-170
headroom, via-IR); the mandate registry adds 17,781 B and the portfolio coordinator 20,583 B. Plan
execution is a delegatecall module (`PortfolioExecutionModule`, 8,595 B) sharing the vault's slot-0
layout with batch construction in the linked `PortfolioExecutionLib` (8,192 B), which is what keeps
the 24 KB implementation within the limit. The implementation constructor locks itself, so the
implementation address cannot be used as a portfolio.

### Supported pools

The registry is also the supported-pool configuration layer. It starts with no hook (the hook
constructor needs the registry address), so `setHook` must be called once before the first pool is
registered. `setHook` requires the address to encode exactly the before-add and before-remove
callback bits (`ALL_HOOK_MASK & hook == 0xA00`); anything else is a different hook contract.

`registerPool(PoolKey)` is admin-only and validates the complete key, not just the pool id:

| Check | Rule | Error |
| --- | --- | --- |
| Token ordering | both currencies non-zero and `currency0 < currency1` | `InvalidPoolKey` |
| Fee | static and `<= 1_000_000` (`LPFeeLibrary`) | `UnsupportedFee` |
| Tick spacing | `0 < tickSpacing <= TickMath.MAX_TICK_SPACING` | `InvalidTickSpacing` |
| Hook | `key.hooks == hook` | `UnsupportedHook` |
| PositionManager | `positionManager.poolManager() == poolManager` | `IncompatiblePositionManager` |
| Hook wiring | hook's `POOL_MANAGER`, `POSITION_MANAGER` and `AUTHORIZATION` match this registry | `IncompatiblePoolManager` / `IncompatiblePositionManager` / `IncompatibleHook` |
| Initialization | `StateLibrary.getSlot0(poolManager, key.toId())` has a non-zero sqrt price | `PoolNotInitialized` |
| Duplicate | the id is not already registered | `PoolAlreadyRegistered` |

A successful registration stores the full `PoolConfig { key, supported, initialized, registeredAt,
updatedAt }`, appends the id to `poolIds()`, marks it supported and locks the hook. Registration is
one-time per id: deactivating and re-registering is rejected. `setPoolSupport(key, bool)` only
toggles an existing registration (`PoolNotRegistered` otherwise).

Support and enablement are deliberately separate. `isSupportedPool` means *registered* and is the
surface the hook consults, so it stays true after deactivation; `isPoolEnabled` means *accepts new
liquidity* and is what `addPositions` and allocation destinations check. Deactivating a pool
therefore blocks new capital while keeping every existing position exitable — the hook still
authorizes removals, and the LP's `exitAll` keeps working.

A hook can never be retrofitted to an initialized pool. The pool id is
`keccak256(abi.encode(PoolKey))`, so it commits to the hook address. Describing an existing hookless
pool with the RebalanceX hook produces a different, uninitialized id, which fails the initialization
check; the hookless id fails the hook check. The PoolManager would also reject
`initialize` for an id that already exists, so there is no path that changes a pool's hook.

### Child-vault membership

A portfolio may list up to `riskBudget.maxPositions` (4) registered V1 vaults as child members.
Membership is a coordination relationship only: custody, NFT ownership and transfer rights stay with
the child vault's LP, and V1 vault behavior is unchanged.

`addChildVault(child)` requires all of:

- caller is the portfolio owner; portfolio is `Active` and has no open round;
- the child is not already a member and the bound is not reached;
- `IPositionVaultFactory(childVaultFactory).isRegisteredVault(child)` is true;
- `child.owner() == portfolio.owner()` (no cross-owner membership);
- `child.status() == Active`;
- the child's `poolKey()` currencies equal the portfolio's token pair.

The portfolio token pair is derived from its first position or first child vault. The first child
therefore establishes the pair when the portfolio is empty; every later position/child must match.
Adding or removing a child bumps `membershipVersion` and `membershipHash` but not `version`
(configuration version). Removal is swap-and-pop in slot order. Membership changes are blocked while
the portfolio is `Paused` or `Closed`.

### Position membership

`PortfolioVault.addPositions(MintRequest, deadline)` mints **one position per pool in a single
PositionManager batch**:

1. owner-only, `Active` only, no active round;
2. count `1..4`, total ≤ `riskBudget.maxPositions`;
3. every pool must be registered and enabled, and every range non-empty with non-zero liquidity;
4. approve both currencies to Permit2 and Permit2 to the PositionManager;
5. open one authorization context declaring every positive leg;
6. submit `MINT_POSITION × N + CLOSE_CURRENCY × 2N` in one `modifyLiquidities`;
7. verify every minted NFT is owned by the vault, record positions, bump membership version/hash,
   close the context.

`exitAll` declines every position and burns it in one batch, then closes both currencies. The batch
is built entirely from stored position data; no caller supplies a target, recipient or calldata.
Portfolio membership is retained after close for audit (`positionCount` stays, status is `Closed`).

`membershipHash = keccak256(abi.encode(poolIds[], tokenIds[], childVaults[]))` over slot order.
`membershipVersion` and the hash change together on every position or child-vault membership change.

### Capital allocation

The portfolio controller — the coordinator the LP appoints once with `setCoordinator` — may move
capital between two positions of the same portfolio with `allocate(AllocationRequest, deadline)`.
In the approved Option B custody model a position is a slot inside one `PortfolioVault`, so source
and destination are the same custody contract, the same LP owner and the same token pair. The vault
still checks all three instead of assuming them:

| Check | Enforcement |
| --- | --- |
| caller is the LP-authorized controller | `onlyCoordinator` (`_coordinator != 0 && msg.sender == _coordinator`) |
| portfolio is `Active` and idle | `idle` plus an explicit `Active` check; paused/rounded portfolios reject |
| both slots exist and differ | `InvalidPosition(slot)`, `AllocationSamePosition` |
| source and destination belong to this custody contract and mandate | `PositionVaultMismatch(slot)`, `PositionMandateMismatch(slot)` — one immutable owner, therefore the same LP |
| both positions use the portfolio pair | `TokenPairMismatch(slot)` |
| destination pool still enabled | `PoolNotEnabled(poolId)`; the source may be deactivated because removals stay allowed |
| moved liquidity < source liquidity (never zero, never a full drain) | `AllocationExceedsPosition(requested, available)` / `AllocationDrainsPosition()` — v4-core reverts a zero-delta update on an empty position, so a drained slot could not be burned by `exitAll` |
| increase amounts ≤ per-position caps | `AllocationExceedsBudget()` on `maxAmount0/1PerPosition` |
| deadline ≤ 30 minutes | `DeadlineTooLong()` |

Execution is one `modifyLiquidities` batch built from stored position data:
`DECREASE_LIQUIDITY(source) + INCREASE_LIQUIDITY(destination) + CLOSE_CURRENCY × 2`, under a single
`Rebalance` execution context with two unique legs. Settlement is always against the vault, so the
two pool currencies net inside the PoolManager: **there is no ERC20 transfer, no recipient and no
external target parameter anywhere in the path**. If the increase cannot be funded by the decrease
plus idle balance, the PositionManager settlement reverts the whole batch — that is the
available-balance bound. Stored `liquidity` is updated only after the batch succeeds; token ids,
slots, `membershipVersion` and the membership hash do not change. `CapitalAllocated` (per movement)
and `ExecutionClosed` are emitted, the context is closed, and the same execution id can never
authorize another call. The two PositionManager batches (`allocate`, `exitAll`) are `nonReentrant`;
`deposit`, `withdraw` and `addPositions` keep their existing guards (owner-only and a single-use
execution context) rather than carrying the reentrancy modifier as well.

Emergency exit is unaffected: `exitAll` is owner-only, needs no controller, works while paused and
works after a pool is deactivated because the hook checks registration, not enablement. The LP can
always close every position and withdraw both currencies; the controller can never withdraw, name a
recipient or move capital outside this vault.

## 6. Pool and token-pair relationships

- A portfolio may contain several pools. Each pool is an independent registration, so capital can
  be spread across fee tiers and tick spacings of one pair (for example 0.05 %/10, 0.30 %/60,
  1 %/200) in a single `addPositions` batch.
- **Token-pair invariant:** every position in a portfolio must use the same `(currency0, currency1)`.
  The pair is derived from the first existing position or child vault; an empty portfolio takes it
  from the first key in the request. Every later key — in the same batch or a later one — must match
  exactly, or `addPositions` reverts `TokenPairMismatch(index)`. Keys must be canonically ordered
  (`currency0 < currency1`, both non-zero) or revert `InvalidPoolKey(index)`.
- Every pool must be registered, currently enabled and use the registered hook; otherwise
  `addPositions` reverts `PoolNotEnabled` or `UnsupportedHook`. The vault re-checks the hook instead
  of trusting the pool id alone. Deactivation blocks new capital but never exits: the hook consults
  `isSupportedPool` (registration), while `isPoolEnabled` gates only new liquidity.
- Same-pair pools (identical `currency0`/`currency1`) may use weight budgets and weight tolerance.
- Different-pair positions are rejected by custody, so cross-pair allocation and generic swap
  routing are explicitly out of scope for this release. Supporting them later needs an ADR-0002
  swap-route proof; token-unit budgets alone do not justify mixing pairs.
- Currency ordering is inherited from the PoolKey; the vault never sorts or guesses.

Limitations of this release:

- **ERC20 pairs only.** A native-ETH currency (`address(0)`) is rejected at registration; the vault
  has no `msg.value` path.
- **Static fee tiers only.** Dynamic-fee pools are rejected (`UnsupportedFee`).
- **No pool initialization.** Pools must already be initialized with the RebalanceX hook; the
  registry verifies this and never calls `PoolManager.initialize`.
- **Admin-managed list.** Registration and deactivation are single-admin actions; there is no
  governance, timelock or per-portfolio allowlist. Support is global: any portfolio may use any
  enabled pool of its own pair.
- **Deactivation is forward-only.** It blocks new positions immediately but does not force-exit
  existing positions; the LP keeps `exitAll`.
- **No cross-pair allocation or swap routing.** Matching the pair is a hard requirement, not a
  heuristic; cross-pair plans need ADR-0002 before they can exist.

## 7. Authorization context (R1)

The existing hook bytecode is reused: `RebalanceXHook` takes `IRebalanceXAuthorization` in its
constructor, and `PortfolioAuthorizationRegistry` implements that interface. No V1 source change was
needed.

`openExecution(action, legs[])`:

- callable only by a registered portfolio (the vault);
- one open context per portfolio at a time;
- `1..4` legs, **unique** (pool, ticks, signed delta);
- every pool must be supported;
- `executionId = keccak256(portfolio, action, nonce, chainId)`;
- legs are stored, `ExecutionOpened` is emitted.

`isLiquidityOperationAuthorized` accepts an operation only if the portfolio is registered, the pool
is supported, the context is open, the execution id and action match, and the exact leg exists.

`closeExecution` clears id/legs. Replays of the same execution id are then rejected by the hook.
Within one open context, the registry is a `view` surface (it cannot consume a leg), so protection
is: unique legs + exact match + single open context + close-after-batch. Phase 2 will move to a
coordinator-owned context with a single batch per round, preserving this property.

Evidence: `test/PortfolioAuthorizationRegistry.t.sol`

| Test | Proves |
| --- | --- |
| `test_MultiPoolLegsAuthorizedForOneExecution` | both pool legs authorized for one execution id |
| `test_MultiPoolMintRunsThroughHookInOneBatch` | two pools mint in one batch; one hook approval per leg |
| `test_ClosedExecutionCannotBeReplayed` | the same calldata after close reverts with `LiquidityModificationNotAuthorized` |
| `test_ReplayIsRejectedEvenWithSameLegs` | an old/closed execution never authorizes, even with identical legs |
| `test_UndeclaredPoolLegIsRejected` | a wrong delta is not authorized |
| `test_OpenExecutionWithDuplicateLegsReverts` | duplicate legs rejected at open |
| `test_UnsupportedPoolCannotBeAuthorized` | unsupported pool rejected at open |
| `test_OnlyRegisteredPortfolioCanOpenExecution` | non-portfolio caller rejected |

Test-level gas from the Phase 1 suite (optimizer 44,444,444 runs, no via-IR, includes deposits and
approvals): two-pool mint test ≈ 1.54M; `exitAll` test ≈ 1.42M. The feasibility suite isolates four
mints at 864,775 gas (design rationale in ADR-0001 §10).

## 8. Position bound

`MAX_POSITIONS = 4` in both the registry and the vault, capped by the registry constructor
(`maxPositions ≤ 4`). Basis: ADR-0001 measured four mints at ≈ 864,775 gas and four positions with
two pools at ≈ 1.42–1.54M in the full custody path, comfortably below the block gas limit while
keeping plan calldata and hook leg arrays bounded. Raising the bound requires new gas measurements
and an ADR update, not a config change.

## 9. Events (indexer and frontend)

All are emitted by the vault unless noted. Portfolio id is indexed on every event.

| Event | Payload | Consumer |
| --- | --- | --- |
| `PortfolioCreated` (factory) | portfolioId, owner, vault, mandateId, nonce | discovery, creation receipt |
| `PortfolioRegistered` (registry) | portfolioId, owner, vault, mandateId | discovery |
| `FactoryUpdated` (registry) | factory | wiring audit |
| `CreationPausedUpdated` (factory) | paused | creation banner |
| `PoolRegistered` (registry) | poolId, currency0, currency1, fee, tickSpacing, hook | supported-pool config |
| `PoolSupportUpdated` (registry) | poolId, supported | pool picker, deactivation |
| `ChildVaultAdded` / `ChildVaultRemoved` | childVault, index | child list |
| `PositionAdded` | slot, positionId, poolId, tokenId, tickLower, tickUpper | position list, PnL |
| `PositionUpdated` | slot, tokenId, tickLower, tickUpper | range history (Phase 2) |
| `PositionRemoved` | slot, positionId, tokenId | Phase 2 |
| `AllocationUpdated` | targetWeightBps[], maxWeightDeviationBps | weights panel |
| `CapitalAllocated` | executionId, sourceSlot, destinationSlot, sourceLiquidity, destinationLiquidity | capital movements |
| `RiskBudgetUpdated` | RiskBudget | risk panel |
| `ExecutionOpened` / `ExecutionClosed` | executionId, action, legCount | execution timeline |
| `PlanExecuted` | executionId, activeRoundId | Phase 2 |
| `PortfolioStatusChanged` | status | lifecycle badge |
| `EmergencyExited` | positionsClosed | exit banner |
| `Deposited` / `Withdrawn` | currency, amount | balances |
| `ManagementPaused` / `ManagementResumed` | owner | controls |
| `CoordinatorUpdated` | coordinator | Phase 2 wiring |
| `PortfolioCreated`-style totals | registry snapshot via `portfolioView` | dashboard |
| `MandateCreated` / `MandateUpdated` / `MandatePaused` / `MandateResumed` / `MandateClosed` (mandate registry) | portfolioId, version | mandate lifecycle |
| `ExecutionRecorded` (mandate registry) | portfolioId, executedAt | cooldown accounting |

Indexer should treat `(portfolioId, membershipVersion)` as the cache key for membership and refetch
positions when it changes.

## 10. Safety boundaries

- **No arbitrary external calls.** The vault calls only the configured PositionManager and Permit2,
  with calldata it builds itself. There is no router, target or `call` parameter.
- **No arbitrary recipients.** `exitAll` settles to the vault (`CLOSE_CURRENCY` against the vault);
  `withdraw` transfers only to `owner`, only when `Closed`.
- **No arbitrary token list.** Pool currencies are exactly the two currencies of supported pools.
- **No portfolio logic in `RebalanceCoordinator`.** V1 coordinator/registry/vault/hook interfaces are
  untouched; V2 is a parallel set of contracts.
- **Owner-only configuration**, `idle`-guarded (no open round), with `version` bumps.
- **Explicit errors and events** for every rejection path; no silent fallbacks.
- `executePlan` is coordinator-only and reverts until the coordinator exists.

## 11. Errors

| Error | Source | Meaning |
| --- | --- | --- |
| `Unauthorized` | vault/execution | caller is not owner/coordinator/admin |
| `InvalidStatus` | vault | action not allowed in current status |
| `PositionLimitReached(max)` | membership | would exceed the gas-measured cap |
| `InvalidPosition(slot)` | membership | empty slot or invalid range/liquidity |
| `MembershipLocked` | membership | configuration while a round is open |
| `LengthMismatch` | execution | request arrays disagree |
| `DeadlineTooLong` | vault | deadline beyond 30 minutes |
| `InvalidAllocation` | allocation | weights do not sum to 10,000 or tolerance > 10,000 |
| `AllocationLengthMismatch` | allocation | weights not one per position |
| `InvalidRiskBudget` | risk | zero/over-cap budget |
| `PoolNotEnabled(poolId)` | execution module | a slot's pool is no longer enabled |
| `CreationPaused` / `InvalidMandate` / `RegistryNotReady` | factory | creation guards |
| `ChildVaultNotRegistered` / `ChildVaultNotActive` / `ChildVaultNotOwned` / `ChildVaultPairMismatch` | membership | child validation |
| `ChildVaultAlreadyMember` / `ChildVaultNotMember` / `ChildVaultLimitReached` | membership | membership guards |
| `FactoryAlreadySet` / `FactoryNotSet` | registry | factory wiring |
| `NotPortfolio` / `DuplicateLeg` / `TooManyLegs` / `ExecutionAlreadyOpen` / `ExecutionNotOpen` | registry | authorization context misuse |
| `UnsupportedPool` / `UnsupportedHook` | registry/vault | pool not enabled for the V2 hook |
| `PoolAlreadyRegistered` / `PoolNotRegistered` / `PoolNotInitialized` | registry | supported-pool registration guards |
| `InvalidPoolKey` / `InvalidTickSpacing` / `UnsupportedFee` | registry | malformed or unsupported key |
| `InvalidHookPermissions` / `IncompatibleHook` / `IncompatiblePoolManager` / `IncompatiblePositionManager` | registry | hook or protocol wiring mismatch |
| `TokenPairMismatch(index)` | vault | key or position does not match the portfolio's token pair |
| `InvalidPoolKey(index)` | vault | non-canonical or zero-currency key in a mint request |
| `PoolNotEnabled(poolId)` | vault | pool deactivated for new liquidity |
| `AllocationSamePosition` / `AllocationExceedsPosition` / `AllocationExceedsBudget` | vault | allocation guards |
| `PositionVaultMismatch(slot)` / `PositionMandateMismatch(slot)` | vault | position is not this portfolio's custody/mandate |
| `Reentrancy` | vault | reentrant custody call |
| `AllocationDrainsPosition` | vault | allocation would leave the source at zero liquidity and block exit |
| `MandateAlreadyExists` / `MandateNotFound` / `MandateAlreadyClosed` / `InvalidStatus` | mandate registry | lifecycle misuse |
| `InvalidMaxPositions` / `InvalidBudget` / `InvalidWeights` / `InvalidWindow` / `InvalidPoolSet` / `InvalidPoolLimit` | mandate registry | parameters outside the documented units and bounds |
| `PortfolioRoundActive` | mandate registry | mandate change attempted while a round is open |
| `NotPortfolioCoordinator` | mandate registry | execution report from a non-coordinator |

## 12. Implementation status

Both phases described above are implemented, tested and deployed. Phase 1 built the custody,
membership, allocation and mandate layer; Phase 2 added the keeper market and the atomic execution
path. The public-network evidence is Base Sepolia (chain id 84532), recorded in
[deployment.md](deployment.md) §12; the requirement-by-requirement checklist is
[v2-acceptance.md](v2-acceptance.md).

### Phase 1 — custody, membership and mandates (delivered)

- `PortfolioFactory` creation, owner binding, unique ids, owner-scoped lookup, creation pause;
- `PortfolioAuthorizationRegistry` factory-only registration, multi-pool contexts, uniqueness,
  replay rejection, and the supported-pool configuration layer (full key, hook, fee, spacing,
  PoolManager/PositionManager compatibility, initialization, duplicates and deactivation);
- single token pair enforced across every batch, with mixed-pair and non-canonical keys rejected;
- `PortfolioVault` identity, deposits, multi-pool mint, pause/resume, exit, owner-only withdrawal;
- child-vault membership with registration/active/pair/owner checks, bounds, duplicate and
  cross-owner rejection, swap-and-pop removal (membership accepts vaults registered by the portfolio's
  configured `PositionVaultFactory`; `addPositions` mints new positions directly to the portfolio
  vault instead of creating one child vault per position);
- allocation-weight and risk-budget configuration with versioning;
- portfolio mandate registry: owner-only create/update/pause/resume/close, token-unit and
  basis-point budgets, complete-proposal validation with portfolio/round/keeper/two-deadline
  bindings, deterministic plan hash, hard width cap, full coverage, membership, range and
  reference-tick checks, stale-mandate/portfolio/membership/round rejection, declared amounts bound
  to `max(current capital, target liquidity)` (`UNDER_DECLARED_AMOUNT`), cross-portfolio isolation;
- `PortfolioAllocationLib`: price-free capital bounds, current/proposed allocation, per-pool and
  portfolio budget checks, weight rounding and deviation bands, token conservation with a documented
  rounding tolerance, bounded/overflow-safe inputs, reproducible offchain;
- controller-only `allocate`: bounded atomic decrease+increase between two positions of the
  portfolio, with custody/mandate/pair checks, `nonReentrant`, a closed execution context and
  `CapitalAllocated` events; no ERC20 transfer, recipient or target exists;
- position deactivation keeps exits working (`isSupportedPool` vs `isPoolEnabled`).

### Phase 2 — keeper market and execution (delivered)

- `PortfolioCoordinator`: per-portfolio round state machine (`Open → Selected → Executed | Failed`,
  plus `Expired` and `Cancelled`), portfolio-level trigger and cooldown, one submission per keeper per
  round, rejected plans stored with a reason code, selection through `PortfolioScoringLib`;
- `PortfolioScoringLib` (linked, public): integer width/centre/reward penalties, published weights and
  tie-breakers, reproducible by the frontend and SDK;
- `PortfolioRewardEscrow`: per-portfolio account, permissionless funding, coordinator-only payout once
  per round id capped by the mandate, owner refund after close;
- `PortfolioExecutionModule` behind the vault's `delegatecall`: revalidates the round lock and
  bindings, derives per-leg inputs at the live price with a 99 % minimum out, opens **one**
  authorization context for every leg, submits a single `PositionManager.modifyLiquidities` batch
  (all decreases, mints and burns, both settlements), closes the context and reconciles token ids,
  epochs and the membership digest; a revert anywhere reverts the whole round with no custody change;
- `PortfolioMandateRegistry.validateExecution` for the execution-time recheck (proposal deadline
  waived, execution deadline still enforced, everything else shared with `validatePlan`);
- `KeeperRegistry.recordExecution` / `recordExpiry` wiring, so reward and reputation move only after a
  successful execution and an expired selection is recorded objectively;
- indexer V2 fold, read API `/api/portfolios/**`, frontend portfolio screens, keeper portfolio agents
  and the external keeper SDK (`backend/keepers/src/portfolio/sdk.ts`);
- deployment script `script/DeployPortfolioV2.s.sol` (preflight and postflight checks) and phased E2E
  driver `script/E2EPortfolioV2.s.sol`.

### Deviations from the Phase 1 plan, and why

- `setCompetition` and the vault's duplicate `portfolioView` were removed to fit EIP-170. The cut is
  justified by scope: the removed competition fields (reward cap, cooldown, two windows) are all owned
  by the portfolio mandate as enforceable limits, its scoring weights were never enforced, and the
  registry already exposes the portfolio snapshot.
- `PortfolioVault` keeps **101 B** of runtime headroom under EIP-170; new execution logic belongs in
  `PortfolioExecutionModule`, not the vault.
- The portfolio keeps one token pair. Cross-pair reallocation needs a swap and a separate
  authorization/pricing decision (ADR-0002) and is explicitly out of scope.

### Remaining limits

- At most 4 positions per portfolio (gas-measured bound), all in one token pair.
- No cross-chain management, no arbitrary pools, no externally held position NFTs.
- No fork test; the local v4 stack plus the Base Sepolia run are the evidence base.
- Unaudited. See [security.md](security.md) §5 for the residual-risk list.
