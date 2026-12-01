# Testing and integration evidence

Everything below is produced by `forge test` in `backend/contracts` against a locally deployed
Uniswap v4 stack — no mocks of the PoolManager path, no direct hook calls.

```bash
npm run contracts:test                    # default profile
npm run contracts:test:ir                 # via-IR profile
forge test --match-contract RebalanceXHookIntegrationTest -vv
forge test --match-test test_DeploymentEvidence -vv
forge test --match-path test/PositionVault.t.sol -vv
forge test --match-path test/MandateRegistry.t.sol -vv
forge test --match-path test/KeeperRegistry.t.sol -vv
forge test --match-path test/RebalanceCoordinator.t.sol -vv
```

Current result, re-run **2026-11-28**: **446 tests passing** (221 V1 suites below plus 6 V2
feasibility tests in §15, 166 V2 Phase 1 tests in §16, 18 scoring-library tests in §16a and 35 portfolio-coordinator tests in §16b; 19 hook unit, 9 hook integration, 39 vault/factory, 45 mandate,
35 keeper, 56 coordinator, 12 security, 6 invariant) under both the default and `--via-ir` profiles,
with `forge fmt --check` clean. The security suite and the invariants it proves are catalogued in
[security.md](security.md). `--via-ir` compiles only RebalanceX sources with IR; the vendored tree keeps its upstream
build settings via `compilation_restrictions`.

## 1. Mined hook address

`HookMiner.find(address(this), uint160(Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG), ...)`
is the official miner shipped in the pinned `v4-periphery`; the test calls it directly with the hook's
real creation code and constructor arguments.

| Item | Value |
| --- | --- |
| Desired flags | `0xA00` (`1 << 11 | 1 << 9`) = 2560 |
| Deployed hook | `0x50da43B017E586f758062D1a491d4e46582F0A00` |
| Low 14 bits of that address | `0x0A00` = 2560 |
| CREATE2 salt | `0x0000000000000000000000000000000000000000000000000000000000009f35` |
| Deployer | the test contract (`address(this)`) |

`test_HookDeployedAtMinedAddressWithMatchingPermissions` asserts:

1. `address(hook) == minedAddress` (so the CREATE2 deployment really landed on the mined address),
2. `uint160(address(hook)) & Hooks.ALL_HOOK_MASK == 0xA00`,
3. `Hooks.validateHookPermissions(IHooks(address(hook)), hook.getHookPermissions())` does not revert,
4. the hook's immutables match the live PoolManager, PositionManager and authorization registry.

No `vm.etch` shortcut: the hook is deployed with `new RebalanceXHook{salt: salt}(...)`.

## 2. Local Uniswap v4 stack

| Contract | Address (deterministic per test run) |
| --- | --- |
| PoolManager | `0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| PositionManager | `0xF62849F9A0B5Bf2913b396098F7c7019b51A820a` |
| RebalanceXHook | `0x50da43B017E586f758062D1a491d4e46582F0A00` |
| Token 0 (mock ERC20, 18d) | `0x5991A2dF15A8F6A256D3Ec51E99254Cd3fb576A9` |
| Token 1 (mock ERC20, 18d) | `0xc7183455a4C133Ae270771860664b6B7ec320bB1` |
| Pool id | `0xec96f9021ef67b51b25e20eb95edc413a74432c6cd06b70b0f7b24da611d7992` |
| Pool key | token0/token1, fee `3000`, tickSpacing `60`, hooks = RebalanceXHook |
| Initial price | `sqrtPriceX96 = 79228162514264337593543950336` (1:1), tick `0` |

Two implementation notes:

- **Permit2** is compiled upstream with `pragma solidity 0.8.17`, incompatible with this workspace's
  `0.8.26`, so the test deploys its canonical bytecode via `DeployPermit2` (`vm.etch` at the standard
  address) instead of pulling the source into the compilation unit.
- **PositionManager** is compiled with a 500 optimizer-runs restriction
  (`compilation_restrictions` in `foundry.toml`) so it stays within the 24 KB contract-size limit,
  matching how `v4-periphery` builds it.

## 3. Liquidity path exercised

Initial mint, through the real PositionManager command interface:

```
actions: MINT_POSITION (0x02) + SETTLE_PAIR (0x0d)
MINT_POSITION params: (key, tickLower=-600, tickUpper=600, liquidity=1e18,
                       amount0Max=uint128.max, amount1Max=uint128.max, owner=test,
                       hookData=abi.encode(vault, executionId, InitialMint))
```

LP exit:

```
actions: DECREASE_LIQUIDITY (0x01) + TAKE_PAIR (0x11)
DECREASE_LIQUIDITY params: (tokenId, liquidity=1e18, amount0Min=0, amount1Min=0,
                            hookData=abi.encode(vault, executionId, Exit))
```

Both go through `PositionManager.modifyLiquidities()` → `PoolManager` → hook callbacks, so the
`sender` the hook receives is the PositionManager, exactly as in production.

## 4. Callback inputs recorded by assertions

The hook emits `LiquidityModificationAuthorized(vault, poolId, action, executionId, tickLower,
tickUpper, liquidityDelta)`. Tests wrap the PositionManager call in `vm.recordLogs()` and assert the
decoded event:

| Assertion | Authorized mint | Authorized exit |
| --- | --- | --- |
| emitter | hook address | hook address |
| `vault` (topic 1) | test contract | test contract |
| `poolId` (topic 2) | pool id above | pool id above |
| `action` | `InitialMint` (0) | `Exit` (2) |
| `executionId` | `keccak256("initial-mint")` | `keccak256("emergency-exit")` |
| `tickLower` / `tickUpper` | `-600` / `600` | `-600` / `600` |
| `liquidityDelta` | `+1e18` | `-1e18` |

Post-conditions: the minted NFT is owned by the vault address and
`posm.getPositionLiquidity(tokenId) == 1e18`; after the exit it is `0`.

## 5. Rejection evidence

Unauthorized operations are attempted through the same PositionManager entrypoint. The PoolManager
wraps hook reverts in `CustomRevert.WrappedError`, which the tests decode and assert field by field:

```solidity
(address target, bytes4 selector, bytes memory reason, bytes memory details) =
    abi.decode(stripped, (address, bytes4, bytes, bytes));
assertEq(target, address(hook));                       // the reverting hook
assertEq(selector, IHooks.beforeAddLiquidity.selector); // callback that fired
assertEq(bytes4(reason), RebalanceXHook.LiquidityModificationNotAuthorized.selector);
assertEq(details.length, 4);                            // IHooks.HookCallFailed context
```

| Scenario | Inner hook error | Asserted |
| --- | --- | --- |
| Authorized mint | — | event + NFT owner + liquidity |
| Authorized exit | — | event + liquidity drained |
| Mint with no approval | `LiquidityModificationNotAuthorized` | wrapped error decoded |
| Mint carrying an `Exit` approval | `ActionNotAllowed` | wrapped error decoded |
| Removal with no approval | `LiquidityModificationNotAuthorized` | wrapped error decoded |
| Direct `PoolManager.modifyLiquidity` call (bypassing PositionManager) | rejected | `vm.expectRevert` |

The last case is the guard that matters most: an EOA with hand-crafted hook data cannot move
liquidity, because the hook requires the PoolManager's caller to be the PositionManager.

## 6. Unit tests (19)

`test/RebalanceXHook.t.sol` covers permissions, constructor validation, both callbacks for every
action, non-PoolManager and non-PositionManager callers, unsupported pool, unregistered vault,
unauthorized operations, action/callback mismatch, unknown action byte, malformed hook data, and
binding of approvals to range and execution id, using `test/mocks/MockAuthorization.sol`.

## 7. PositionVault and PositionVaultFactory (39 tests)

`test/PositionVault.t.sol` deploys the same real stack (PoolManager, Permit2, PositionManager, two
ERC20s, mined hook at `0x…0A00`) and adds a factory whose `IRebalanceXAuthorization` surface the hook
uses, so vault calls are authorized end to end rather than by a permissive mock.

Harness: one LP (`0xA11CE`), one coordinator (`0xC00D`), one keeper (`0x4EEB`), mandate
`keccak256("mandate-alpha")`, a `MandateRegistry` wired into the factory before any vault exists, with
the vault's mandate created before the initial mint, pool fee 3000 / spacing 60, range −600…600,
liquidity `1e18`.

### Factory (13 tests)

| Test | Asserts |
| --- | --- |
| `test_CreateVaultBindsOwnerPoolAndCoordinator` | owner, coordinator, mandate, factory, PositionManager, pool id, pool hook, status `Active` |
| `test_CreateVaultRegistersVaultAndEmitsVaultCreated` | `VaultCreated` topics and payload, `isRegisteredVault`, `getVault`, `vaultForMandate`, `vaultsOf`, `vaultCount`, `vaultAt` |
| `test_GetVaultIsOwnerScopedAndCannotBeClaimed` | foreign `getVault` → 0, duplicate mandate → `MandateAlreadyUsed`, foreign pause/exit → `Unauthorized` |
| `test_CreateVaultRejectsUnsupportedPool` | unregistered pool id reverts |
| `test_CreateVaultRejectsPoolWithoutRebalanceXHook` | a pool with `hooks = 0` cannot be supported |
| `test_CreateVaultRejectsZeroMandateAndCoordinator` | `InvalidMandate` |
| `test_CreateVaultRequiresHookToBeRegistered` | fresh factory with no hook/support rejects the pool |
| `test_CreateVaultRequiresMandateRegistry` | `createVault` reverts `MandateRegistryNotSet` while the registry is unset, then succeeds once it is configured |
| `test_OnlyAdminConfiguresPoolAndHook` | non-admin `setPoolSupport`, `setCreationPaused`, `setHook` revert |
| `test_HookCanOnlyBeSetOnce` | `HookAlreadySet` |
| `test_CreationPauseBlocksNewVaultsOnly` | pause blocks creation, existing vault stays usable, unpause creates again |
| `test_MandateRegistryCanOnlyBeSetOnce` | the harness registry is already set before any vault exists, a second set reverts `MandateRegistryAlreadySet`, zero address reverts `InvalidConfiguration` |
| `test_AuthorizationSurfaceOnlyForRegisteredVaults` | idle vault and unknown vault both return false from `isLiquidityOperationAuthorized` |

### Vault (26 tests)

| Area | Tests |
| --- | --- |
| Custody | `test_DepositHoldsTokensInVault` (balances move owner → vault only), `test_DepositRejectsNonOwner`, `test_DepositRevertsAfterExit` |
| Initial mint | `test_InitializeRecordsTokenIdTicksAndReconcilesBalances` (returns the PositionManager's next token id, vault owns the NFT, id + ticks + liquidity stored, one `InitialMint` hook leg, `vault balance == deposit − position amounts` for both currencies, LP outflow equals the deposit, no third party paid), `test_InitializeRequiresActiveMandate`, `test_InitializeRejectsRangeOutsideMandate` (narrower than `minWidth`, wider than `maxWidth`, nothing minted, still `Initializing`), `test_InitializeRejectsPausedMandate` |
| NFT ownership | `test_PositionNftIsHeldByVault` (`posm.ownerOf(tokenId) == vault`, liquidity `1e18`, ticks −600/600, cleared execution context), `test_InitializeRejectsSecondCall`, `test_InitializeOnlyOwner`, `test_InitializeRequiresDepositedBalance`, `test_InitializeRejectsMisalignedTicks` |
| Pause | `test_PauseAndResumeAreOwnerOnly` |
| Rebalance authorization | `test_ExecuteRebalanceIsCoordinatorOnly` (keeper, LP and factory all `Unauthorized`), `test_RebalanceRevertsWhilePaused`, `test_RebalanceRejectsMisalignedTicks`, `test_StaleExecutionContextCannotBeReplayed` |
| Real rebalance | `test_RebalanceMovesRangeThroughPoolManager` |
| Exit | `test_ExitClosesPositionAndKeepsAssetsInVault`, `test_ExitIsAvailableWhilePausedWithoutCoordinator`, `test_ExitRejectsNonOwner`, `test_ExitTwiceReverts`, `test_ExitCallsNoCoordinator` (vault created against a coordinator with no code still exits) |
| Withdrawal | `test_WithdrawRequiresClosedStatus`, `test_WithdrawPaysOnlyTheOwner`, `test_WithdrawRejectsForeignToken` |

The hook-callback assertions decode `LiquidityModificationAuthorized` from `vm.recordLogs()` and are
filtered by vault address, so they prove the PoolManager path ran the hook rather than a helper:

| Operation | Hook callbacks observed | Exact legs |
| --- | --- | --- |
| `initializePosition` | 1 × `beforeAddLiquidity` | `InitialMint`, −600/600, `+1e18` |
| `executeRebalance(−120, 120, 2e18)` | 2 × (`beforeRemoveLiquidity` then `beforeAddLiquidity`) | `Rebalance` −600/600 `−1e18`, then `Rebalance` −120/120 `+2e18`, same execution id |
| `exitPosition` | 1 × `beforeRemoveLiquidity` | `Exit`, −600/600, `−1e18` |

The exit test also asserts that the hook execution id equals the `PositionExited` event's id, that
the position NFT is burned (`ownerOf` reverts), that both currencies land back in the vault, and that
the keeper address holds zero tokens. The rebalance test asserts the replaced NFT is burned, the new
NFT is owned by the vault with the new liquidity and ticks, the execution context is cleared, and both
currencies remain in vault custody.

## 8. MandateRegistry (45 tests)

`test/MandateRegistry.t.sol` reuses the vault harness (real PoolManager/PositionManager, mined hook,
registered vault) and adds a registry created for the harness vault. Default constraints: widths
600/1200/2400, centre deviation 300, drift 60, slippage 100 bps, reward cap `1e18`, cooldown 300 s,
proposal window 600 s, pool tick spacing 60.

| Area | Tests |
| --- | --- |
| Creation | full field-by-field `getMandate` check, vault-identity binding (`mandateId`, `poolId`, `tickSpacing`, owner), `MandateCreated` topics and payload, non-owner rejection, unregistered / zero vault, duplicate mandate |
| Parameter validation | zero and inverted widths, target outside `[min,max]`, width ceiling, slippage > 100 %, deviation ceiling, drift ceiling, zero proposal window, both amount caps zero |
| Updates | version 1 → 2 and → 3, `isVersionCurrent` flips, `MandateUpdated` event, `NoChange` on identical params, non-owner rejection, allowed while paused, rejected when closed, rejected with invalid params, blocked during active execution |
| Lifecycle | pause/resume owner-only, wrong-state reverts, close terminal (second close, resume, update all revert), pause and close blocked during active execution, paused/closed cannot open rounds |
| Range rules | accepts target/min/max widths and exact centre-deviation boundary; rejects below-min and above-max widths, misaligned ticks, inverted/empty ranges, out-of-bounds ticks, deviation over the limit in both directions, paused/closed/unknown mandates; follows updated limits; is a pure view |
| Initial range | `isInitialRangeAllowed` called directly on the registry: accepts target/min/max widths and an off-centre range (no round reference exists yet), rejects width violations, misaligned/inverted/empty ranges and out-of-bounds ticks, rejects paused/closed/unknown mandates, follows updated width limits |
| Cooldown / window | coordinator-only `recordExecution`, cooldown active at 299 s and expired at 300 s, inactive-mandate rejection, proposal deadline and window boundary at exactly `openedAt + 600` |
| Isolation | two vaults keep independent mandates and statuses; mandate stays readable after the vault exits |

Active-execution guards are exercised with `vm.mockCall` on `vault.activeExecutionId()` returning a
non-zero id, because the vault's real execution context exists only inside its own transaction.

## 9. KeeperRegistry (35 tests)

`test/KeeperRegistry.t.sol` runs the registry against a Solmate `MockERC20` stake token with
`minStake = 1000e18`, a 1-day cooldown and a 10 % expiry penalty, plus an operator the admin grants.

| Area | Tests |
| --- | --- |
| Registration | stake and counters stored, `KeeperRegistered` + `KeeperStakeChanged`, token custody and `totalStaked`, below-minimum revert, double registration, zero amount, permissionless registration by a fresh address |
| Staking | `addStake` grows available stake and emits the new total, unregistered and zero-amount reverts |
| Locking | `lockBond` moves available → locked, operator-only, above-available revert, unregistered keeper revert, `releaseBond` returns bond, above-locked revert |
| Unstaking | cooldown revert with `UnstakeCooldownActive(unlockAt)`, payout after the cooldown, pending cleared, `totalStaked` reduced, locked stake cannot be unstaked (full available request leaves the bond in custody), no-request and double-withdraw reverts, a new request restarts the clock |
| Reputation | operator `recordExecution` increments executions and rewards and refreshes activity, keeper cannot edit its own counters, admin without the operator role cannot either, unregistered keeper revert |
| Expiry penalty | 10 % taken from locked bond only, available stake untouched, penalty recipient paid, zero-locked expiry takes nothing, operator-only, repeated penalties never exceed the bond, configuration cap of 5000 bps |
| Status / eligibility | jailed keeper ineligible and reversible, locked stake counts toward eligibility, pending unstake does not, raising `minStake` de-collateralises until topped up, unknown keeper has no status |
| Administration | every setter is admin-only, operator role revocation takes effect immediately, constructor rejects zero token/recipient/min stake and an out-of-range penalty |

`successRateBps` is asserted to be 6666 after two successes and one expiry, which also demonstrates
that the value is derived from counters rather than stored.

## 10. RebalanceCoordinator (56 tests)

`test/RebalanceCoordinator.t.sol` adds a coordinator, a mandate registry and a keeper registry to the
v4 harness, creates a second vault whose `coordinator` is the coordinator contract, and opens a
position at 600…1800 so the live tick (0) is outside the range and the trigger is met without a swap.
A small `PriceMover` contract performs real PoolManager swaps when a test needs the tick to move.

| Area | Tests |
| --- | --- |
| Round opening | mandate snapshot stored (vault, pool id, reference tick, version, deadline, status), permissionless open, stale reference tick rejected, trigger-not-met rejected, second round rejected, paused mandate, active cooldown, foreign vault (different coordinator), vault without a position |
| Submission | scored proposal fields, ineligible/unjailed keeper rejection, closed window, round not open, 16-proposal cap, deadline bounds |
| Constraint rejections | width, spacing, inverted ticks, reward cap, drift cap, centre deviation — each asserts the `ProposalRejected` reason code, that the proposal is stored as `Rejected` with score 0 and still counted toward the cap; tick containment rejection and acceptance |
| Scoring | penalty components for exact width, a 120-tick width delta and max reward at the default 25/25/50 ppm weights; LP-chosen mandate weights change the score (0/20/80 case); public `computeScore` arithmetic, weight-sum and weight-cap validation, out-of-range component rejection; stored weights and score unchanged after a mandate update; determinism across callers |
| Finalisation | window must be closed, lowest score selected with `ProposalSelected` topics, reward tie-break, earlier-submission tie-break, keeper address tie-break, proposal-id tie-break for one keeper in one block, no-eligible → `Expired`, stale mandate version rejects proposals at finalisation, permissionless and one-shot |
| Execution | `test_ExecuteIsAtomicMigrationThroughPositionManager` (one batched PositionManager call: the hook sees exactly the remove and add legs under one execution id, old NFT burned, new NFT owned and recorded with its ticks, both `RebalanceExecuted` events and `KeeperRewardPaid`, keeper counters and cooldown, cash + position value conserved for both currencies, LP can still exit), range migrated through the vault (new NFT owned by vault, ticks updated), keeper execution counter and reward recorded, keeper paid from escrow with the unused balance left for the LP, mandate cooldown starts, selected-keeper-only, unselected round rejected, deadline passed, stale mandate version, tick drift after a real swap, cooldown recorded after the round opened → `CooldownActive`, trigger no longer met at the live tick → `TriggerNotMet`, vault-call failure → `Failed` with the old NFT, its liquidity and both balances unchanged, no reward, bond released without penalty |
| Rewards | `test_ExecutePaysKeeperFromEscrow` (keeper token balance, escrow debit, escrow and coordinator `totalRewardsPaid`, keeper registry total, deposit/paid/refunded accounting), `test_OpenRoundRequiresFundedEscrow` (unfunded → `RewardEscrowUnderfunded`, partial funding still rejects, topping up to the cap opens the round), `test_EscrowRejectsPayoutAboveBalance` (insufficient escrow and a non-coordinator caller), `test_RewardCannotBePaidTwice` (escrow rejects a replayed round id, coordinator cannot execute the round twice, paid once), `test_CloseMandateRefundsEscrowToLp` (refund refused before closure and for non-LP callers, remainder paid after `closeMandate`, double refund reverts) |
| Bonds | selection bond locked at finalisation and released on execution, expiry applies the 10 % objective penalty and returns the remainder, cancellation by LP releases the bond, non-owner cancellation rejected |
| Replay / expiry / pause | `test_DuplicateProposalCannotExecuteTwice` (identical proposal stored twice, earlier id wins the tie, one payout, duplicate never selected), `test_ExpiredSelectionCannotExecuteOrPay` (after `expireSelectedProposal` the round cannot execute and the escrow is intact), `test_PausedVaultFailsExecutionWithoutPayingKeeper` (a pause between selection and execution fails the round with no payout, bond released, and the LP can still exit) |
| Views/admin | unknown round/proposal revert, score breakdown lookup guards, admin-only configuration with execution-window bounds |

## 11. Security (12 tests)

`test/Security.t.sol` reuses the real-stack harness and adds adversarial tokens, an LP contract that
can be re-entered, and pools whose currencies misbehave. Every case runs through the actual
PoolManager / PositionManager path; the forged and malformed payloads are submitted to
`PositionManager.modifyLiquidities` itself, not to the hook directly.

| Test | Asserts |
| --- | --- |
| `test_DepositRevertsWhenTokenReturnsFalse` | a token returning `false` fails the deposit with `PositionManagerCallFailed`; the LP keeps its balance |
| `test_DepositRevertsWhenTokenTransferReverts` | a reverting transfer is also a hard failure, balances untouched |
| `test_ReentrantTokenCannotReenterDeposit` | a token callback re-enters `deposit` as the owner; `nonReentrant` rejects it and the outer deposit settles exactly once |
| `test_ReentrantTokenCannotReenterWithdrawal` | the same guard on `withdrawAll`; the vault ends empty and the LP receives the proceeds (within 1 wei of rounding) |
| `test_UnexpectedBalancesStayInVaultAndReachTheLp` | tokens sent straight to the vault survive a migration untouched and are paid to the LP on exit; the keeper gets nothing |
| `test_RebalanceRevertsWhenMinOutNotMet` | a minimum-out above the real proceeds reverts the batch; old NFT, liquidity and context unchanged |
| `test_RebalanceRevertsWhenMaxInExceeded` | a maximum-in below the mint requirement reverts; both balances unchanged |
| `test_InitialMintRevertsWhenMaxInExceeded` | the same cap on the first mint; nothing minted, still `Initializing` |
| `test_ExecutionContextsAreUniqueAndCannotBeReplayed` | two migrations get different execution ids; a consumed leg is not authorized afterwards |
| `test_MalformedHookDataIsRejectedThroughPositionManager` | 97-byte hookData cannot mint through the real PositionManager |
| `test_ForgedExecutionContextIsRejectedThroughPositionManager` | a well-formed but forged execution id cannot mint to an outside address |
| `test_RemoveLiquidityWithoutContextIsRejected` | an outside caller cannot decrease the vault's position liquidity |

Gas snapshot (`forge test --gas-report`, optimizer runs 44,444,444, no IR): `executeRebalance`
12 calls, 23,247 min / 285,698 avg / 410,915 median / 520,151 max; `initializePosition` 228 calls,
23,201 min / 610,677 max; `exitPosition` 16 calls, 221,105 min / 295,281 max; `withdrawAll` 5 calls,
21,333 min / 81,144 max; `executeProposal` 20 calls, 23,795 min / 683,532 max. Test-level gas for the
full migration is ~1.8M including the harness and event decoding.

## 12. Invariant and fuzz campaign (6 tests)

Two stateful campaigns drive the real PoolManager and PositionManager through a handler contract
(`targetContract`), with 64 runs × 40 calls per run configured inline:

```text
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 40
```

### `test/invariant/VaultPrincipalInvariants.t.sol`

`LpInvariantHandler` fuzzes the LP surface: `deposit(amount0, amount1)`, `rebalance(width, centre)`
(tick-aligned, 600–2400 ticks, current liquidity preserved), `movePrice(targetTick)` with a real swap
through the pool, and `exitAndWithdraw(gate)` (1 in 16 calls, so the terminal exit does not end every
sequence).

| Invariant | Asserts |
| --- | --- |
| `invariant_CashPlusPositionCoversDeposits` | `cash + position value at the live price + priceDrawdown + roundingBudget >= deposits - withdrawals`. Position value is the token0/token1 amounts the position would return at the current `sqrtPriceX96`. |
| `invariant_VaultHoldsOnePosition` | while liquidity is non-zero the vault owns the recorded NFT and the PositionManager reports the same liquidity |

Accounting model: both demo currencies are 18-decimal and summed at par, so this is a token-unit
principal test, not a USD oracle. Every drop observed after a fuzzed swap is accumulated in
`drawnDown`, which is the only quantity allowed to absorb market-driven composition changes; a
migration preserves value at the price it executes at, so any loss it causes is unexplained and
breaks the invariant. `roundingBudget` is `2 + 4 × migrations` wei: decreases round down and mints
round up by at most one wei per currency per migration.

### `test/invariant/PayoutInvariants.t.sol`

`PayoutInvariantHandler` is the only staked keeper and fuzzes the coordinator surface:
`openRound()`, `propose(width, centreOffset, reward)`, `finalize()`, `execute()` (which immediately
attempts the same round a second time), and `advanceTime(seconds)`.

| Invariant | Asserts |
| --- | --- |
| `invariant_NoRoundPaysTwice` | the replay counter stays at zero and every round recorded as paid has `escrow.rewardPaid(roundId) == true` |
| `invariant_PayoutTotalsMatch` | `escrow.totalRewardsPaid == ghost paid` and `coordinator.totalRewardsPaid == escrow.totalRewardsPaid` |
| `invariant_EscrowAccountingCloses` | `escrowOf(mandate) + paid == the single LP funding`, so no wei is minted or stranded |
| `invariant_ExecutedRoundsKeepVaultConsistent` | after any executed/failed round the vault still owns the NFT and liquidity it reports |

## 13. Not yet covered

- Fork test against Base Sepolia deployments (local stack only, by design for this phase).
- Hook unit and hook integration suites still gate on `MockAuthorization`; the real
  factory → vault authorization path is covered by the vault, mandate, coordinator and security
  suites, not by those two.
- Production deployment: the script must use `HookMiner` with the CREATE2 deployer
  `0x4e59b44847b379578588920cA78FbF26c0B4956C` instead of the test contract, then pass the mined
  salt to `forge script`.
- Fee-on-transfer, rebasing and ERC777-style tokens are out of scope; the vault assumes standard
  ERC20 semantics (see [security.md](security.md) §5).
- No formal verification or long-running fuzzing campaign. The two invariants run 64 × 40 by default;
  raise `default.invariant.runs`/`depth` for a deeper soak.

## 14. Integrated end-to-end run (local chain)

Run on Anvil (chain id 84532) with the deployment from `deployments/local.json`, all five processes
live: node, indexer, API, Next.js dev server, three keeper agents. This is a chain run, not a test
harness: every value below comes from a transaction receipt or a contract read.

### Round 17 — competition, selection, migration, payout

| Step | Transaction | Observed result |
| --- | --- | --- |
| `openRound(mandateId, 3200)` | `0x3e61067b6fbdae546d88ef8043e23b97a5e5a184aacfae8b0a41068fb670d539` | round 17 opened, 45 s proposal window |
| Proposal 32 — Gamma | `0x475cdf49986733921eb173e952f2152bee381125d8e481310fadb86756dcb5b8` | range 1980…4380, ask 0.25, score 0.2667 |
| Proposal 33 — Alpha | `0x9198b5060112869cb4d25d32667228ab9be907cc2ee0ca44c464f6b5dc3c4b8c` | range 2880…3480, ask 0.40, score 0.2792 |
| Proposal 34 — Beta | `0x1721afdaf199df530ea3c6da8b6d0341e20e250c72385aff91e5003db85a5555` | range 2580…3780, ask 0.60, score 0.3167 |
| `finalizeRound(17)` | `0x1a72939c81a6c1685441f70bdc7c61b98f6180f0b9018616305121e22799456f` | proposal 32 selected (lowest score) |
| `executeProposal(17)` | `0x53dcaa15a5855732f7c2079ee619909d132c856271b7af49ef44df2d4c96608e` | two `LiquidityModificationAuthorized` events (burn −1e18, mint +1e18), NFT 5 → 6, ticks 1980…4380, payout 0.25 RX |

Post-conditions read back after the run:

| Check | Value |
| --- | --- |
| `PositionManager.ownerOf(6)` | vault `0x9409…68D8` |
| `vault.positionTokenId()` | 6 |
| `vault.currentTickLower/Upper()` | 1980 / 4380 |
| `coordinator.getRound(17).status` | Executed |
| `escrow.rewardPaid(17)` | true |
| `keeperRegistry.getKeeper(gamma)` | 3 successful, 0 expired, 0.75 RX earned |
| API `/api/health` | ok, lag 0, counts 1/2/16/35/4/3/3 at the time of the check (agents keep proposing afterwards) |
| API keeper record vs `getKeeper` | identical counters and rewards |

### LP pause and resume

| Action | Transaction | Status |
| --- | --- | --- |
| `pauseManagement()` | `0xfbef1f4d692355b9be85a6ee2b8bc5dba5646fce4dacf4a6fb958f7dfd5c785c` | 1 (Active) → 2 (Paused) |
| `resumeManagement()` | `0x6d11e3285fb9433145b8bd9c2c550a228904bab0276e595f1b3a772751391cde` | 2 (Paused) → 1 (Active) |

While paused, `openRound` reverts with the vault-status error and the coordinator refuses to
execute; the UI disables management controls and keeps the exit available.

### Emergency exit

Covered by the Foundry suite rather than re-run on the demo vault (the vault is the LP's only demo
position and was left usable): `test_ExitClosesPositionAndKeepsAssetsInVault`,
`test_ExitIsAvailableWhilePausedWithoutCoordinator`, `test_ExitRejectsNonOwner`, `test_ExitTwiceReverts`,
`test_WithdrawRequiresClosedStatus`, `test_WithdrawPaysOnlyTheOwner`, and the hook's
`test_RemoveLiquidity_AuthorizedExit`. All pass in §7 and §11.

### Reproducing

The commands below are a historical local-chain procedure. Do not run them for the application.
The current startup is in `docs/frontend-testing-guide.md`.

```bash
npm run anvil            # historical only
npm run local:deploy     # historical only; rewrites .env
npm run indexer & npm run api & npm run web &
npm run keepers
npm run local:move       # move price out of the active range
```

Rounds 13–16 in the local database are earlier test artefacts (expired, gas-starved, wrong-deadline
rejection, then a UI-driven execution) kept deliberately to exercise the failure paths; round 17 is
the clean release demonstration.

## 15. V2 feasibility tests (6)

Added on 2026-11-22 for the portfolio architecture decision
([adr-0001-portfolio-architecture.md](adr-0001-portfolio-architecture.md)). They run against the
pinned v4 stack and use pools without the RebalanceX hook, so they isolate what the official
PositionManager supports; hook gating is analysed in the ADR.

```bash
forge test --root backend/contracts --match-contract PortfolioFeasibilityTest -vv
```

| Test | Proves | Gas (inner call) |
| --- | --- | --- |
| `test_TwoPoolsMintInOneTransaction` | two mints across two pools in one `modifyLiquidities`, one settlement pair per currency | 660,303 |
| `test_RebalanceAcrossPoolsWithoutTokenTransfers` | decrease+burn in pool A and mint in pool B move principal with no ERC20 transfer and ≤2 wei drift | 358,536 |
| `test_FourPositionsInOneTransactionGas` | four positions in one call stay well inside a block | 864,775 |
| `test_ExitAllPositionsReturnsAssetsInOneCall` | exit-all for two NFTs is one call | test-level 661,234 |
| `test_PositionNftCannotBeMovedByNonOwner` | ERC721 ownership blocks third-party transfer | — |
| `test_PositionManagerRejectsSwapAction` | `SWAP_EXACT_IN_SINGLE` is not a PositionManager action | reverts as expected |

These raise the suite total to **227** (221 V1 + 6 feasibility).

## 16. V2 Phase 1: portfolio authorization and custody

Status: Phase 1 evidence below; Phase 2 (portfolio rounds, plan validation and keeper execution) is
covered in §16b. Design and data model:
[portfolio-design.md](portfolio-design.md).

```bash
forge test --root backend/contracts --match-contract "PortfolioAuthorizationRegistryTest|PortfolioVaultTest" -vv
```

R1 proof — the existing hook bytecode with `PortfolioAuthorizationRegistry` as its authorization
source:

| Test | Proves |
| --- | --- |
| `test_MultiPoolLegsAuthorizedForOneExecution` | both pool legs authorized under one execution id |
| `test_MultiPoolMintRunsThroughHookInOneBatch` | two mints across two pools in one `modifyLiquidities`, one hook approval per leg |
| `test_ClosedExecutionCannotBeReplayed` | replay after close reverts with `LiquidityModificationNotAuthorized` |
| `test_ReplayIsRejectedEvenWithSameLegs` | a closed/old execution never authorizes |
| `test_UndeclaredPoolLegIsRejected` | undeclared delta is rejected |
| `test_OpenExecutionWithDuplicateLegsReverts` | duplicate legs rejected at open |
| `test_UnsupportedPoolCannotBeAuthorized` | pool must be enabled for the V2 hook |
| `test_OnlyRegisteredPortfolioCanOpenExecution` | only a registered portfolio can open a context |

Phase 1 custody:

| Test | Proves |
| --- | --- |
| `test_MintsTwoPoolsIntoOneVault` | two pools become two NFTs owned by one portfolio vault, membership hash/version updated |
| `test_MultiPoolMintEmitsHookApprovalPerLeg` | the batch is authorized per leg through the real hook |
| `test_ExitAllClosesPositionsAndReturnsAssetsToVault` | all positions burned, assets back in the vault, `Closed` |
| `test_WithdrawOnlyAfterCloseAndOnlyToOwner` | withdrawal is owner-only and only after close |
| `test_AddPositionsBeyondLimitReverts` | 4-position gas-measured bound enforced |
| `test_NonOwnerCannotMintOrDeposit` | owner-only custody |
| `test_PausedPortfolioCannotMintOrConfigureButCanExit` | pause blocks mint/configuration, exit still works |
| `test_AllocationAndBudgetUpdateVersionWhenIdle` | configuration updates bump `version` |
| `test_AllocationRequiresMatchingPositionCount` | weights must match membership |
| `test_RiskBudgetCannotExceedMeasuredLimit` | budget cannot exceed the registry cap |
| `test_ExecutePlanIsCoordinatorOnly` | only the bound coordinator can reach the execution entry point |
| `test_ExitIsNotReplayable` | exit requires `Active`/`Paused`, replay rejected |
| `test_PortfolioIdentity` | id, owner, mandate, status, registry wiring |

Factory and child-vault membership (24 tests):

```bash
forge test --root backend/contracts --match-contract "PortfolioFactoryTest|PortfolioMembershipTest" -vv
```

| Test | Proves |
| --- | --- |
| `test_CreatePortfolioBindsOwnerAndRegisters` | factory deploys and registers; `owner()` is the creating LP |
| `test_PortfolioIdsAreUniquePerCreation` | per-owner nonce makes every id and vault unique |
| `test_OwnerScopedLookupDoesNotLeakOtherLpPortfolios` | another LP sees zero portfolios and cannot manage the vault |
| `test_FactoryIsOnlyRegistrationSource` | a direct `registerPortfolio` call reverts `Unauthorized` |
| `test_RegistrationRequiresConfiguredFactory` | creation reverts until the registry points at the factory |
| `test_CreationPauseBlocksNewPortfoliosOnly` | pause blocks creation; an existing LP can still `exitAll` |
| `test_OnlyAdminCanPauseCreation` | pause is admin-only |
| `test_NewPortfolioStartsActiveVersionOne` | initial status/versions |
| `test_StatusTransitionsAreOwnerOnly` | pause/resume authorization and status changes |
| `test_CreationEmitsPortfolioCreated` | creation event with id/owner/mandate |
| `test_AddChildVaultBumpsMembership` | child vault added; membership version/hash change, config version does not |
| `test_RemoveChildVaultBumpsMembership` | removal by swap-and-pop, version bump |
| `test_OnlyOwnerCanAddOrRemoveChildVaults` | another LP cannot add or remove |
| `test_ChildOwnedByAnotherLpIsRejected` | child must be controlled by the portfolio owner |
| `test_UnregisteredChildIsRejected` / `test_NonVaultAddressIsRejected` | child must be factory-registered |
| `test_InactiveChildIsRejected` | paused/closed child rejected |
| `test_PairMismatchIsRejected` | child token pair must match the portfolio pair |
| `test_DuplicateMembershipIsRejected` | no duplicate child |
| `test_RemovingNonMemberIsRejected` | explicit membership error |
| `test_ChildLimitIsBounded` | 4-child gas-measured cap |
| `test_PausedPortfolioCannotChangeMembershipButCanResume` / `test_ClosedPortfolioCannotChangeMembership` | status transitions gate membership |

### Supported pools (18 tests)

```bash
forge test --root backend/contracts --match-contract PortfolioPoolRegistryTest -vv
```

Real PoolManager, PositionManager, Permit2 and a mined `RebalanceXHook`; two initialized 0.05 %/10
and 0.30 %/60 pools sharing one pair.

| Test | Proves |
| --- | --- |
| `test_RegistersMultipleFeeTiersForOnePair` | two fee tiers register; ids, order, support flag and full `PoolConfig` (key, initialized, timestamps) |
| `test_UnknownPoolConfigIsEmpty` | unknown pool reads as empty config |
| `test_UninitializedPoolIsRejected` | key never initialized on this PoolManager → `PoolNotInitialized` |
| `test_WrongHookIsRejected` | `hooks = 0` → `UnsupportedHook` |
| `test_HookCannotBeRetrofittedToAnInitializedPool` | hook changes the pool id; the hookless pool fails `UnsupportedHook`, the hook-described id fails `PoolNotInitialized` |
| `test_UnorderedOrZeroCurrencyIsRejected` | inverted, zero and equal currencies → `InvalidPoolKey` |
| `test_InvalidTickSpacingIsRejected` | `0` and `40_000` spacing → `InvalidTickSpacing` |
| `test_InvalidFeeIsRejected` | dynamic-fee flag and `1_000_001` → `UnsupportedFee` |
| `test_DuplicateRegistrationIsRejected` | same id twice → `PoolAlreadyRegistered` |
| `test_DeactivatedPoolCannotBeReRegistered` | deactivation does not free the id |
| `test_DeactivationTogglesSupport` | support flips without adding a second registration |
| `test_CannotDeactivateUnregisteredPool` | `PoolNotRegistered` |
| `test_PoolManagerMismatchIsRejected` | PositionManager bound to another PoolManager → `IncompatiblePositionManager` |
| `test_HookBoundToAnotherRegistryIsRejected` | hook whose `AUTHORIZATION` is another registry → `IncompatibleHook` |
| `test_HookPermissionFlagsAreValidated` | address without exactly the `0xA00` bits → `InvalidHookPermissions` |
| `test_HookIsLockedAfterFirstRegistration` | `setHook` after registration reverts |
| `test_OnlyAdminCanRegisterOrDeactivate` | both admin-only |
| `test_PoolIdAtIndexOutOfRangeReverts` | pool list bounds |

### Capital allocation (13 tests, in `PortfolioVaultTest`)

A controller is appointed with `setCoordinator`; the portfolio holds two positions in two enabled
pools of one pair.

| Test | Proves |
| --- | --- |
| `test_ControllerAllocatesCapitalBetweenPositions` | one batch moves liquidity source→destination, both hooks legs share one `Rebalance` execution id, NFTs and token balances stay in custody, membership unchanged |
| `test_OnlyControllerCanAllocate` | the LP and a stranger are both `Unauthorized` |
| `test_ForeignPortfolioControllerCannotAllocate` | another portfolio's controller cannot touch this vault |
| `test_AllocationRequiresActiveStatus` | paused portfolio rejects allocation |
| `test_AllocationRejectsInvalidSlots` | out-of-range slot, same slot |
| `test_AllocationIsBoundedBySourceLiquidity` | cannot move more liquidity than the source holds |
| `test_AllocationCannotDrainPosition` | a full drain would leave an un-pokeable zero-liquidity slot and block `exitAll`, so it reverts `AllocationDrainsPosition`; the LP still exits after a near-full move |
| `test_AllocationRespectsPortfolioBudget` | increase amount cap from `RiskBudget` |
| `test_AllocationRejectsDisabledDestinationPool` | deactivated destination pool → `PoolNotEnabled` |
| `test_AllocationRejectsLongDeadline` | 30-minute deadline window |
| `test_AllocationExecutionCannotBeReplayed` | context closed; the old execution id is not authorized |
| `test_LpCanExitAfterAllocation` | LP `exitAll` + `withdraw` still work after a controller allocation |
| `test_ExitWorksAfterPoolDeactivation` | deactivation never blocks the LP's emergency exit |

### Token-pair invariant (4 tests, in `PortfolioVaultTest`)

| Test | Proves |
| --- | --- |
| `test_MixedPairMintIsRejected` | a batch containing a second pair reverts `TokenPairMismatch(1)` and records nothing |
| `test_LaterMintCannotChangeTokenPair` | a later batch cannot switch an existing portfolio's pair |
| `test_UnorderedPoolKeyIsRejected` | non-canonical key in a mint request → `InvalidPoolKey(0)` |
| `test_DeactivatedPoolBlocksNewPositions` | `PoolNotSupported` while disabled, works again after reactivation |

### Portfolio mandate and risk budget (54 tests)

`PortfolioMandateRegistryTest` runs against the real PoolManager/PositionManager/Permit2 stack, a
mined hook and two registered pools, so every mandate is validated against live portfolio state.

```bash
forge test --root backend/contracts --match-contract PortfolioMandateRegistryTest -vv
```

| Test | Proves |
| --- | --- |
| `test_CreateMandateStoresLimitsAndVersion` | every field, unit, status, version 1, timestamps and pool caps round-trip |
| `test_PoolPermittedReads` | `isPoolPermitted` and `poolLimitOf`, including unknown pools |
| `test_CreateMandateRejectsNonOwner` / `test_UpdateMandateIsOwnerOnly` / `test_LifecycleIsOwnerOnly` | create, update, pause, resume and close are owner-only |
| `test_CreateMandateRejectsUnknownPortfolio` | portfolio must be registered |
| `test_CreateMandateRejectsDuplicate` | one mandate per portfolio |
| `test_CreateMandateRejectsInvalidPositionCaps` | `maxActivePositions` must be `1..4` |
| `test_CreateMandateRejectsInvertedOrZeroBudgets` | zero budgets and portfolio cap below the per-position cap are rejected |
| `test_CreateMandateRejectsInvalidWeights` | weight sum, target length and deviation are bounded |
| `test_CreateMandateRejectsInvalidWindows` | proposal/execution/cooldown windows must be `<= 30 days`, proposal/execution non-zero |
| `test_CreateMandateRejectsUnknownOrDuplicatePools` | permitted pools must be registered, unique and non-empty |
| `test_CreateMandateRejectsInvalidPoolCaps` | caps are parallel, non-zero and `<=` the portfolio cap |
| `test_UpdateMandateBumpsVersionAndChangesLimits` | update replaces limits and bumps the version |
| `test_UpdateMandateRejectsInvalidParams` | invalid updates change nothing |
| `test_PauseAndResumeLifecycle` | pause clears currentness; resume restores it; double pause rejected |
| `test_CloseIsTerminal` | closed cannot be closed again, updated or resumed |
| `test_MissingMandateIsRejected` | unknown mandate is rejected for lifecycle and execution reports |
| `test_RecordExecutionOnlyCoordinator` | coordinator records the cooldown timestamp; a stranger is rejected |
| `test_ValidatePlanAcceptsWithinBudget` | a complete plan inside every budget passes with `NONE` |
| `test_ValidatePlanRejectsStaleMandateVersion` | an update invalidates a previously valid plan |
| `test_ValidatePlanRejectsStalePortfolioVersion` | a vault `setRiskBudget` bump invalidates the plan |
| `test_ValidatePlanRejectsStaleMembership` | adding a position invalidates the plan |
| `test_ValidatePlanRejectsTooManyPositions` | plan count must equal live membership and fit `maxActivePositions` |
| `test_ValidatePlanRejectsPoolNotPermitted` | a slot in a non-permitted pool is rejected |
| `test_ValidatePlanRejectsPositionAboveCap` | per-position cap enforced |
| `test_ValidatePlanRejectsPoolBudgetExceeded` | per-pool aggregate cap enforced |
| `test_ValidatePlanRejectsPortfolioBudgetExceeded` | portfolio-wide token cap enforced |
| `test_ValidatePlanRejectsRewardAboveCap` | keeper reward cap enforced |
| `test_ValidatePlanRejectsInvalidDeadlines` | proposal deadline must lie inside its window, execution in `proposalDeadline .. now + executionWindow`, and never before the proposal deadline — all `DEADLINE_INVALID` |
| `test_CreateMandateRejectsExecutionWindowShorterThanProposalWindow` | the window pair must admit at least one execution deadline, so `executionWindowSeconds >= proposalWindowSeconds` |
| `test_ValidatePlanRejectsForeignPortfolioId` | a plan bound to one portfolio is rejected by another before membership or budgets |
| `test_ValidatePlanRejectsStaleRound` | a plan scored for another round → `STALE_ROUND` |
| `test_ValidatePlanRejectsTamperedPlan` | editing amounts, target liquidity or keeper after scoring, or forging the hash → `PLAN_HASH_MISMATCH` |
| `test_PlanHashIsDeterministicAndFieldSensitive` | the hash is deterministic, every committed field (portfolio, versions, round, keeper, reward, deadlines, each leg field) changes it, and `planHash` is excluded from its own preimage |
| `test_ScoreIsImmutableAcrossMandateUpdates` | a breakdown computed from a mandate snapshot keeps its score after `updateMandate`; a snapshot rebuilt from the new mandate scores lower |
| `test_ValidatePlanRejectsForeignVault` | a leg naming another custody vault → `POSITION_NOT_MEMBER` |
| `test_ValidatePlanRejectsOversizedPlan` | more than `MAX_PLAN_POSITIONS = 4` legs → `POSITION_COUNT`, the same code that rejects partial coverage |
| `test_ValidatePlanRejectsInvalidReferenceTick` | reference outside the range, drift wider than the range; the exact width and a boundary reference are accepted |
| `test_ValidatePlanRejectsUnboundedLiquidity` | target liquidity above `type(uint96).max` → `LIQUIDITY_TOO_LARGE` instead of a price-math revert |
| `test_ValidatePlanRejectsUnderDeclaredGrowth` | declaring today's capital while targeting 10x liquidity → `UNDER_DECLARED_AMOUNT` |
| `test_ValidatePlanAcceptsGrowthDeclaredAtTargetBound` | a growth plan declaring the target's worst-case bound passes |
| `test_ValidatePlanRejectsGrowthPastPoolBudget` | the same growth plan past a 0.3-token pool cap → `POOL_BUDGET_EXCEEDED` |
| `test_ValidatePlanRejectsWeightOutOfBand` / `test_ValidatePlanRejectsWeightSum` | slot target band and 10,000 sum enforced |
| `test_ValidatePlanAcceptsAmountsAtTheCapitalBound` | declaring exactly the worst-case capital of each leg is accepted |
| `test_ValidatePlanRejectsAmountOneWeiBelowBound` | one wei below the capital bound → `UNDER_DECLARED_AMOUNT` |
| `test_PoolBudgetBoundaryAtTheCapitalBound` | a pool cap set exactly to the capital bound is inclusive; one wei less rejects with `POOL_BUDGET_EXCEEDED` |
| `test_ValidatePlanRejectsUnderDeclaredOverAllocation` | a plan declaring 1 wei while the position holds ~20 tokens past a 10-token pool cap is rejected, so under-declaring cannot buy budget |
| `test_ValidatePlanRejectsBadSlotsAndRanges` | slot bounds, duplicates and inverted ranges are rejected before budget checks |
| `test_ValidatePlanRejectsPausedMandate` / `test_ValidatePlanRejectsClosedMandate` | inactive mandate rejects every plan |
| `test_PortfolioIsolationBetweenOwners` | mandates are keyed per portfolio; no LP can read-drive or mutate another's |
| `test_PortfolioIsolationBetweenPlans` | a plan stamped for one portfolio is stale for another |

### Portfolio allocation and risk math (32 tests)

`PortfolioAllocationLibTest` exercises the pure library directly with no chain state, so every branch
is a boundary, rounding or domain test.

```bash
forge test --root backend/contracts --match-contract PortfolioAllocationLibTest -vv
```

| Test | Proves |
| --- | --- |
| `test_AmountsAtRangeLowerIsAllToken0` / `test_AmountsAtRangeUpperIsAllToken1` | at each range edge one leg is zero and the other equals its capital bound exactly |
| `test_AmountsOutsideRangeCollapseToOneLeg` | below/above the range holds the full bound of a single leg |
| `test_BoundsCoverEveryInRangePrice` | the price-free bound is `>=` the actual amount at every sampled in-range price |
| `test_AmountsRoundUpByAtMostOneWei` | amounts are conservative and round up by at most 1 wei |
| `test_ZeroLiquidityIsZero` | zero liquidity yields zero amounts and zero bounds, no division or revert |
| `test_MaximumLiquidityDoesNotOverflow` | `type(uint128).max` liquidity stays finite and below `2^192` |
| `test_InvalidRangesRevert` | inverted, equal and out-of-domain ticks revert `InvalidInput` |
| `test_CurrentAllocationSumsPositions` / `test_CurrentAllocationWithZeroPositions` | allocation sums per position, and an empty portfolio is zero |
| `test_CurrentAllocationRejectsLengthMismatch` | mismatched array lengths are rejected instead of reading garbage |
| `test_EffectiveAmountsUseWorstCaseCapital` | under-declared legs take the bound; over-declared legs stay declared |
| `test_EffectiveAmountsRejectEmptyAndMismatched` | a plan with no liquidity vector is rejected |
| `test_EffectiveLiquidityUsesTheLargerSide` | `max(current, target)` including both zero and both at `type(uint128).max` |
| `test_EffectiveAmountBoundsFollowTargetLiquidity` | growth raises the bound to the target's, a smaller target never lowers it, zero/zero is zero |
| `test_EffectiveAmountsGrowWithTargetLiquidity` | a leg declaring today's capital but targeting 10x is bounded by the target, so the declared amounts cannot hide the growth |
| `test_IsUnderDeclared` | each leg is compared independently, equality is not under-declared |
| `test_PoolBudgetBoundaryIsInclusive` / `test_PortfolioBudgetBoundaryIsInclusive` | `cap` passes, `cap + 1` fails, zero caps reject any amount |
| `test_PositionLimitBoundary` | `0` and above-max counts are rejected, `1..max` accepted |
| `test_WeightBpsRoundingAndClamp` | floor rounding, zero total, and the 10,000 clamp |
| `test_WeightsVectorAlwaysSumsToTenThousand` / `test_WeightsVectorSimpleSplit` | remainder goes to the largest leg so the vector sums to exactly 10,000 |
| `test_WeightsVectorZeroAndEmpty` / `test_WeightsVectorRejectsTooManyLegs` | all-zero, empty and over-long vectors |
| `test_DeviationBoundaries` | both edges of the band, zero deviation, and the saturated lower edge |
| `test_AllWithinDeviation` | every leg must be in band; a length mismatch is not valid |
| `test_WeightConfigValidation` | sum, per-leg maximum, empty vector and deviation bound |
| `test_ConservationWithinRoundingTolerance` / `test_AbsDiff` | conservation is symmetric and bounded by one wei per position |
| `test_Token1ValueAtParity` / `test_Token1ValueOverflowReverts` | same-pair valuation at 1:1 and a hard revert instead of a wrap |

These 166 V2 Phase 1 tests, plus the 18 scoring tests in §16a and the 35 coordinator tests in §16b,
bring the suite total to **446** (221 V1 + 6 feasibility + 166 V2 Phase 1 + 18 portfolio scoring + 35
portfolio coordinator).

## 16a. Portfolio scoring (18 tests)

`PortfolioScoringLibTest` exercises the pure scoring library through a thin harness, so every assertion
is exact integer arithmetic with no chain state.

```bash
forge test --root backend/contracts --match-contract PortfolioScoringLibTest -vv
```

| Test | Proves |
| --- | --- |
| `test_PerfectPlanScoresZero` | a plan matching every preference scores 0 on all five components |
| `test_AllocationPenaltyIsTotalVariation` | `Σ|diff|/2` gives 1,000 bps → `1e17`, and a disjoint allocation saturates at `1e18` |
| `test_WidthPenaltyAveragesLegsEqually` | per-leg width deviation is exact and averaged `1/n` across legs |
| `test_WidthPenaltyClampsAboveTheNormaliser` | a width deviation above the normaliser saturates instead of exceeding the scale |
| `test_CenterPenaltyUsesIntegerMidpoint` | the V1 midpoint convention, zero at the reference, and clamping at the normaliser |
| `test_RewardPenaltyBoundaries` | zero, half the cap, above the cap and `type(uint256).max` all stay bounded |
| `test_BudgetPenaltyUsesTheLargerLeg` | utilisation of each token cap separately; the larger one wins; above-cap clamps |
| `test_ZeroNormalisersDisableComponents` | zero normalisers switch a component off rather than dividing by zero |
| `test_EmptyTargetsDisableAllocationComponent` | no configured targets means no allocation preference |
| `test_ScoreIsBoundedForExtremeInputs` | full tick range, 1-tick normalisers and maximum amounts still score `<= 1e18` |
| `test_WeightedScoreIsExact` | all five components and the ppm weighted sum equal a hand-computed value |
| `test_ScoreIsDeterministic` | identical inputs give identical breakdowns, including from a second harness instance |
| `test_WeightsMustSumToOneMillion` / `test_WeightAboveMaximumIsRejected` | sum and 50 % per-component cap validation |
| `test_ComponentAboveScaleIsRejected` | `computeScore` refuses a tampered component above `SCORE_SCALE` |
| `test_BreakdownRecomputesToItsScore` | the exposed breakdown is self-consistent through `computeScore` |
| `test_InvalidInputsAreRejected` | empty/oversized plans, mismatched target or reference lengths, weights above 10,000 |
| `test_EqualScoreTieBreaksAreTotalAndOrdered` | equal scores break on reward, then deadline, then keeper, then plan hash, and a lower score always wins |

## 16b. Portfolio coordinator (35 tests)

`PortfolioCoordinatorTest` runs the full V2 stack on a local v4 deployment: PoolManager, per-pool
PositionManager, mined hook, authorization registry, portfolio factory/vault, portfolio mandate
registry, keeper registry, portfolio reward escrow and the coordinator. It also covers the escrow's
payout and refund guards, which only exist for this flow.

```bash
forge test --root backend/contracts --match-contract PortfolioCoordinatorTest -vv
```

| Test | Proves |
| --- | --- |
| `test_OpenRoundSnapshotsState` | the round stores mandate/portfolio/membership versions and hash, deadlines, and both sides of the round lock agree |
| `test_OpenRoundRequiresTrigger` | an in-range portfolio is not triggered; an out-of-range one opens |
| `test_OpenRoundRejectsDuplicateRound` | one round per portfolio, with the open round id in the error |
| `test_OpenRoundRejectsCooldown` | the cooldown starts at `lastExecutedAt`, blocks the next open, and expires |
| `test_OpenRoundRequiresFundedEscrow` | an underfunded escrow cannot open a round |
| `test_OpenRoundRequiresPortfolioCoordinator` | a vault bound to no coordinator cannot be driven |
| `test_RoundLockFreezesConfiguration` | while open, allocation and mandate updates revert, so scoring inputs cannot move |
| `test_SubmitScoresAndStoresPlan` | a valid plan is scored, the breakdown equals the pure library result, and the weights are the mandate's |
| `test_SubmitRecordsRejectedPlanWithReason` | a bad portfolio binding is stored as `Rejected` with zero score and still counted |
| `test_SubmitRejectsInvalidRangeWithReason` | an inverted range is rejected with the mandate's `RANGE_INVALID` |
| `test_SubmitRejectsWrongKeeperBinding` / `test_SubmitRejectsIneligibleKeeper` | `plan.keeper == msg.sender` and keeper eligibility are enforced before storage |
| `test_SubmitAfterProposalDeadlineReverts` | submissions close with the proposal window |
| `test_FinalizeBeforeDeadlineReverts` | finalisation is only after the window |
| `test_FinalizeSelectsLowestScore` | lowest score wins and the round adopts that plan's execution deadline |
| `test_FinalizeTieBreaksOnKeeperAddress` | equal score, reward and deadline resolve on the lower keeper address, independent of order |
| `test_FinalizeRejectsIneligibleKeeperAndFallsBack` | a keeper that drops below the bond mid-round is rejected and the next best wins |
| `test_FinalizeWithoutProposalsExpiresRound` | no proposals → `Expired`, lock released, round terminal, next round can open |
| `test_ExecuteRequiresSelectedKeeper` | only the selected keeper may execute |
| `test_ExecuteAfterExecutionDeadlineReverts` | the execution window is enforced |
| `test_ExecuteRechecksCampaignTickDrift` | a plan valid at submission is refused when the live tick is outside its drift budget |
| `test_ExecuteRechecksPoolEnablement` | a pool disabled after selection blocks execution |
| `test_ExecuteRechecksKeeperEligibility` | a keeper who unstakes after selection cannot execute |
| `test_ExecuteSucceedsAcrossTwoPools` | the real module runs: both pools decrease, both new positions mint at the plan's range, old ids burn, token ids/epochs/`membershipVersion`/`membershipHash` all move, the authorization context closes, the reward is paid once and the round is terminal |
| `test_ExecuteFinalLegFailureRevertsWholeBatch` | a revert in the last minting leg (ticks misaligned to pool B) rolls the whole batch back: no token id, liquidity, tick, epoch, version or digest moves, the context stays closed, the round is `Failed` and nothing is paid |
| `test_ExecuteSuccessWithStubbedVaultPaysKeeper` | with the vault call stubbed, the coordinator's success branch is isolated: `Executed`, one payout, reward accounting, lock released, custody untouched |
| `test_ModuleCannotBeCalledDirectlyForAnyEffect` | the execution module is inert outside `PortfolioVault`'s delegatecall: a stranger and a `vm.prank` of the coordinator both revert `Unauthorized`, and no authorization context, NFT, round lock, membership version or position epoch moves |
| `test_SubmitRejectsSeventeenthProposal` | a round stores at most `MAX_PROPOSALS_PER_ROUND` (16) proposals and the next one reverts `TooManyProposals(roundId)` |
| `test_SubmitRejectsPlanFromAnotherRound` | a plan naming a previous round is rejected with `STALE_ROUND` and stored as `Rejected` |
| `test_FinalizeTieBreakPrefersEarlierProposalDeadline` | equal score and reward resolve on the earlier proposal deadline, ahead of the keeper-address tie-break |
| `test_ExpireAfterExecutionDeadline` | permissionless expiry records the keeper's missed commitment and blocks execution |
| `test_ExpireBeforeDeadlineReverts` | expiry is only after the execution deadline |
| `test_CancelByOwnerAndAdmin` | owner/admin cancellation, stranger rejection, double cancel rejection, selected proposal cancelled too |
| `test_EscrowPaysOnlyTheCoordinatorOncePerRound` | foreign payer rejected, one payout per round id, mandate cap enforced |
| `test_EscrowRefundRequiresClosedMandate` | refund only after closure, and the full balance returns to the LP |

## 17. Indexer V2 event tests (3 tests)

`backend/indexer/test/portfolio-events.test.ts` closes the gap left by the contract suites: the V2
fold in `backend/indexer/src/index.ts` was previously untested. The tests build real log objects with
viem (`encodeEventTopics` / `encodeAbiParameters`), decode them through the same `portfolioEventGroups`
the indexer uses, and fold them with `applyPortfolioLog`, so the ABI selection, decoding and derived
state are exercised together.

```bash
cd backend/indexer && npm test
```

| Test | Proves |
| --- | --- |
| creation and lifecycle | portfolio registration, vault creation, position add/update, allocation and risk-budget events, round open, rejected/submitted/selected proposals, execution, escrow funding/payout, pause and exit all fold into the expected snapshot |
| ordering and idempotency | the same logs delivered shuffled and duplicated produce the same snapshot, and every `txHash:logIndex` is applied once |
| unknown/foreign logs | logs from unrelated contracts or unknown topics are ignored without corrupting state |

This is a decode/fold test with encoded fixtures, not a live-RPC or reorg test; that limitation is
recorded in [security.md](security.md) §5.

## 18. Base Sepolia V2 run

The full LP/keeper portfolio flow was executed on a public network, against the official Uniswap v4
deployment, with two independent keeper wallets:

- deployment and every onchain assertion: [deployment.md](deployment.md) §12;
- addresses, transaction hashes and the observed value table: §12.3–§12.5;
- the PRD §31 mapping of those results: [v2-acceptance.md](v2-acceptance.md).

The run covers: two positions in two pools sharing one pair, two competing valid plans plus one
deliberately invalid plan, deterministic selection, multi-position execution with hook authorization on
every leg, reward and reputation updates only after success, and LP pause + exit. It does **not** prove
audit status, production safety, profitability or support for arbitrary pools; those are explicitly out
of scope in the acceptance document.
