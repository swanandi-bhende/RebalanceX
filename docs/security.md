# Security

What RebalanceX protects, who may do what, which tests prove it, and what remains risky. It is not
an audit: the code is unaudited and runs on a testnet only.

## 1. What is at stake

| Asset | Custody |
| --- | --- |
| LP principal (both pool currencies) | The vault balance and the vault-owned PositionManager NFT |
| Position NFT | The vault (`ownerOf(tokenId) == vault`) |
| Reward budget | The reward escrow, refundable only to the LP |
| Keeper stake | The keeper registry, with an available/locked split |
| Mandate rules | The mandate registry, owned by the LP |

Trusted: the Uniswap v4 PoolManager and PositionManager, and Permit2. The hook is trusted to reject
liquidity changes only; it holds no funds. Untrusted: keepers, third parties, arbitrary tokens, and
any caller of a permissionless function.

## 2. Authority

| Action | Authorized caller |
| --- | --- |
| Deposit, initial mint, pause or resume, exit, withdraw | Vault owner |
| Rebalance the position | The vault's coordinator |
| Execute a portfolio plan | The vault's coordinator, through the delegatecall module |
| Create a vault or portfolio | Anyone, with an id derived from caller and nonce |
| Create, update, pause, resume, close a mandate | Mandate owner |
| Record execution, lock or release a bond, record expiry | Keeper registry operator |
| Pay a keeper | Coordinator, once per round, capped by the mandate |
| Refund escrow | The LP, after the mandate is closed |
| Configure pools, hook, creation pause, admin | Admin only |
| Modify liquidity in a managed pool | Only an active vault execution context, via the hook |

The vault has no owner-upgrade or arbitrary-call entry point. None of its functions takes a
recipient: settlements pay the vault, and withdrawals pay only the owner. Keepers hold no vault role.

## 3. Invariants and tests

| Property | Enforced by | Where tested |
| --- | --- | --- |
| A vault is created only by the factory, for a supported pool, with the hook and a mandate registry | Factory constructor, `createVault` | `PositionVault.t.sol` factory cases |
| Owner, coordinator, pool and mandate are immutable | Vault immutables | `test_CreateVaultBindsOwnerPoolAndCoordinator` |
| Mandate ids are consumed and cannot be claimed | Factory registry | `test_GetVaultIsOwnerScopedAndCannotBeClaimed` |
| Only the LP can move funds in or out | `onlyOwner`, fixed owner | deposit/withdraw/exit tests |
| The vault owns one live NFT; the old one is burned during migration | `_requireVaultOwns`, `BURN_POSITION` | `test_PositionNftIsHeldByVault`, migration tests |
| A mandate update invalidates old proposals | Version bump, `isVersionCurrent` | stale-version tests |
| Keepers must stake `minStake`; locked stake still counts | Keeper registry | registration, eligibility, lock tests |
| Invalid proposals are stored as rejected, never executed | Submission filter | reason-code tests |
| Scoring is deterministic and caller-independent | `ScoringLib`, total order | determinism tests |
| Only the lowest valid score is selected, once | `finalizeRound` | selection and replay tests |
| Only the selected keeper can execute, once | Execution guards | `test_ExecuteOnlyBySelectedKeeper` |
| Execution rechecks mandate, deadline, drift, containment, cooldown and trigger | `_recheckExecution` | drift/cooldown/trigger tests |
| Slippage is enforced in the batch; a breach reverts everything | PositionManager min/max | `test_RebalanceRevertsWhenMinOutNotMet` |
| The hook accepts only PoolManager calls from the PositionManager with 96-byte data | Hook checks | hook unit and integration tests |
| A liquidity leg needs an exact vault, pool, action, execution id, ticks and delta | Vault authorization | authorization-binding tests |
| A migration is one atomic batch | Vault calldata | `test_ExecuteIsAtomicMigrationThroughPositionManager` |
| A failed batch leaves positions, liquidity and balances unchanged | Atomic batch and `try/catch` | `test_ExecuteRecordsFailureWithoutMovingFunds` |
| A keeper is paid only after success, at most once per round | Coordinator ordering, escrow | payout and replay tests |
| The LP can exit while paused or during a round, without a keeper | `exitPosition`/`exitAll` | exit tests |
| Pausing stops rebalances, never custody | Status guards | pause and fail tests |
| A portfolio can change only its own positions and tokens | Per-portfolio custody and ids | portfolio isolation tests |
| Portfolio membership changes only while idle, and bump a version | Vault membership guards | membership tests |
| A portfolio plan can never move value except rounding dust | One batch; conservation bound | `test_RebalanceAcrossPoolsWithoutTokenTransfers` |
| Allocation cannot exceed per-position, per-pool or portfolio caps | Allocation library | budget tests |
| A portfolio execution cannot be replayed or half-applied | Module context, terminal round states | module and final-leg tests |
| Keepers never reach LP principal | Owner-only custody, coordinator-only execution | `test_KeeperCannotMoveLpPrincipal` |

The suite also has runnable property checks: `test/invariant/` includes LP principal, payout and
portfolio campaigns, with V2 portfolio properties at 300 runs × 512 calls.

## 4. Adversarial cases

| Case | Result |
| --- | --- |
| Reentrant token during deposit or withdrawal | `nonReentrant` rejects the nested call; the outer transfer settles once |
| Token returns `false` or reverts | Hard failure; balances do not change |
| Replayed hook approval | The execution context is cleared in the same transaction; a consumed id authorizes nothing |
| Tokens sent straight to the vault | Treated as LP property; returned only to the owner on withdrawal |
| Forged or malformed hook data | Length, action and registry checks reject it through the real PositionManager |
| Remove liquidity without a context | Rejected |
| Duplicate proposal | Earlier id wins the tie; one payout |
| Expired selection | Cannot execute; no reward; objective penalty recorded |
| Keeper names a recipient | No entry point accepts one; the vault is always the payer or payee |
| Disabled pool | Blocks new positions; existing positions can still exit |
| Mixed pair in one portfolio | Rejected at registration |
| Raw add-liquidity call to a managed pool | Rejected by the hook |

## 5. Residual risk

1. **No audit and no formal verification.** The code is experimental. Treat losses as possible.
2. **No fork test.** Tests run against a fresh local v4 stack; deployment-specific behavior (hook
   address mining, pool creation, Permit2) is covered by the recorded testnet run, not by a fork suite.
3. **Keepers are trusted for liveness.** A selected keeper can let a round expire; the penalty is
   bounded, but the position stays stale until a later round. The LP can always exit.
4. **The drift budget is per proposal, chosen by the keeper.** The LP caps it in the mandate.
5. **Fees stay in the vault.** There is no fee ledger or performance fee.
6. **Standard ERC20 tokens only.** Fee-on-transfer, rebasing and hook tokens can break the deposit
   reconciliation.
7. **Permit2 allowance is unlimited but scoped** to the vault's two currencies and the PositionManager.
8. **No upgrade or admin rescue.** A bug requires the LP to exit and a redeployment.
9. **A portfolio is limited to four positions in one token pair.** There is no cross-pair or
   cross-chain path.
10. **Wallet write paths were not exercised end to end against the live deployment.** Frontend tests
    cover the logic; a real wallet flow is manual.
11. **The indexer has no live reorg test.** Event decode and fold tests run on encoded fixtures;
    reconciliation and rebuild are the safety net.
12. **The hook unit tests use a mocked authorization registry.** The real vault-to-hook path is
    covered by the vault, mandate and coordinator suites.

## 6. Verifying

```bash
npm run contracts:test       # includes the security and invariant suites
npm run contracts:test:ir
npm run test:web
npm run typecheck
```

The recorded results are in [tests](tests.md). Addresses and explorer status are in
[deployment](deployment.md).
