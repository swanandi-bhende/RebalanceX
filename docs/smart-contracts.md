# Smart contract reference

Seven RebalanceX contracts plus a guardrail hook hold the whole protocol. This page is the map:
what each contract owns, which functions are permissioned, which events the indexer consumes, and
how the deployed local set is wired. Design rationale lives in the per-module documents
([hook](hook-design.md), [vault](vault-design.md), [mandate](mandate-design.md),
[keeper](keeper-design.md), [coordinator](coordinator-design.md), [escrow](escrow-design.md));
this file is the release-day reference.

Solidity 0.8.26, `evm_version = cancun`, optimizer 44,444,444 runs, `bytecode_hash = none`.
`ScoringLib` and `LiquidityMathLib` are linked libraries (deployed separately and recorded in the
deployment manifest).

## 1. Deployed set (local Anvil, chain id 84532)

From `backend/contracts/deployments/local.json`, produced by `npm run local:deploy`:

| Contract | Address | Role |
| --- | --- | --- |
| `PoolManager` (Uniswap v4) | `0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9` | singleton pool state |
| `PositionManager` (Uniswap v4) | `0x5FC8d32690cc91D4c39d9d3abcBD16989F875707` | NFT positions, `modifyLiquidities` |
| `StateView` (Uniswap v4) | `0x0165878A594ca255338adfa4d48449f69242Eb8F` | read-only pool/position lens |
| `Permit2` | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | canonical address, code installed with `anvil_setCode` |
| `PositionVaultFactory` | `0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6` | vault registry + hook's authorization source |
| `RebalanceXHook` | `0x9bbA5B5E44092281366181c7EC87737e32e1ca00` | liquidity guardrail, flags `0xA00` |
| `MandateRegistry` | `0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0` | LP rulebook, versions, views |
| `RewardEscrow` | `0x9A676e781A523b5d0C0e43731313A708CB607508` | per-mandate reward budget |
| `KeeperRegistry` | `0x0B306BF915C4d645ff596e518fAf3F9669b97016` | stake, bonds, reputation |
| `RebalanceCoordinator` | `0x959922bE3CAee4b8Cd9a407cc3ac1C251C2007B1` | round state machine, scoring, execution |
| `PositionVault` (per mandate) | `0x94099942864EA81cCF197E9D71ac53310b1468D8` | custody, NFT owner, range migration |
| `PoolSwapTest` | `0xa513E6E4b8f2a923D98304ec87F64353C4D5C853` | local price mover |
| `MockERC20` RXA / RXB | `0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0` / `0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9` | demo currencies, token0 = reward/bond token |

A second vault and mandate exist on the live local chain from frontend testing
(`0xd0734f…cf7b9`, vault `0x06B1D212B8da92b83AF328De5eef4E211Da02097`); the seeded demo mandate is
`0xe8bffda6bee0ddd2f6e183f60f7eeeba448b0f855ec39b2805771d5bba22c33b` with pool id
`0x8841a6a0fe949ac82f944993bc21f23e48b7e77a627489ee9f0ffa7d517cf0d7`.

## 2. Call graph

```mermaid
flowchart LR
  LP[LP wallet] -->|deposit / initializePosition / pause / exit| V[PositionVault]
  LP -->|createMandate / updateMandate| MR[MandateRegistry]
  LP -->|deposit reward budget| RE[RewardEscrow]
  K[Keeper wallet] -->|register / addStake| KR[KeeperRegistry]
  K -->|submitProposal| CO[RebalanceCoordinator]
  K -->|executeProposal| CO
  CO -->|getMandate / isRangeAllowed| MR
  CO -->|isEligible / lockBond / recordExecution| KR
  CO -->|executeRebalance| V
  CO -->|payKeeper| RE
  V -->|modifyLiquidities| PM[PositionManager]
  PM -->|beforeAddLiquidity / beforeRemoveLiquidity| H[RebalanceXHook]
  H -->|isOperationAuthorized| F[PositionVaultFactory]
  F -->|reads context| V
  PM -->|pool operations| P[PoolManager]
```

The hook is a guardrail, not a scheduler: nothing in the protocol reacts to a price move by itself.
A keeper agent or a person opens a round; the coordinator then asks the vault to act.

## 3. Contract reference

### 3.1 `RebalanceXHook`

Stateless. Created at a `HookMiner`-mined address whose low 14 bits encode exactly
`beforeAddLiquidity` (bit 11) and `beforeRemoveLiquidity` (bit 9) — deploy-time required flags
`0xA00`, verified on chain as `0x9bbA…ca00 & 0x3fff == 0xa00`.

| Item | Value |
| --- | --- |
| Immutables | `POOL_MANAGER`, `POSITION_MANAGER`, `AUTHORIZATION` (the vault factory) |
| Callbacks | `beforeAddLiquidity`, `beforeRemoveLiquidity` only |
| Hook data | 96 bytes: `vault (32) ‖ executionId (32) ‖ action (32)` |
| Actions | `InitialMint = 0`, `Rebalance = 1`, `Exit = 2` |
| Rejections | `NotPoolManager`, `UnsupportedSender`, `UnsupportedPool`, `VaultNotRegistered`, `UnknownAction`, `ActionNotAllowed`, `InvalidHookData`, `LiquidityModificationNotAuthorized` |
| Event | `LiquidityModificationAuthorized(vault, poolId, action, executionId, tickLower, tickUpper, liquidityDelta)` |

Callback logic: require `msg.sender == POOL_MANAGER`; require the PositionManager as the
liquidity sender; decode hook data; require a factory-registered vault and a supported pool; then ask
`factory.isOperationAuthorized` for the exact `(vault, poolId, action, executionId, legs)` the vault
is currently submitting. `InitialMint` and `Rebalance` are add-liquidity only, `Exit` is
remove-liquidity only. The vault keeps at most `MAX_LEGS` (2) legs for the duration of one
`modifyLiquidities` batch and clears them before returning, so an approval cannot be replayed.

### 3.2 `PositionVault`

One per mandate, created by the factory. Holds the LP's tokens and the PositionManager NFT.

| Function | Caller | Effect |
| --- | --- | --- |
| `deposit(amount0, amount1)` | owner | pull tokens into custody |
| `initializePosition(tickLower, tickUpper, liquidity, max0, max1, deadline)` | owner | first mint through `PositionManager.modifyLiquidities`, records token id + ticks |
| `executeRebalance(request, deadline)` | coordinator only | one atomic batch: decrease, burn old id, mint new range, close currencies |
| `pauseManagement()` / `resumeManagement()` | owner | `Active ↔ Paused`; paused blocks rounds and rebalances, never the exit |
| `exitPosition(amount0Min, amount1Min, deadline)` | owner | `Active/Paused → Exiting → Closed`, burns the NFT and removes liquidity |
| `withdrawTokens(token, amount)` / `withdrawAll()` | owner | withdraw pool currencies only, `withdrawAll` requires `Closed` |

Status enum: `Initializing(0) → Active(1) ↔ Paused(2) → Exiting(3) → Closed(4)`.
Events: `Deposited`, `PositionInitialized`, `RebalanceExecuted`, `PositionExited`,
`ManagementPaused`, `ManagementResumed`.

The vault validates a new range against the mandate's static bounds before the call, builds the
Uniswap action bytes (`DECREASE_LIQUIDITY`, `BURN_POSITION`, `MINT_POSITION`, `CLOSE_CURRENCY`),
opens an execution context, and calls `PositionManager.modifyLiquidities` with a deadline. The
PositionManager pulls tokens through Permit2; the vault approves Permit2 for its two pool currencies
only, and only the PositionManager can pull.

### 3.3 `PositionVaultFactory`

Registry and the hook's authorization source.

| Function | Caller | Notes |
| --- | --- | --- |
| `createVault(poolKey, mandateId, coordinator)` | anyone (LP) | one vault per `mandateId`, owner-scoped lookups |
| `setHook(address)` | owner | once, before pool support |
| `setMandateRegistry(address)` | owner | once |
| `setPoolSupport(poolKey, bool)` | owner | allowlist of manageable pools |
| `vaultOf(mandateId)` / `vaultsOf(owner)` | view | discovery |
| `isOperationAuthorized(operation)` | hook | true only while the vault has an open context with that exact leg |

The factory also gates vault creation while paused and is the address the hook trusts — the hook
never talks to a vault directly.

### 3.4 `MandateRegistry`

Stores the LP rulebook and exposes the checks the coordinator must re-run in-transaction.

`MandateParams`: `requireTickContainment`, `targetWidth`, `minWidth`, `maxWidth`,
`maxCenterDeviation`, `triggerBufferTicks`, `maxTickDrift`, `maxSlippageBps`, `maxAmount0`,
`maxAmount1`, `maxKeeperReward`, `cooldownSeconds`, `proposalWindowSeconds`,
`widthWeight`, `centerWeight`, `rewardWeight`.

| Function | Caller | Notes |
| --- | --- | --- |
| `createMandate(vault, params)` | vault owner | version starts at 1 |
| `updateMandate(mandateId, params)` | owner | bumps `version`, blocked mid-execution |
| `pauseMandate` / `resumeMandate` / `closeMandate` | owner | close requires the vault to be closed |
| `recordExecution(mandateId)` | coordinator | sets the cooldown clock |
| `isRangeAllowed`, `isVersionCurrent`, `canOpenRound`, `isCooldownActive` | views | used by coordinator, agents, UI |

Events: `MandateCreated`, `MandateUpdated`, `MandatePaused`, `MandateResumed`, `MandateClosed`,
`ExecutionRecorded`.

### 3.5 `KeeperRegistry`

Open registration with stake, an available/locked split, and operator-written reputation.

| Function | Caller | Notes |
| --- | --- | --- |
| `register(amount)` | keeper | pulls stake token, requires `minStake` |
| `addStake(amount)` | keeper | increases available stake |
| `requestUnstake(amount)` / `withdrawUnstaked()` | keeper | cooldown `unstakeCooldown` |
| `lockBond(keeper, amount)` / `releaseBond(keeper, amount)` | operator (coordinator) | moves available → locked |
| `recordExecution(keeper, reward)` | operator | increments executions, adds to rewards |
| `recordExpiry(keeper, roundId)` | operator | slashes a capped part of the locked bond, increments expiries |
| `setJailed(keeper, bool)` | owner/admin | removes eligibility without touching funds |
| `getKeeper`, `isEligible`, `successRateBps`, `minStake`, `stakeToken` | views | dashboard reads |

Events: `KeeperRegistered`, `KeeperStakeChanged`, `UnstakeRequested`, `StakeWithdrawn`,
`BondLocked`, `BondReleased`, `KeeperExecutionRecorded`, `KeeperCommitmentExpired`, `KeeperJailed`.

### 3.6 `RebalanceCoordinator`

Runs one round per mandate and is the only address allowed to make a vault rebalance.

| Function | Caller | Notes |
| --- | --- | --- |
| `openRound(mandateId, referenceTick)` | anyone | requires active mandate, vault liquidity, cooldown elapsed, funded escrow, `referenceTick == currentTick`, trigger met |
| `submitProposal(roundId, ProposalData)` | eligible keeper | filters first, then scores; a violation is stored as `Rejected`, not reverted |
| `finalizeRound(roundId)` | anyone | after the window: selects best or expires |
| `executeProposal(roundId)` | selected keeper | rechecks version/range/drift/containment, calls the vault, pays the keeper |
| `expireSelectedProposal(roundId)` | anyone | after `executionDeadline`, expires and applies the expiry charge |
| `cancelRound(roundId)` | governance/owner | emergency cancel while open |
| `setExecutionWindow(seconds)` | owner | defaults to 30 min; local demo uses 300 s |

`ProposalData`: `tickLower (int24)`, `tickUpper (int24)`, `maxTickDrift (uint24)`,
`requestedReward (uint256)`, `deadline (uint64)`. The deadline is the keeper's execution
commitment: it must satisfy `now < deadline ≤ proposalDeadline + executionWindow`. The coordinator
stores it and sets `round.executionDeadline = proposal.deadline` on selection, so a proposal whose
deadline equals the round's proposal deadline can never be executed.

Events: `RoundOpened`, `ProposalSubmitted`, `ProposalRejected`, `ProposalSelected`,
`RebalanceExecuted`, `ProposalExpired`, `RoundCancelled`, `RoundFailed`.

### 3.7 `RewardEscrow`

One reward token per deployment, one balance per mandate.

| Function | Caller | Notes |
| --- | --- | --- |
| `deposit(mandateId, amount)` | anyone (LP) | tops up the mandate budget |
| `payKeeper(mandateId, roundId, keeper, amount)` | coordinator | one payout per round id |
| `refund(mandateId, amount)` | mandate owner | after closing the mandate |
| `escrowOf(mandateId)`, `rewardPaid(roundId)`, `totalRewardsPaid` | views | API + UI |

Events: `RewardEscrowFunded`, `KeeperRewardPaid`, `RewardEscrowRefunded`.

## 4. Wiring verification (run against the live local deployment)

Every reference reads back correctly:

| Check | Result |
| --- | --- |
| `factory.poolManager()` | `0xDc64…6C9` ✓ |
| `factory.positionManager()` | `0x5FC8…707` ✓ |
| `factory.hook()` | `0x9bbA…a00` ✓ |
| `factory.mandateRegistry()` | `0xA51c…1C0` ✓ |
| `coordinator.MANDATE_REGISTRY()` | `0xA51c…1C0` ✓ |
| `coordinator.KEEPER_REGISTRY()` | `0x0B30…016` ✓ |
| `coordinator.REWARD_ESCROW()` | `0x9A67…508` ✓ |
| `coordinator.POOL_MANAGER()` | `0xDc64…6C9` ✓ |
| `hook.POOL_MANAGER()` | `0xDc64…6C9` ✓ |
| `hook.POSITION_MANAGER()` | `0x5FC8…707` ✓ |
| `hook.AUTHORIZATION()` | `0x2279…Be6` (factory) ✓ |
| `escrow.rewardToken()` | `0x9fE4…6e0` (RXA) ✓ |
| `escrow.MANDATE_REGISTRY()` | `0xA51c…1C0` ✓ |
| `keeperRegistry.stakeToken()` | `0x9fE4…6e0` ✓ |
| `mandateRegistry.FACTORY()` | `0x2279…Be6` ✓ |
| `vault.factory()`, `vault.coordinator()`, `vault.positionManager()` | factory / coordinator / PositionManager ✓ |
| Hook address low bits | `0xa00` = beforeAdd + beforeRemove ✓ |
| `getHookPermissions()` | only `beforeAddLiquidity` and `beforeRemoveLiquidity` true ✓ |
| Pool id recomputed from `(token0, token1, 3000, 60, hook)` | `0x8841a6a0…cf0d7`, identical to `deployments/local.json` and to the vault's `poolId()` ✓ |

## 5. ABI sources and drift check

ABIs are hand-written `parseAbi` arrays in three places, each scoped to its consumer:

| File | Consumers |
| --- | --- |
| `frontend/lib/abis.ts` | Next.js app (reads, writes, events) |
| `backend/shared/src/abis.ts` | indexer + API |
| `backend/keepers/src/abis.ts` | keeper agents |

A drift check compiles the contracts, canonicalises every `"function …"` / `"event …"` string in
those three files, and looks each one up in the union of every ABI under `backend/contracts/out`
(including the vendored v4 and ERC20 artifacts):

```bash
npm run contracts:build
npm run verify:abis     # -> compiled signatures: 1251, ABI strings checked: 102, missing: 0
```

Release result: **102 signatures used, 0 missing**. The check caught one real defect before this
release: `submitProposal` declared `maxTickDrift` as `int24` instead of `uint24`, giving the wrong
4-byte selector and an empty revert from the coordinator's fallback.

## 6. Size and gas

`forge build --sizes` and `forge test --gas-report` are the reference commands. The coordinator is
the only contract close to EIP-170 (≈23.7 KB with ~0.8 KB headroom); `ScoringLib` and
`LiquidityMathLib` are external libraries precisely to keep it there. A local rebalance costs about
810k gas end to end (`executeProposal` including burn + mint + swap legs), which is why the demo
signer gives executions a generous ceiling.
