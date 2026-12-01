# Security model, test coverage and residual risk

Source of truth for what RebalanceX enforces, where it is enforced, which test proves it, and what is
deliberately out of scope. Implementation details live in the per-contract design docs
([vault](vault-design.md), [mandate](mandate-design.md), [coordinator](coordinator-design.md),
[hook](hook-design.md), [escrow](escrow-design.md), [keeper](keeper-design.md)).

Test evidence: `backend/contracts/test/*.t.sol`, all run against a locally deployed Uniswap v4
`PoolManager` + `PositionManager` (only the hook's authorization registry is mocked in the hook unit
and hook integration suites; the vault, factory, mandate, keeper and coordinator suites use the real
stack end to end).

## 1. Scope and assets

| Asset | Custody |
| --- | --- |
| LP principal (both pool currencies) | `PositionVault` balance + the vault-owned PositionManager NFT |
| Position NFT | `PositionVault` (`ownerOf(tokenId) == vault`) |
| LP reward escrow | `RewardEscrow`, refundable to the mandate owner only |
| Keeper stake | `KeeperRegistry`, locked/released/slashed by its operator (the coordinator) |
| Mandate rules | `MandateRegistry`, LP-owned |

Trusted components: v4 `PoolManager`, v4 `PositionManager`, canonical Permit2. `RebalanceXHook` is
trusted only to gate liquidity modifications; it holds no funds.

Untrusted: keepers, third parties, arbitrary tokens, and any caller of a permissionless function
(`openRound`, `submitProposal`, `finalizeRound`, `expireSelectedProposal`).

## 2. Authority matrix

| Action | Authorized caller | Enforced by |
| --- | --- | --- |
| `deposit`, `initializePosition`, `pause/resumeManagement`, `exitPosition`, `withdrawTokens`, `withdrawAll` | vault `owner` | `onlyOwner` |
| `executeRebalance` | vault `coordinator` | `onlyCoordinator` |
| `allocate` (V2 portfolio) | portfolio `controller` (the LP-appointed coordinator); may only decrease/increase liquidity between two positions of the same portfolio | `onlyCoordinator` + custody/mandate/pair/enabled-pool checks |
| `createVault` | anyone, for a globally unique mandate id; requires supported pool, factory hook and a configured mandate registry | `PositionVaultFactory.createVault` |
| `setHook`, `setMandateRegistry`, `setPoolSupport`, `registerPool`, `setCreationPaused`, `setAdmin` | factory/registry admin | `onlyAdmin` |
| `create/update/pause/resume/closeMandate` | mandate owner (the vault's LP) | `MandateRegistry._requireOwner` |
| `recordExecution` (mandate) | the vault's coordinator | `MandateRegistry.recordExecution` |
| `createPortfolio` | anyone; the id is derived from caller, mandate and per-owner nonce | `PortfolioFactory.createPortfolio` |
| `create/update/pause/resume/close` (V2 portfolio mandate) | the portfolio's LP | `PortfolioMandateRegistry` owner check + registered-portfolio check |
| `recordExecution` (V2 portfolio mandate) | the portfolio's coordinator | `PortfolioMandateRegistry.recordExecution` |
| `validatePlan` (V2 portfolio mandate) | anyone; read-only | `view` function, no state change |
| `recordExecution`, `lockBond`, `releaseBond`, `recordExpiry` (keeper) | keeper-registry operator | `KeeperRegistry` operator gate |
| `payKeeper` | the mandate's coordinator | `RewardEscrow.payKeeper` |
| `refund` | anyone, once the mandate is `Closed`, paid to `mandate.owner` | `RewardEscrow.refund` |
| Any liquidity modification on a managed pool | only an active vault execution context | `RebalanceXHook` → factory → vault |

The V2 portfolio mandate adds no custody authority. It moves no tokens, names no recipient and
performs no external call; it stores integer token amounts and basis-point shares only, so no oracle
or USD valuation is consulted. Plans bind `mandateVersion`, `portfolioVersion`, `membershipVersion`
and `membershipHash`; a mismatch is rejected (`STALE_MANDATE` / `STALE_PORTFOLIO` /
`STALE_MEMBERSHIP`) rather than reconciled.

## 3. Invariants and where they are tested

| # | Invariant | Enforced by | Tests |
| --- | --- | --- | --- |
| 1 | A vault can only be created by the factory, for a supported pool carrying the factory hook, with its mandate registry configured | vault constructor, `createVault` | `test_CreateVaultRejectsUnsupportedPool`, `test_CreateVaultRequiresMandateRegistry`, `test_CreateVaultRejectsPoolWithoutRebalanceXHook` |
| 2 | A vault has exactly one immutable owner, coordinator, pool and mandate | immutables, constructor | `test_CreateVaultBindsOwnerPoolAndCoordinator`, `test_ExecuteRebalanceIsCoordinatorOnly` |
| 3 | Mandate ids are globally unique and cannot be claimed by another account | `_mandateVault`, `getVault` scoping | `test_GetVaultIsOwnerScopedAndCannotBeClaimed` |
| 4 | Only the LP can move funds in or out; no entrypoint accepts a recipient | `onlyOwner`, hard-coded `owner`, `CLOSE_CURRENCY` | `test_DepositRejectsNonOwner`, `test_WithdrawPaysOnlyTheOwner`, `test_ExitRejectsNonOwner` |
| 5 | The vault owns the one live NFT; the previous NFT is burned during migration | `_requireVaultOwns`, `BURN_POSITION` | `test_PositionNftIsHeldByVault`, `test_RebalanceMovesRangeThroughPoolManager`, `test_ExecuteIsAtomicMigrationThroughPositionManager` |
| 6 | Only the LP can create, update, pause, resume or close their mandate; only the LP's vault can be described | `createMandate` binding, `_requireOwner` | `test_CreateMandateRejectsNonOwner`, `test_UpdateMandateOnlyOwner`, `test_PauseAndResumeOnlyOwner` |
| 7 | A mandate update invalidates every proposal bound to the previous version | `version += 1`, `isVersionCurrent` | `test_UpdateMandateIncrementsVersion`, `test_ExecuteRejectsStaleMandateVersion`, `test_FinalizeRejectsProposalsAfterMandateUpdate` |
| 8 | Keepers must stake `minStake`, and locked stake still counts toward eligibility | `KeeperRegistry` | `test_RegisterStoresStakeAndEmitsEvents`, `test_EligibilityFollowsStakeAndStatus`, `test_LockedStakeCannotBeUnstaked` |
| 9 | Invalid proposals are recorded as `Rejected` with a reason code, never executed | `_submissionFault` | width / spacing / inversion / reward / drift / centre / containment tests |
| 10 | Scoring is deterministic and independent of caller and iteration order | `ScoringLib`, total-order tie-breakers | `test_ScoreIsDeterministicAcrossCallers`, `test_ScoreSnapshotIsImmutableAfterMandateUpdate`, tie-break tests |
| 11 | Only the lowest-score eligible proposal is selected, exactly once | `finalizeRound`, status guards | selection tests, `test_FinalizeIsPermissionlessAndOneShot` |
| 12 | Only the selected keeper can execute, and only once | `executeProposal` status + keeper check | `test_ExecuteOnlyBySelectedKeeper`, `test_RewardCannotBePaidTwice`, `test_DuplicateProposalCannotExecuteTwice` |
| 13 | Execution rechecks mandate status/version, deadline, live tick drift, containment, cooldown and trigger | `_recheckExecution` | `test_ExecuteRejectsTickDrift`, `test_ExecuteRejectsCooldownRecordedAfterRoundOpened`, `test_ExecuteRejectsTriggerNoLongerMet`, `test_ExecuteRejectsAfterProposalDeadline` |
| 14 | Tick alignment and pool bounds hold for the initial mint, rebalance and exit payloads | vault `_validateRange`, PositionManager | `test_InitializeRejectsMisalignedTicks`, `test_RebalanceRejectsMisalignedTicks` |
| 15 | Slippage caps are enforced in the PositionManager batch, and a breach reverts everything | PositionManager `validateMinOut` / `validateMaxIn`, vault calldata | `test_RebalanceRevertsWhenMinOutNotMet`, `test_RebalanceRevertsWhenMaxInExceeded`, `test_InitialMintRevertsWhenMaxInExceeded`, `test_ExecuteRecordsFailureWithoutMovingFunds` |
| 16 | The hook only accepts PoolManager calls from the PositionManager with 96-byte hookData | `RebalanceXHook` | `test_AddLiquidity_RevertsForNonPoolManager`, `test_RevertsForUnexpectedSender`, `test_RevertsForMalformedHookData` |
| 17 | A liquidity modification needs an exact match on vault, pool, action, execution id, ticks and delta | vault `isOperationAuthorized` | `test_AuthorizationIsBoundToRange`, `test_AuthorizationIsBoundToExecutionId`, `test_ForgedExecutionContextIsRejectedThroughPositionManager` |
| 18 | Migrations are a single `modifyLiquidities` batch: old removed, new minted, old burned, currency closed | vault `_rebalanceCalldata` | `test_ExecuteIsAtomicMigrationThroughPositionManager`, `test_RebalanceMovesRangeThroughPoolManager` |
| 19 | A failed migration leaves the old NFT, its liquidity and both balances unchanged | single-call atomicity + `try/catch` in the coordinator | `test_ExecuteRecordsFailureWithoutMovingFunds`, `test_RebalanceRevertsWhenMinOutNotMet` |
| 20 | The keeper is paid only after a successful vault call, at most once per round | coordinator ordering, `RewardEscrow.rewardPaid` | `test_ExecutePaysKeeperFromEscrow`, `test_ExecuteRecordsFailureWithoutMovingFunds`, `test_RewardCannotBePaidTwice` |
| 21 | The LP can exit and withdraw at any time, without the coordinator or a keeper | `exitPosition`, `withdrawAll` | `test_ExitIsAvailableWhilePausedWithoutCoordinator`, `test_PausedVaultFailsExecutionWithoutPayingKeeper`, `test_ExitCallsNoCoordinator` |
| 22 | Pausing stops coordinator-driven rebalances and never touches custody | `pauseManagement`, status guards | `test_RebalanceRevertsWhilePaused`, `test_CreationPauseBlocksNewVaultsOnly`, `test_PausedVaultFailsExecutionWithoutPayingKeeper` |

### 3.1 V2 portfolio, child vaults and coordinator

All V2 tests live in `PortfolioVault.t.sol`, `PortfolioMembership.t.sol`, `PortfolioFeasibility.t.sol`,
`PortfolioMandateRegistry.t.sol`, `PortfolioCoordinator.t.sol` and
`test/invariant/PortfolioInvariants.t.sol`. “Enforced by” names the contract that owns the check; the
target is always to reject rather than reconcile.

| # | Invariant | Enforced by | Exact test(s) |
| --- | --- | --- | --- |
| 23 | Portfolio ownership and membership are the LP's alone; membership changes are owner-only, idle-only and versioned | `PortfolioVault.onlyOwner`, `idle`, `addChildVault`/`removeChildVault` validation | `test_OnlyOwnerCanAddOrRemoveChildVaults`, `test_AddChildVaultBumpsMembership`, `test_RemoveChildVaultBumpsMembership`, `test_RoundLockFreezesConfiguration` |
| 24 | Only a registered, active, same-owner, pair-compatible vault can be a member; duplicates and non-members are rejected | `PortfolioVault._validateChildVault` through the child-vault factory lookup | `test_ChildOwnedByAnotherLpIsRejected`, `test_UnregisteredChildIsRejected`, `test_NonVaultAddressIsRejected`, `test_InactiveChildIsRejected`, `test_PairMismatchIsRejected`, `test_DuplicateMembershipIsRejected`, `test_RemovingNonMemberIsRejected` |
| 25 | No cross-portfolio asset movement: exiting or mutating one portfolio cannot move another's tokens, positions or version | per-vault custody + per-portfolio ids; coordinator `activeRoundOf` map | `test_NoCrossPortfolioAssetMovement`, `invariant_SecondPortfolioIsUntouched` |
| 26 | Token0/token1 conservation: a rebalance or exit moves only rounding dust, never value | single PositionManager `modifyLiquidities` batch; vault builds both legs | `test_RebalanceAcrossPoolsWithoutTokenTransfers` (asserts ≤2 wei), `test_ExitAllPositionsReturnsAssetsInOneCall`, `test_AllocationCannotDrainPosition`; V1 `test_InitializeRecordsTokenIdTicksAndReconcilesBalances`, `test_ExecuteIsAtomicMigrationThroughPositionManager` |
| 27 | Allocation never exceeds configured budgets: target vectors sum to 10,000 bps and plans are checked against per-position, per-pool and portfolio caps | `PortfolioVault.setAllocation`, `PortfolioMandateRegistry._validateLeg` / `_validate`, `PortfolioAllocationLib` | `test_AllocationRequiresMatchingPositionCount`, `test_AllocationRespectsPortfolioBudget`, `test_ValidatePlanRejectsPositionAboveCap`, `test_ValidatePlanRejectsPoolBudgetExceeded`, `test_ValidatePlanRejectsPortfolioBudgetExceeded`, `test_ValidatePlanRejectsWeightSum`, `test_ValidatePlanRejectsWeightOutOfBand`, `invariant_AllocationTargetsSumToBps`, `invariant_PositionCountWithinRiskBudget` |
| 28 | No duplicate or replayed portfolio execution: a round is executed at most once and each batch gets a fresh authorization context | `PortfolioCoordinator` terminal round/proposal statuses, `PortfolioVault.openExecution`/`closeExecution` | `test_ExecuteSucceedsAcrossTwoPools` (second `executeRound` reverts `RoundNotSelected`), `test_AllocationExecutionCannotBeReplayed`, `test_ExitIsNotReplayable`, `test_StaleExecutionContextCannotBeReplayed` |
| 29 | No keeper access to LP principal: keepers never pass an ownership check, plan execution is coordinator-only and pays no recipient | `PortfolioVault.onlyOwner`, `onlyCoordinator`, module delegatecall | `test_KeeperCannotMoveLpPrincipal`, `test_ModuleCannotBeCalledDirectlyForAnyEffect`, `test_ExecuteRequiresSelectedKeeper` |
| 30 | No unauthorized vault or pool membership: only the factory registers a portfolio; only supported pools and the LP's own pair can be used | `PortfolioAuthorizationRegistry.registerPortfolio`, `_validateRange`, `_validatePair` | `test_FactoryIsOnlyRegistrationSource`, `test_RegistrationRequiresConfiguredFactory`, `test_DeactivatedPoolBlocksNewPositions`, `test_MixedPairMintIsRejected`, `test_LaterMintCannotChangeTokenPair`, `test_UnorderedPoolKeyIsRejected` |
| 31 | No stale proposal execution after a mandate or portfolio/child-membership update | `_validateBindings` version/round/hash checks in `validatePlan` and `validateExecution`; vault round lock | `test_StaleProposalRejectedAfterMandateUpdate`, `test_ValidatePlanRejectsStaleMandateVersion`, `test_ValidatePlanRejectsStalePortfolioVersion`, `test_ValidatePlanRejectsStaleMembership`, `test_ValidatePlanRejectsStaleRound`, `test_ValidatePlanRejectsTamperedPlan`, `test_SubmitRejectsPlanFromAnotherRound` |
| 32 | No reward payment before complete portfolio execution | `PortfolioCoordinator.executeRound` pays only after `executePlan` returns; `PortfolioRewardEscrow.payKeeper` is coordinator-only and once per round | `test_RewardPaidOnlyAfterCompleteExecution`, `test_ExecuteFinalLegFailureRevertsWholeBatch`, `test_EscrowPaysOnlyTheCoordinatorOncePerRound`, `invariant_NoRoundPaysTwice` |
| 33 | No partial portfolio state after any child execution fails: a failing leg reverts the whole batch, the round becomes `Failed` and nothing is paid | PositionManager batch atomicity; vault `try/catch` boundary in the coordinator | `test_ExecuteFinalLegFailureRevertsWholeBatch`, `test_ExecuteRecordsFailureWithoutMovingFunds` |
| 34 | LP emergency exit remains available, including while paused or while a round lock is held | `PortfolioVault.exitAll` has no `idle` gate and does not consult the coordinator; status only needs `Active`/`Paused` | `test_EmergencyExitAvailableWhileRoundOpen`, `test_PausedPortfolioCannotMintOrConfigureButCanExit`, V1 `test_ExitIsAvailableWhilePausedWithoutCoordinator` |
| 35 | Round lock and coordinator state agree; status never leaves the declared lifecycle; a second portfolio is untouched | vault `openRound`/`closeRound`, coordinator `_activeRoundOfPortfolio` | `invariant_RoundLockAgreesAcrossContracts`, `invariant_StatusStaysInLifecycle` |

### 3.2 Stateful invariant campaign (V2)

`test/invariant/PortfolioInvariants.t.sol` runs a handler against the full local v4 fixture. Handler
actions are owner/coordinator-authorized so a failure is a property break, not a random revert: open a
round, cancel it, deposit, set a valid risk budget, set a 10,000-bps target vector, pause/resume, and
exit all. Configuration: **300 runs × 512 calls** (`[invariant]` in `foundry.toml`), above the Foundry
baseline. The five invariants are listed in rows 24–27, 31 and 34 above. The V1 campaigns
(`VaultPrincipalInvariants`, `PayoutInvariants`) run under the same configuration and remain green.

## 4. Adversarial cases

| Case | Behaviour | Test |
| --- | --- | --- |
| Reentrancy during a token transfer | `nonReentrant` rejects the nested owner call; the outer transfer still settles once, so no double deposit/withdrawal | `test_ReentrantTokenCannotReenterDeposit`, `test_ReentrantTokenCannotReenterWithdrawal` |
| Token returns `false` | Vault treats it as a hard failure (`PositionManagerCallFailed`), no state change | `test_DepositRevertsWhenTokenReturnsFalse` |
| Token reverts on transfer | Same hard failure, balances untouched | `test_DepositRevertsWhenTokenTransferReverts` |
| Repeated / replayed hook callback | The execution context is cleared in the same transaction, so the consumed id no longer authorizes anything; each execution gets a fresh id | `test_StaleExecutionContextCannotBeReplayed`, `test_ExecutionContextsAreUniqueAndCannotBeReplayed` |
| Tokens sent directly to the vault | Treated as LP property: never paid to a keeper, returned by `withdrawAll` after exit | `test_UnexpectedBalancesStayInVaultAndReachTheLp` |
| Incorrect PositionManager action encoding | The vault builds every payload itself; calldata supplied by a keeper cannot reach the PositionManager with the wrong action | `test_ForgedExecutionContextIsRejectedThroughPositionManager`, `test_RemoveLiquidityWithoutContextIsRejected` |
| Malformed or forged `hookData` | 96-byte exact-length check, known action enum, and registry lookup; no context means no authorization | `test_RevertsForMalformedHookData`, `test_RevertsForUnknownAction`, `test_MalformedHookDataIsRejectedThroughPositionManager` |
| Duplicate proposal submission | Stored twice, tie-broken deterministically, exactly one can be selected and executed, paid once | `test_DuplicateProposalCannotExecuteTwice` |
| Expired execution | `executeProposal` reverts after the deadline; `expireSelectedProposal` records the objective penalty; escrow is untouched | `test_ExecuteRejectsAfterProposalDeadline`, `test_ExpiredSelectionCannotExecuteOrPay`, `test_ExpireSelectedProposalPenalisesKeeper` |
| Unauthorized liquidity modification | Rejected unless the exact leg is live in an execution context of a registered vault | `test_AddLiquidity_RevertsWhenOperationNotAuthorized`, `test_AddLiquidity_RevertsForUnregisteredVault`, `test_AddLiquidity_RevertsForUnsupportedPool` |
| Keeper tries to name a recipient | No vault or hook entrypoint accepts a recipient; settlements always pay the vault | `test_WithdrawPaysOnlyTheOwner`, `test_ExecuteIsAtomicMigrationThroughPositionManager` (keeper token balance is zero) |

## 5. Known limitations and residual risk

1. **No fork test.** Everything runs against a freshly deployed local v4 stack. Deployment-specific
   risks (hook address mining with the CREATE2 deployer, pool allowlisting, Permit2 availability on the
   target chain) are operational, not covered by these tests.
2. **Hook unit and hook integration suites use a mocked authorization registry.** The real
   factory → vault authorization path is covered by the vault, mandate and coordinator suites and by
   `test_ForgedExecutionContextIsRejectedThroughPositionManager`; the hook's own logic is isolated on
   purpose so every rejection branch can be reached.
3. **Keepers are trusted for liveness, not correctness.** A selected keeper can let a round expire; the
   penalty is objective and bounded, but the LP's position stays stale until a later round. The LP's
   exit is always available.
4. **Drift budget is per proposal.** A keeper can propose a generous `maxTickDrift` up to the mandate's
   cap; execution then tolerates that drift. The mandate owner controls the cap.
5. **Fees are token amounts, not accounting entries.** Migration collects fees through the
   `DECREASE_LIQUIDITY` leg and leaves them in the vault; there is no fee ledger or performance-fee
   split, by design.
6. **Tokens are assumed to be standard ERC20s** without transfer hooks, rebasing or fee-on-transfer.
   A fee-on-transfer token would break the deposit reconciliation used in tests; the vault would still
   be safe, but balances would differ from the requested amounts.
7. **Permit2 allowance is unlimited but scoped**: the vault approves Permit2 for its two pool
   currencies and gives the PositionManager an unlimited Permit2 allowance. Only the PositionManager
   can pull, only for this vault's mints.
8. **No upgradeability or admin rescue.** There is no proxy and no admin path to move LP funds; a bug
   would require LP exit and redeployment.
9. **`RebalanceCoordinator` fits EIP-170.** Runtime size is 19,045 B with the build now using via-IR; `PortfolioVault` is 22,313 B and `PortfolioFactory` deploys it as an EIP-1167 clone (2,345 B runtime).
   Scoring and liquidity maths already live in linked libraries (`ScoringLib`, `LiquidityMathLib`).
   No further extraction is needed for the current feature set; if new coordinator logic is added,
   move `_submissionFault` + `_recheckExecution` into a linked proposal-validation library first —
   they are the largest self-contained blocks and only need the registry interfaces plus a small
   parameter struct. Re-check with `forge build --sizes` before and after.
10. **Gas is measured locally only.** A full migration costs roughly 410k gas median at the
    `executeRebalance` level in this EVM configuration; no mainnet gas assertions are made.
11. **No formal verification.** Four stateful invariant campaigns (`test/invariant/`) cover V1 LP
    principal and payout accounting plus V2 round-lock, allocation, budget, lifecycle and
    portfolio-isolation properties at 300 runs × 512 calls. They are property tests, not a proof. A
    longer soak is a config change (`[invariant] runs` / `depth`).
12. **`exitAll` keeps the historical slot array.** The burned token ids remain in
    `positions()`/`positionCount()` after the vault becomes `Closed` (the indexer reads them as
    history). `Closed` is terminal, so they can never be planned, executed, exited or withdrawn
    again; the invariant documents this instead of claiming the array is emptied.
13. **The mandate's active-position cap is enforced at plan validation, not at mint.** `addPositions`
    is bounded by the risk budget's `maxPositions`; an LP can mint up to that budget even when the
    mandate's `maxActivePositions` is lower, which then makes every plan fail `POSITION_COUNT` until
    the LP aligns them. This is a liveness footgun, not a custody path; no test asserts that the mint
    must be blocked by the mandate cap.
14. **The non-via-IR build exceeds EIP-170 for two contracts.** `FOUNDRY_PROFILE=noir forge build
    --sizes` reports `PortfolioVault` 31,628 B and `PortfolioCoordinator` 25,511 B; only the default
    via-IR profile is deployable (`PortfolioVault` 24,475 B, margin 101 B; `PortfolioCoordinator`
    20,583 B). The noir profile is used for behaviour comparison only.
15. **Frontend is tested at the logic/component level, not end to end.** `frontend/test/` covers the
    proposal comparison, rejection/staleness, execution verification and add-position scaling and
    rollback with fakes; no browser test drives a real wallet. The V2 write paths now have a live
    Base Sepolia deployment to point at, but the browser flow was still not exercised against it.
16. **The indexer has event-decode tests, but no reorg/live-chain test.** `backend/indexer/test/`
    encodes real logs and checks that they decode with the ABI the indexer selects and fold into the
    expected snapshot; reorg handling and a live RPC are still untested.

## 6. Reproducing the evidence

```bash
cd backend/contracts
forge fmt --check
forge test                       # default profile is via_ir = true
FOUNDRY_PROFILE=noir forge test  # legacy codegen profile (behaviour only; not deployable)
forge build --sizes
forge test --gas-report
cd ../.. && npm run typecheck && npm test --workspace frontend && npm run build:web
```

Current result (2026-11-29): **496 Foundry tests passing, 0 failing** in both the default via-IR
profile and `FOUNDRY_PROFILE=noir`; `forge fmt --check` clean; **13 frontend tests passing**;
workspace typecheck and `next build` pass. Four suites are stateful invariant campaigns (V1 principal,
V1 payouts, V2 portfolio properties). Gas and size highlights from the run are in section 8.

## 7. Release review (2026-11-21)

Checks performed against the integrated local deployment, in addition to the suites above:

| Area | Finding |
| --- | --- |
| Dev signer route | `/api/local-wallet` refuses to load unless `NODE_ENV=development`, `NEXT_PUBLIC_ENABLE_LOCAL_WALLET` is set, the request host is loopback and the RPC URL is loopback. The key never appears in the client bundle; the route is a POST-only same-origin handler. |
| Hook gating | All `LiquidityModificationAuthorized` events on the local chain at the time of the review (8) belong to vault-driven batches; a direct `PositionManager.modifyLiquidities` without a vault context reverts with `LiquidityModificationNotAuthorized` (covered by `test_ForgedExecutionContextIsRejectedThroughPositionManager`). |
| Hook address | Low 14 bits `0xa00` and `getHookPermissions()` agree with the mined salt; a wrong-flag deployment cannot pass the constructor's `Hooks.validateHookPermissions` check. |
| Keeper keys | Three dedicated anvil development keys, documented as public, never the deployer or LP key. No key is logged by the agents; the transcript records hashes and outcomes only. |
| Escrow | Round 17 payout moved 0.25 RX and `rewardPaid(17)` is true; `invariant_NoRoundPaysTwice` and `invariant_PayoutTotalsMatch` remain green. |
| Exit availability | The exit path does not consult the coordinator or the round state; `test_ExitIsAvailableWhilePausedWithoutCoordinator` proves it while paused. |
| Execution delegatecall | `PortfolioVault.executePlan` is the only delegatecall: it targets the immutable `executionModule` deployed in the vault constructor, keeps `onlyCoordinator` and `nonReentrant` on the vault side, and forwards the vault's own calldata. The module shares the vault's slot-0 layout (`PortfolioVaultStorage`) and cannot be called directly for effect (its own storage has no coordinator). No caller-supplied target, no arbitrary external call. |
| Scope | Local chain only. No audit, no bug bounty, no mainnet deployment. Treat the contracts as experimental. |

Operational note: the local `MockERC20` demo tokens are solmate-derived (AGPL-3.0); see
`code-provenance.md` §2 before reusing them outside the local demo.

## 8. V2 security and testing pass (2026-11-29)

### 8.1 Added coverage

| Area | Added by this pass |
| --- | --- |
| Portfolio isolation | `test_NoCrossPortfolioAssetMovement` and `invariant_SecondPortfolioIsUntouched` (two portfolios sharing tokens/coordinator) |
| Keeper vs LP principal | `test_KeeperCannotMoveLpPrincipal` exercises `withdraw`, `addPositions`, `setAllocation`, `setRiskBudget`, `pauseManagement` and `exitAll` as a keeper |
| Reward timing | `test_RewardPaidOnlyAfterCompleteExecution` proves the escrow is unchanged after submit/finalize and moves only in the executing transaction |
| Stale plans | `test_StaleProposalRejectedAfterMandateUpdate` cancels a round, updates the mandate, then shows `STALE_MANDATE` from both `validatePlan` and `validateExecution`, and that the old round cannot execute |
| Emergency exit | `test_EmergencyExitAvailableWhileRoundOpen` exits while the vault round lock is held |
| V2 invariants | `test/invariant/PortfolioInvariants.t.sol`: `invariant_RoundLockAgreesAcrossContracts`, `invariant_AllocationTargetsSumToBps`, `invariant_PositionCountWithinRiskBudget`, `invariant_StatusStaysInLifecycle`, `invariant_SecondPortfolioIsUntouched` |
| Fuzz / invariant budget | `[fuzz] runs = 1024`; `[invariant] runs = 300, depth = 512` (was Foundry default 256 × 500) |
| Flaky test fixed | `PortfolioMembershipTest.test_AddChildVaultBumpsMembership` asserted unsorted token order; now compares canonical v4 ordering, so suite order no longer changes the result |

### 8.2 Frontend verification

The keeper plan builder now mirrors the mandate's real checks before hashing, instead of only filling
fields:

| Mandate rule (`PortfolioMandateRegistry`) | Frontend mirror |
| --- | --- |
| leg `vault` must equal the slot's custody contract (`POSITION_NOT_MEMBER`) | leg is built from `position.vault`, so child-vault slots name the child |
| `referenceTick` inside `[tickLower, tickUpper]`, `maxTickDrift ≤ width` | centre reference, drift clamped to the width |
| declared amounts ≥ worst case of `max(current, target)` liquidity over the planned range (`UNDER_DECLARED_AMOUNT`) | `planLegAmountBounds` with a 1 % + 1 wei pad; `planLegIssues` blocks an under-declared leg |
| per-position cap (`POSITION_ABOVE_CAP`) and weight band (`WEIGHT_OUT_OF_BOUNDS`) | `planLegIssues` checks both |
| weight sum exactly 10,000 and one leg per live slot | builder check + weight-sum check |
| deadlines inside the proposal/execution windows | `proposalDeadline = round.proposalDeadline`, `executionDeadline = round.openedAt + executionWindowSeconds` |
| plan hash integrity | hash read from `PortfolioMandateRegistry.planHash`, then `validatePlan` is called before the wallet opens |

Execution verification now reads back the **pool, range and liquidity** for every slot and requires the
round to be `Executed`; a slot in a different pool, at a different range, with zero liquidity or a
liquidity different from the plan's target stays `unverified` (`frontend/lib/portfolioProposals.ts`).

Frontend tests (`frontend/test/`):

- `the plan builder declares the worst-case bound the mandate demands` — accepts a feasible leg and
  rejects wrong reference tick, under-declared amounts, weight-band drift and drift wider than range.
- `new-slot targets preserve existing proportions and always sum to 10,000` — proportional scaling,
  zero/first-slot cases, rounding drift.
- `a failed simulation restores the budget and never raises the mandate`,
  `a failed mint restores both the mandate and the budget`,
  `a failed restore is reported instead of claiming the limits were reset`,
  `a retarget failure after a confirmed mint does not roll the limits back` — rollback ordering.
- `an execution is shown only after the round and every slot verify on chain` — success, range
  mismatch, pool move, zero liquidity; `a failed execution shows per-slot failure and never claims
  execution`.

### 8.3 Results

| Check | Result |
| --- | --- |
| `forge test` (default via-IR) | 496 passed, 0 failed (21 suites) |
| `FOUNDRY_PROFILE=noir forge test` | 496 passed, 0 failed |
| `forge fmt --check` | clean |
| `npm run typecheck` (all workspaces) | exit 0 |
| `npm test --workspace frontend` | 13 passed |
| `npm run build:web` | success (all routes) |

Contract sizes (runtime bytes, 24,576 limit; default via-IR):

| Contract | Runtime | Margin |
| --- | --- | --- |
| `PortfolioVault` | 24,475 | **101** |
| `PortfolioCoordinator` | 20,583 | 3,993 |
| `PortfolioMandateRegistry` | 17,781 | 6,795 |
| `PortfolioExecutionModule` | 8,595 | 15,981 |
| `PortfolioRewardEscrow` | 4,791 | 19,785 |
| `KeeperRegistry` | 6,956 | 17,620 |

Non-via-IR (`FOUNDRY_PROFILE=noir forge build --sizes`): `PortfolioVault` 31,628 B and
`PortfolioCoordinator` 25,511 B — both over EIP-170, so that profile must not be deployed.

Gas highlights from `forge test --gas-report` (local v4 stack, includes invariant-driven calls):
`PortfolioCoordinator.executeRound` avg 438,626 / max 1,565,321; `PortfolioVault.executePlan` avg
648,135; `PortfolioVault.addPositions` avg 1,317,178; `submitProposal` avg 710,468; `finalizeRound`
avg 82,912; `PortfolioRewardEscrow.payKeeper` avg 90,922.

### 8.4 Explicitly not done

No external audit and no formal verification has been performed. The V2 contracts are now deployed
to Base Sepolia and a full LP/keeper E2E run executed there (`docs/deployment.md` §12); there is
still no fork test, child-vault execution is tested with `MockChildVault`s rather than deployed
children, the indexer has no reorg/live-chain test, and the frontend writes (submit/execute) were
not exercised against the live coordinator. Treat the system as experimental.

### 8.5 Fresh-eyes review of this pass

The review kept the changes that carry security or behavioural evidence and removed the scaffolding
that only existed to drive the one-off run:

- Kept: the indexer event tests (they are the only executable evidence for the V2 decode/fold path),
  the invariant suite, the coordinator/feasibility/membership test additions, the frontend logic
  tests, and the two deployment/E2E scripts (they are the reproducible record behind §12).
- Cut: two trailing filler assertions in the indexer test (`PORTFOLIO_ROUND_STATUS.Open == 1` and an
  unused `ZERO_HASH` length check) that asserted constants rather than indexer behaviour, and the
  temporary `backend/contracts/e2e_finish.sh` driver, which only sequenced forge phases with sleeps
  and added no reproducibility the documented per-phase commands do not already provide.
- Left alone: the V1 scripts' edits and the frontend page changes from the security pass, which the
  earlier sections justify.

### 8.6 Release re-verification (2026-11-30)

A clean-build run of the documented checks, after deleting `backend/contracts/out`, `cache` and
`frontend/.next`. No source was changed for this pass; the point was to confirm the tree, not to add
tests.

| Check | Command | Result |
| --- | --- | --- |
| dependencies present | `npm run contracts:setup` | exit 0, pinned trees already installed |
| all Foundry tests | `npm run contracts:test` | **496 passed, 0 failed, 0 skipped across 21 suites** (V1, V2, security, three invariant campaigns) |
| typecheck | `npm run typecheck` | exit 0, all workspaces |
| ABI drift | `npm run contracts:build && npm run verify:abis` | exit 0; 102 signatures used, 0 missing |
| backend tests | `npm run test:backend` | exit 0 |
| indexer V2 event tests | `cd backend/indexer && npm test` | 3 passed |
| keeper self-tests | `npm run self-test --workspace backend/keepers` | exit 0 |
| keeper ABI/calldata/hash | `npm run sdk-check --workspace backend/keepers` | exit 0 |
| frontend tests | `npm run test:web` | 13 passed |
| frontend build | `npm run build:web` | exit 0 |

One ordering trap: `verify:abis` reads `backend/contracts/out`, and `forge test` does not compile the
deploy-script-only imports (for example v4 `StateView`). Run `npm run contracts:build` first, as the
script's own header says; otherwise two `StateView` getters appear "missing".

The independent Base Sepolia re-run of the V2 demo, with fresh keeper wallets (§12.7 records the phase
by phase result), and the Blockscout verification status of the four contracts whose source Blockscout
rejected are recorded in [deployment.md](deployment.md) §12.3, §12.7 and §13.5 rather than here, so
there is one authoritative copy.
