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
11. **No formal verification.** Two stateful invariant campaigns (`test/invariant/`) cover LP
    principal and payout accounting at 64 runs × 40 calls, with a documented rounding allowance for
    the token-unit valuation; they are property tests, not a proof. Deeper soak runs are a config
    change (`default.invariant.runs` / `depth`).

## 6. Reproducing the evidence

```bash
cd backend/contracts
forge build
forge test
forge test --via-ir
forge fmt --check
forge build --sizes
forge test --gas-report
```

Current result: **446 tests passing** (221 V1 + 6 V2 feasibility + 166 V2 Phase 1 registry/factory/membership/custody/supported-pools/capital-allocation/portfolio-mandate/allocation-library + 18 portfolio-scoring + 35 portfolio-coordinator) in both profiles, `forge fmt --check` clean. Two of the suites
are stateful invariant campaigns: LP cash + position value never falls below net deposits (beyond a
documented wei-scale rounding allowance), and no round pays out twice.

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
