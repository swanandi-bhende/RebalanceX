# V2 portfolio data model and interfaces

Status: **Phase 1 implemented** (factory creation, custody, child-vault membership, configuration,
authorization context). Phase 2 (portfolio rounds, proposal scoring, keeper execution) is specified
here but **not implemented**; `PortfolioVault.executePlan` reverts `NotImplemented`.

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

### Competition

```solidity
struct Competition {
    uint32 proposalWindowSeconds;
    uint32 cooldownSeconds;
    uint32 widthWeight;
    uint32 centerWeight;
    uint32 rewardWeight;
    uint256 maxKeeperReward;
}
```

Weights sum to 1,000,000 (parts per million) and each is capped at 800,000 so no single criterion can
silently dominate. Phase 1 stores and validates the configuration; Phase 2 consumes it.

### Execution state

```solidity
struct PortfolioPlan {
    uint32 mandateVersion;
    uint32 membershipVersion;
    bytes32 membershipHash;
    PositionPlan[] positions;
    uint256 requestedReward;
    uint64 deadline;
}

struct PositionPlan {
    uint8 slot;
    int24 tickLower;
    int24 tickUpper;
    uint24 maxTickDrift;
    uint16 targetWeightBps;
}
```

`activeRoundId` in `PortfolioView` is the portfolio-level round pointer. It is 0 in Phase 1 and
nonzero only while a round is open in Phase 2. Plan validation compares the plan's
`mandateVersion`/`membershipVersion`/`membershipHash` with live state and rejects stale plans before
scoring.

## 4. Interfaces

| Interface | Responsibility |
| --- | --- |
| [`IPortfolioFactory`](../backend/contracts/src/interfaces/IPortfolioFactory.sol) | the only portfolio creation path; owner-scoped counts, creation pause |
| [`IPortfolioRegistry`](../backend/contracts/src/interfaces/IPortfolioRegistry.sol) | factory-only registration, vault lookup, owner-scoped lists, hook/PoolManager/PositionManager/Permit2 addresses, supported-pool registry (full-key validation, duplicates, deactivation), max positions |
| [`IPortfolioMembership`](../backend/contracts/src/interfaces/IPortfolioMembership.sol) | `positionCount`, `positionAt`, `positions`, `membershipHash`, `membershipVersion`; add/remove/update events |
| [`IPortfolioAllocation`](../backend/contracts/src/interfaces/IPortfolioAllocation.sol) | allocation reads, per-slot weight, owner-only `setAllocation` |
| [`IPortfolioRiskBudget`](../backend/contracts/src/interfaces/IPortfolioRiskBudget.sol) | risk-budget read and owner-only `setRiskBudget` |
| [`IPortfolioProposalValidation`](../backend/contracts/src/interfaces/IPortfolioProposalValidation.sol) | stateless `validatePlan` and `planHash`; reason codes in `PortfolioPlanReasons` |
| [`IPortfolioExecution`](../backend/contracts/src/interfaces/IPortfolioExecution.sol) | `executePlan`, `exitAll`, `deposit`, `withdraw`, status, active round, execution events |
| [`IPortfolioVault`](../backend/contracts/src/interfaces/IPortfolioVault.sol) | aggregate custody surface: identity, membership, allocation, budgets, competition, coordinator, `addPositions` |

`PortfolioTypes.PortfolioPlan` and `PositionPlan` are part of the validation interface but are only
consumed in Phase 2.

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

Clones keep the factory at 2,563 B runtime and the implementation at 22,728 B (via-IR), both inside
EIP-170. The implementation constructor locks itself, so the implementation address cannot be used
as a portfolio.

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
toggles an existing registration (`PoolNotRegistered` otherwise) and is how a pool is deactivated for
new liquidity; existing positions remain exitable.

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
3. every pool must be supported and every range non-empty with non-zero liquidity;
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

## 6. Pool and token-pair relationships

- A portfolio may contain several pools. Each pool is an independent registration, so capital can
  be spread across fee tiers and tick spacings of one pair (for example 0.05 %/10, 0.30 %/60,
  1 %/200) in a single `addPositions` batch.
- **Token-pair invariant:** every position in a portfolio must use the same `(currency0, currency1)`.
  The pair is derived from the first existing position or child vault; an empty portfolio takes it
  from the first key in the request. Every later key — in the same batch or a later one — must match
  exactly, or `addPositions` reverts `TokenPairMismatch(index)`. Keys must be canonically ordered
  (`currency0 < currency1`, both non-zero) or revert `InvalidPoolKey(index)`.
- Every pool must be registered, currently supported and use the registered hook; otherwise
  `addPositions` reverts `PoolNotSupported` or `UnsupportedHook`. The vault re-checks the hook
  instead of trusting the pool id alone.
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
| `RiskBudgetUpdated` | RiskBudget | risk panel |
| `CompetitionUpdated` | Competition | keeper UI |
| `ExecutionOpened` / `ExecutionClosed` | executionId, action, legCount | execution timeline |
| `PlanExecuted` | executionId, activeRoundId | Phase 2 |
| `PortfolioStatusChanged` | status | lifecycle badge |
| `EmergencyExited` | positionsClosed | exit banner |
| `Deposited` / `Withdrawn` | currency, amount | balances |
| `ManagementPaused` / `ManagementResumed` | owner | controls |
| `CoordinatorUpdated` | coordinator | Phase 2 wiring |
| `PortfolioCreated`-style totals | registry snapshot via `portfolioView` | dashboard |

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
| `InvalidCompetition` | vault | weights do not sum to 1,000,000 or one exceeds 80% |
| `NotImplemented` | execution | Phase 2 entry point |
| `CreationPaused` / `InvalidMandate` / `RegistryNotReady` | factory | creation guards |
| `ChildVaultNotRegistered` / `ChildVaultNotActive` / `ChildVaultNotOwned` / `ChildVaultPairMismatch` | membership | child validation |
| `ChildVaultAlreadyMember` / `ChildVaultNotMember` / `ChildVaultLimitReached` | membership | membership guards |
| `FactoryAlreadySet` / `FactoryNotSet` | registry | factory wiring |
| `NotPortfolio` / `DuplicateLeg` / `TooManyLegs` / `ExecutionAlreadyOpen` / `ExecutionNotOpen` | registry | authorization context misuse |
| `UnsupportedPool` / `UnsupportedHook` | registry/vault | pool not enabled for the V2 hook |
| `PoolAlreadyRegistered` / `PoolNotRegistered` / `PoolNotInitialized` | registry | supported-pool registration guards |
| `InvalidPoolKey` / `InvalidTickSpacing` / `UnsupportedFee` | registry | malformed or unsupported key |
| `InvalidHookPermissions` / `IncompatibleHook` / `IncompatiblePoolManager` / `IncompatiblePositionManager` | registry | hook or protocol wiring mismatch |
| `TokenPairMismatch(index)` | vault | key does not match the portfolio's token pair |
| `InvalidPoolKey(index)` | vault | non-canonical or zero-currency key in a mint request |

## 12. Phase 1 status and next steps

Implemented and tested (67 V2 tests in §16):

- `PortfolioFactory` creation, owner binding, unique ids, owner-scoped lookup, creation pause;
- `PortfolioAuthorizationRegistry` factory-only registration, multi-pool contexts, uniqueness,
  replay rejection, and the supported-pool configuration layer (full-key, hook, fee, spacing,
  PoolManager/PositionManager compatibility, initialization, duplicates and deactivation);
- single token pair enforced across every batch, with mixed-pair and non-canonical keys rejected;
- `PortfolioVault` identity, deposits, multi-pool mint, pause/resume, exit, owner-only withdrawal;
- child-vault membership with registration/active/pair/owner checks, bounds, duplicate and
  cross-owner rejection, swap-and-pop removal;
- allocation, risk-budget and competition configuration with versioning;
- membership views/hash/version, position bound, non-owner and paused/closed rejections.

Not implemented (Phase 2, gated by `executePlan`):

- coordinator `beginRound`/`finalize`/`execute` and keeper scoring;
- plan validation implementation (`IPortfolioProposalValidation` has no contract yet);
- `activeRoundId` transitions and `Exiting` multi-step flow;
- cross-pair swap allocation (needs ADR-0002);
- frontend/indexer wiring for the new events;
- factory-created child vaults (Phase 1 membership accepts registered V1 vaults only).

Phase 2 must keep the same invariants: one open execution per portfolio, unique legs, exact-match
authorization, no arbitrary targets or recipients, and the 4-position bound until new gas data exists.
