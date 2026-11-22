# ADR-0001 — V2 portfolio-level liquidity management

- **Status:** Accepted for planning; implementation not started.
- **Date:** 2026-11-22
- **Inputs:** RebalanceX PRD v1.1 §31 and §2.3, the V1 contracts as deployed, and the feasibility
  tests in `backend/contracts/test/PortfolioFeasibility.t.sol` against the pinned
  `v4-core@59d3ecf5` / `v4-periphery@c6e4754d`.
- **Supersedes:** the sketch in `docs/v2-implementation-plan.md` §3–§4 (matrix and phase list remain
  valid; this ADR fixes the architecture those phases build).

## 1. Decision

V2 introduces a **portfolio custody contract that owns N single-pool PositionManager NFTs directly**
(`PortfolioVault`), a **new portfolio mandate registry**, a **portfolio coordinator** that executes a
single plan across all positions in one transaction, and a **V2 hook authorization registry**.

V1 contracts remain deployed and untouched. V2 is a parallel, additive deployment:
`PortfolioVaultFactory` + `PortfolioVault` + `PortfolioMandateRegistry` + `PortfolioCoordinator` +
`PortfolioRewardEscrow` + `RebalanceXHookV2` (same callback ABI and permission flags).

Rejected: a parent contract that coordinates unmodified V1 `PositionVault` children.

The governing constraint is the one the feasibility tests measured: **capital can only move between
positions without token transfers when one contract is the PositionManager "locker" for the whole
batch**, because the PoolManager nets per-currency deltas per locker. Child vaults each call the
PositionManager themselves, so a parent would have to move ERC20s between children (or take custody
of them), recreating exactly the arbitrary-transfer authority the V1 design avoids.

## 2. Context and constraints

### 2.1 What V1 guarantees that V2 must not break

| Invariant | V1 source |
| --- | --- |
| LP owns the custody contract; only the LP can exit or withdraw | `PositionVault.onlyOwner` |
| The keeper never holds principal; only the coordinator can trigger a position change | `executeRebalance` is coordinator-only |
| One position = one pool = one PositionManager NFT | `PositionVault` stores one `_poolKey`, one `positionTokenId` |
| Every liquidity modification is authorized by the hook against an exact execution context | `RebalanceXHook._authorize` |
| A mandate change invalidates proposals bound to the old version | `MandateRegistry.updateMandate` + `isVersionCurrent` |
| Reward is paid only after a successful execution | `RewardEscrow.payKeeper` in the execution transaction |

### 2.2 What the PRD requires for V2

Multiple positions under one mandate; cross-pool capital allocation; risk budgets across pools and
positions; portfolio-level keeper competition (complete plans, not isolated ranges). Cross-chain
stays explicitly out of scope until single-position safety is proven.

### 2.3 Non-negotiable technical facts (verified in pinned source)

1. `PositionManager._handleAction` supports actions `0x00–0x05` (liquidity) and `0x0b–0x18`
   (settlement/transfer), and **reverts on swap actions `0x06–0x09`** (`UnsupportedAction`).
   Cross-currency allocation therefore cannot be done by the PositionManager alone.
2. `CLOSE_CURRENCY` settles a debit or takes a credit **against `msgSender()`**, the contract that
   locked the PoolManager — no recipient parameter.
3. `TAKE_PAIR` and `MINT_POSITION.owner` accept the sentinel `ActionConstants.MSG_SENDER`
   (`address(1)`), so a vault can direct value to itself without naming an arbitrary address.
4. Single-contract batches share PoolManager accounting: `_close` reads
   `poolManager.currencyDelta(address(this), currency)` where `address(this)` is the PositionManager,
   so a decrease in pool A and a mint in pool B net against each other per currency.
5. V1 hook data is `(address vault, bytes32 executionId, uint8 action)` — no pool id; the pool comes
   from the callback key. `PositionVault.isOperationAuthorized` requires the operation pool to equal
   its single pool, and `MAX_LEGS = 2`.
6. V1 mandate identity is `mandateId == vault.mandateId()` with one vault per mandate
   (`MandateRegistry`, `PositionVaultFactory.MandateAlreadyUsed`).

## 3. Investigation results

All experiments run in `PortfolioFeasibilityTest` (6 tests, all passing). Pools deliberately have no
hook so the measurements isolate PositionManager capability; hook implications are analysed in §4.

| # | Question | Experiment | Result |
| --- | --- | --- | --- |
| F1 | Can multiple PositionManager operations across different pools execute in one transaction? | `test_TwoPoolsMintInOneTransaction` — two mints in pools with fee 500/10 and 3000/60, one `CLOSE_CURRENCY` per currency | **Yes.** Two NFTs minted, one settlement pair, **660,303 gas**. Four positions in one call: **864,775 gas** (`test_FourPositionsInOneTransactionGas`). |
| F2 | Can balances move between positions without arbitrary recipients or token-transfer approvals? | `test_RebalanceAcrossPoolsWithoutTokenTransfers` — decrease + burn in pool A, mint in pool B, close both currencies, no `TAKE`, no ERC20 transfer | **Yes.** Principal moves between pools entirely through PoolManager deltas; caller balances changed by ≤2 wei of rounding. **358,536 gas**. |
| F3 | Can the LP exit every position atomically? | `test_ExitAllPositionsReturnsAssetsInOneCall` — decrease+burn two NFTs and close currencies in one call | **Yes.** Both NFTs burned, both currencies returned to the calling contract. `test_PositionNftCannotBeMovedByNonOwner` confirms ERC721 ownership blocks third-party transfer. |
| F4 | What breaks if a parent coordinates separate child vaults? | Source analysis + F2 mechanism | Each child is its own locker, so deltas cannot net across children; moving capital requires ERC20 transfers between contracts. Also impossible to keep V1 mandate identity (one vault per mandate) across N children without a new registry. |
| F5 | Is a swap available inside the PositionManager batch? | `test_PositionManagerRejectsSwapAction` | **No.** `SWAP_EXACT_IN_SINGLE` reverts as `UnsupportedAction`; swaps need the Router (or a custom executor) in the same outer transaction. |

Source facts used above: `PositionManager.sol:195–281` (action dispatch), `:456–481` (settle/close
semantics), `:353–380` (mint owner mapping), `ActionConstants.sol` (MSG_SENDER/ADDRESS_THIS),
`PositionVault.sol:363–380` (exact-match authorization), `PositionVaultFactory.sol:82–105`
(one vault per mandate).

## 4. Options considered

### Option A — Parent `Portfolio` coordinating unmodified V1 `PositionVault` children

- **Pros:** reuses the deployed vault byte-for-byte; per-position authority boundary is already
  tested; a failing child reverts only its own call.
- **Cons:** each child calls the PositionManager separately, so (a) no cross-position netting and
  therefore no capital movement without ERC20 transfers between children, (b) gas roughly doubles per
  position for the same economic action, (c) V1 mandate identity (`one vault per mandate`) cannot be
  reused for a portfolio without a parallel registry and synthetic mandate ids, (d) the hook sees N
  independent execution contexts, so a single "portfolio plan" is not actually atomic from the hook's
  perspective. Rejected.

### Option B — New `PortfolioVault` holding N single-pool NFTs (chosen)

- **Pros:** one locker, so F1/F2 hold: atomic multi-pool execution, net settlement, no inter-contract
  token transfers; LP ownership and emergency exit stay a single, auditable surface; gas is the best
  measured option; the invariant "one position = one pool = one NFT" survives at the position level.
- **Cons:** the literal V1 shape "one `PositionVault` per position" becomes "one `PortfolioVault` per
  portfolio, N NFT records". V1 `PositionVault` cannot be reused as custody, so V2 needs new custody
  and a new hook authorization registry. Accepted: the PRD's V2 model is portfolio custody, and V1
  stays intact for existing mandates.

### Option C — V2 child vaults (`PositionVaultV2`) under a parent

- **Pros:** preserves one-contract-per-position; each child can be paused/exited independently.
- **Cons:** same netting/transfer problem as A (F4); adds a second custody implementation to audit;
  parent→child ownership nesting complicates emergency exit and mandate identity. Rejected as more
  surface for no measured benefit.

### Option D — Parent that is only a router, positions stay in V1 vaults, LP signs each leg

- **Pros:** no new custody contract.
- **Cons:** not atomic (multiple user transactions), keeper execution becomes multi-step and
  economically unenforceable; violates "portfolio-level competition" as a single plan. Rejected.

| Criterion | A (V1 children) | B (portfolio custody) | C (V2 children) |
| --- | --- | --- | --- |
| Atomic multi-pool plan | No | **Yes** | No |
| Capital movement without token transfers | No | **Yes** | No |
| Gas for a 4-position plan | ~2× B | **~1.4M measured basis** | ~2× B |
| New custody code to audit | none | one contract | two contracts |
| V1 compatibility | high | additive | additive |
| Emergency exit surface | N calls | **1 call** | N calls |

## 5. Architecture

```mermaid
flowchart TB
  LP[LP] -->|deposit / create portfolio / mandate / pause / exit| PV[PortfolioVault]
  LP -->|create / update portfolio mandate| PMR[PortfolioMandateRegistry]
  LP -->|fund portfolio budget| PRE[PortfolioRewardEscrow]
  K[Keeper] -->|register / stake| KR[KeeperRegistry V1]
  K -->|submit portfolio plan| PC[PortfolioCoordinator]
  K -->|execute selected plan| PC
  PC -->|getMandate / budgets / version| PMR
  PC -->|isEligible / bond / record| KR
  PC -->|executePlan| PV
  PC -->|payKeeper| PRE
  PV -->|modifyLiquidities (N positions, one batch)| POSM[Uniswap v4 PositionManager]
  POSM -->|beforeAdd / beforeRemove| H[RebalanceXHookV2]
  H -->|isOperationAuthorized| AUTH[PortfolioAuthorizationRegistry]
  AUTH -->|reads context| PV
  POSM -->|pool ops| PM[Uniswap v4 PoolManager]
```

### 5.1 Components

| Component | Responsibility | Reuses |
| --- | --- | --- |
| `PortfolioVault` | Custody of N NFTs (one pool each), deposits per position, plan execution as one `modifyLiquidities` batch, pause, exit-all, per-position withdrawal, LP ownership | V1 action encodings, Permit2 settlement, status machine |
| `PortfolioVaultFactory` | Creates portfolios, pool allowlist, hook pin, authorization registry lookup | V1 factory pattern |
| `PortfolioMandateRegistry` | Portfolio parameters, per-position rules, risk budgets, version + membership hash | V1 mandate semantics |
| `PortfolioCoordinator` | Rounds, plan validation/filtering, deterministic scoring, bond, execution, expiry | V1 coordinator logic + `ScoringLib` |
| `PortfolioRewardEscrow` | One budget per portfolio, one payout per round, portfolio cap | V1 escrow, new key |
| `RebalanceXHookV2` | Same callbacks/permission flags (`0xA00`), authorizes a set of legs for one execution across pools | V1 hook code, new authorization registry |
| `KeeperRegistry` | Unchanged deployment; V2 coordinator becomes an operator | V1 as-is |
| Indexer/API/UI | Portfolio snapshots, plans, budgets, per-position views | V1 patterns |

### 5.2 Authority boundaries

| Actor | May do | May never do |
| --- | --- | --- |
| LP (portfolio owner) | deposit per position, create/update mandate (when idle), pause/resume management, exit all, withdraw after close | move another LP's assets, change a round mid-flight |
| Keeper | propose a complete plan, execute the selected plan, expire a stale selection | modify positions directly, choose recipients, change mandate |
| Coordinator | lock bond, call `executePlan`, pay out from escrow, record reputation | transfer LP principal anywhere except back to the vault |
| PortfolioVault | modify its own positions through PositionManager, return funds to itself | send funds to an arbitrary address; the only outflow is the LP's withdraw |
| Hook | veto any liquidity leg not matching the active execution context | initiate, price or settle |
| Admin | pool allowlist, execution window, parameters with no fund custody | move LP assets, alter a selection |

The keeper's authority is unchanged from V1: it can only cause the vault to execute a plan the
coordinator has already validated and scored.

## 6. Data model

```solidity
struct PositionSlot {
    PoolKey poolKey;        // one pool per position
    uint256 tokenId;        // one PositionManager NFT per position
    int24 tickLower;
    int24 tickUpper;
    uint128 liquidity;
    uint32 epoch;           // bumped on manual change/exit
}

struct Portfolio {
    address owner;
    bytes32 mandateId;
    uint32 mandateVersion;    // bumped on any mandate change
    bytes32 membershipHash;   // hash of ordered position list + pools
    uint32 membershipVersion; // bumped on add/remove
    PositionSlot[] positions;
    Status status;            // Active | Paused | Exiting | Closed
}
```

`membershipHash = keccak256(abi.encode(pools[], tokenIds[]))` is recomputed on every structural
change and stored in the round's proposal binding. A removed or replaced position changes the hash,
which is enough to invalidate every outstanding plan without iterating proposals.

## 7. State transitions

### 7.1 Portfolio

```text
                 deposit / add position
        ┌────────────────────────────────┐
        │                                ▼
   [Active] ⇄ pause/resume ⇄ [Paused] ──exit──► [Exiting] ──withdrawAll──► [Closed]
        │                                │
        └── membership change (only when no round is Open/Selected)
```

- Adding or removing a position is allowed only while no round is open or selected.
- Pause blocks new rounds and execution, never `exitAll`.
- `Exiting` is entered by the LP and needs no coordinator.

### 7.2 Position slot

```text
[Active] ──decrease/burn──► [Closed]
   │  ▲
   │  └── rebalance replaces tokenId, keeps the slot index (epoch + 1)
   └── membership removal only when closed
```

A rebalance changes `tokenId`, ticks and liquidity but not the slot index, so a plan can address a
position stably even though its NFT is burned and re-minted.

### 7.3 Round

```text
[Open] ──finalize──► [Selected] ──executePlan──► [Executed]
   │                    │
   │                    ├── deadline passed ──► [Expired] (slash capped bond)
   └── no valid plan ───┘
                    └── vault revert ────────► [Failed] (no reward, no slash)
```

Partial settlement is not allowed: the plan is one `modifyLiquidities` call, so a revert reverts every
position. That is a deliberate consequence of Option B and a requirement for the accounting
invariants.

## 8. Mandate and proposal staleness

A portfolio plan is a vector:

```solidity
struct PositionPlan {
    uint8 slot;            // index into positions
    int24 tickLower;
    int24 tickUpper;
    uint24 maxTickDrift;
    uint16 targetWeightBps; // 0 for "keep current", sum constrained when allocating
}

struct PortfolioPlan {
    uint32 mandateVersion;
    uint32 membershipVersion;
    bytes32 membershipHash;
    PositionPlan[] positions; // sorted by slot, no duplicates, <= MAX_POSITIONS
    uint256 requestedReward;    // total for the whole plan
    uint64 deadline;
}
```

Invalidation rules, all enforced at submission **and** rechecked at execution:

1. `mandateVersion` must equal the registry version at submission and at execution; any parameter
   change bumps it and cancels an open round.
2. `membershipVersion` / `membershipHash` must match the live portfolio; adding/removing a position
   bumps both and cancels an open round.
3. Per-slot `epoch` must match; a direct LP change to a slot during a round invalidates plans that
   reference it (the round is cancelled by the same guard).
4. Position count and slot uniqueness are validated against `MAX_POSITIONS`.
5. The execution window and deadline rules are copied from V1: the plan deadline is the keeper's
   commitment, and the round's execution deadline is that value.

Mid-flight membership changes are prevented structurally: the vault refuses `addPosition` /
`removePosition` while `activeRound != 0`. This is stronger than "invalidate later" and avoids a
period in which a plan references an index that no longer exists.

## 9. Risk budgets

Budgets are enforced in the mandate and rechecked by the coordinator:

| Budget | Unit | Why this unit |
| --- | --- | --- |
| `maxAmount0/1PerPosition` | token units | exact, no price needed; copies V1 caps per slot |
| `maxPortfolioAmount0/1` | token units | caps aggregate exposure without an oracle |
| `maxTurnoverBps` | basis points of position notional per round | limits churn; computed from the decrease amounts at execution price |
| `maxWeightDeviationBps` | bps | only for positions in the **same currency pair** (different fee/spacing pools), where weights compare exactly |
| `maxPositions` | count | gas bound (§10) |

Cross-pair weight budgets would require a valuation oracle, which the PRD explicitly does not
provide. The design therefore uses token-unit caps globally and exact weight budgets only within a
shared pair. If a cross-pair value budget is required later, it needs its own ADR and a manipulation
analysis; it must not be smuggled in as an implicit oracle.

## 10. Bounded arrays and gas

Measured (no hook, warm approvals):

| Workload | Gas |
| --- | --- |
| Two-pool mint, single settlement | 660,303 |
| Cross-pool decrease + burn + mint | 358,536 |
| Four positions in one call | 864,775 |
| Exit two positions in one call | test-level 661,234 |

Proposed limits, to be re-measured with the hook enabled:

- `MAX_POSITIONS = 4` for the first V2 release. A 4-position rebalance is projected at ~1.1–1.4M gas,
  well inside a Base block, and keeps the keeper's execution profitable at the escrow caps.
- `MAX_PLANS_PER_ROUND = 8`. V1 allows 16 single-range proposals; a portfolio plan carries N ranges, so
  V2 halves the plan count to keep filtering, scoring and the selection loop bounded.
- `MAX_POSITIONS` and the plan vector are fixed-size arrays in the proposal encoding, so a keeper
  cannot submit a plan that grows the coordinator's loop arbitrarily.
- Views for the UI and indexer are paginated (`positions(offset, limit)`), never returned unbounded.
- Raise the cap only with a written gas measurement at 8 positions **with hook callbacks** and a
  review of the keeper reward ceiling.

## 11. Capital allocation and the swap gap

Staged, because the PositionManager cannot swap (F5):

1. **Stage 1 — same pair, multiple pools.** Allocation moves principal between fee tiers/tick
   spacings. F2 proves this is atomic with no token transfers and no swaps. This is the first V2
   release and satisfies "capital allocation across multiple supported pools" for a portfolio built
   on one asset pair.
2. **Stage 2 — different pairs.** Requires a swap. The vault calls an allowlisted swap router in the
   same outer transaction, then the PositionManager batch. The hook does not see swaps, so the
   authorization boundary must cover only liquidity legs; slippage, deadline and router allowlisting
   become security-critical. Needs its own proof (MEV, reentrancy, router allowlist, exact-output vs
   exact-input) before implementation.
3. **Stage 3 — valuation-based weights.** Only with a documented, manipulation-resistant valuation
   method; otherwise weights stay exact-pair only (§9).

## 12. LP ownership and emergency exit

- The LP is the only owner of `PortfolioVault`; the vault owns every NFT (`ownerOf(tokenId) == vault`).
- `exitAll()` is `onlyOwner`, needs no coordinator, no round and no mandate, and is allowed while
  paused. It loops the slots in one `modifyLiquidities` batch (decrease + burn + close per currency),
  then sets `Closed`. F3 proves the pattern with two positions; the implementation must bound the
  loop by `MAX_POSITIONS`.
- `withdraw(token)` is allowed only when `Closed` and pays only the LP.
- A single position can be closed by the LP while the portfolio is paused, bumping its epoch and the
  membership hash (if removed), which invalidates outstanding plans.

## 13. Hook and authorization strategy

The V1 hook cannot serve a multi-pool portfolio as-is: its authorization target is the V1 factory,
and `PositionVault.isOperationAuthorized` requires the operation pool to equal the vault's single
pool. V2 therefore deploys `RebalanceXHookV2`:

- identical callbacks, permission flags (`beforeAddLiquidity` + `beforeRemoveLiquidity`, `0xA00`) and
  event shape, so tooling and the indexer keep working;
- identical 96-byte hook data and action enum, so the encoding is stable;
- a new `PortfolioAuthorizationRegistry` that validates `(portfolio, poolId, executionId, leg)` for
  every callback, with legs limited to the plan's declared slots and an execution nonce per plan.

The execution window is bounded by the vault: the context is opened immediately before the
`modifyLiquidities` call and cleared afterwards, so a plan cannot pre-authorize a later transaction.

## 14. Consequences

- V1 remains byte-for-byte untouched; existing vaults, mandates, escrow balances and keeper records
  keep working. V2 is a new deployment with new addresses.
- The LP-facing unit becomes the portfolio; per-position UX is a view over slots.
- The indexer and API need additive portfolio records; V1 records keep their shape.
- The keeper bond must scale with plan notional, not a flat amount; this is an economic parameter
  change, not a code invariant.
- Two custody implementations now exist (V1 vault, V2 portfolio). The V2 audit must cover the new
  custody and authorization registry specifically.

## 15. Unresolved risks (must be proven before implementation)

| # | Risk | Required proof |
| --- | --- | --- |
| R1 | Hook-authorized execution across multiple pools with one plan | Foundry test with `RebalanceXHookV2`: N legs across two supported pools, replay rejected, foreign pool rejected |
| R2 | Gas at `MAX_POSITIONS` with hook callbacks | gas report at 4 and 8 positions, including exit; cap justified |
| R3 | Cross-pair swaps (Stage 2) | router allowlist, slippage/deadline, reentrancy and MEV analysis; separate ADR |
| R4 | Risk-budget accounting without an oracle | invariant: token-unit caps never exceeded; weight budgets only same-pair |
| R5 | Bond sizing and slashing for portfolio plans | parameter study + griefing tests (large plan, partial revert, expiry) |
| R6 | Stale-plan invalidation under concurrent LP actions | tests for membership change mid-round, mandate update mid-round, epoch change |
| R7 | Escrow accounting for one plan paying one keeper | invariants: no double pay, budget conservation, refund path |
| R8 | Coordinator bytecode size | `forge build --sizes`; expect library extraction |
| R9 | Indexer/API schema migration | additive schema + rebuild-from-logs test |
| R10 | Keeper liveness and retries at portfolio scale | soak test; per-plan gas ceiling |
| R11 | Client matrix (extension wallets, mobile, two accounts) | testnet manual + automated matrix; still unverified in V1 |

## 16. Implementation guardrails

1. Do not modify V1 contracts. New deployments only.
2. Land R1, R2, R6 and R7 as tests before writing production contracts.
3. Keep the hook callback ABI, permission flags and event shape unchanged.
4. Cap positions at 4 until an 8-position measurement with hooks exists.
5. No cross-pair allocation until Stage 2 has its own proof and ADR.
6. No cross-chain work; PRD gates it behind proven single-position safety.

## 17. References

- Feasibility tests: `backend/contracts/test/PortfolioFeasibility.t.sol` (6 passing).
- V1 state and gaps: [v1-implementation-audit.md](v1-implementation-audit.md).
- Phasing and compatibility list: [v2-implementation-plan.md](v2-implementation-plan.md).
- Pinned sources: `backend/contracts/lib/v4-periphery/src/PositionManager.sol`,
  `.../libraries/Actions.sol`, `.../libraries/ActionConstants.sol`,
  `backend/contracts/src/PositionVault.sol`, `backend/contracts/src/RebalanceXHook.sol`.
