# V2 acceptance checklist (PRD §31)

PRD §31 lists the **V2 — Portfolio-level management** roadmap items that this release claims to
deliver. This document maps each of them to the code, the tests and the onchain run that support the
claim, and states what is *not* claimed. It is a checklist against the PRD, not an audit.

PRD source: `docs/PRD v1.txt` §31 ("Future Roadmap", V2 block). The roadmap's closing constraint —
"Cross-chain management and portfolio reallocation should only be introduced after the single-position
lifecycle and execution safety are proven" — is handled in §5 below.

## 1. Checklist

| # | PRD §31 item | Delivered | Evidence | Verdict |
| --- | --- | --- | --- | --- |
| 1 | Multiple positions managed under one LP mandate | `PortfolioVault` holds up to `maxPositions` (4) child-vault positions across pools; one `PortfolioMandateRegistry` mandate covers all slots; a plan must name every slot exactly once | `test/PortfolioVault.t.sol`, `PortfolioMembership.t.sol`, `PortfolioFeasibility.t.sol`; Base Sepolia round 4 executed a 2-position plan; invariant `PortfolioInvariants.t.sol` | met on testnet |
| 2 | Cross-pool capital allocation | `PortfolioAllocationLib` (price-free capital bounds, weights, per-pool and portfolio budgets) + `PortfolioVault.allocate` decrease/increase batch between positions of the same portfolio; plan legs carry target liquidity per slot | `test/PortfolioAllocationLib.t.sol` (32 tests), `PortfolioVault.t.sol` allocation cases; invariant for conservation and budget | met for the same token pair; no cross-token-pair swap (see §4) |
| 3 | Strategy risk budgeting across pools | `PortfolioMandateRegistry` risk budget in token units (per position, per pool, portfolio) snapshotted per round; `validatePlan`/`validateExecution` reject over-budget plans; worst-case range split, no price oracle | `PortfolioMandateRegistry.t.sol`, `PortfolioFeasibility.t.sol`, `PortfolioScoringLib.t.sol`; API `/api/portfolios/:id/risk`; keeper SDK `positionAmountBounds` | met |
| 4 | Portfolio-level keeper competition | `PortfolioCoordinator` rounds over a whole portfolio: open → submit plans → deterministic score → select → atomic execution; per-portfolio escrow pays the selected keeper only after success; keeper counters update after execution | `PortfolioCoordinator.t.sol` (35 tests), `PortfolioScoringLib.t.sol` (18); Base Sepolia round 4: 2 keepers, 1 rejected plan, 1 winner, 1 payout | met on testnet |

## 2. Detailed acceptance evidence

### 2.1 One mandate, several positions

- Creation: `PortfolioFactory.createPortfolio` → `PortfolioVault` clone + `PortfolioAuthorizationRegistry`
  registration; the LP funds the vault, adds positions with `addPositions`, then creates the mandate.
- Membership: each slot is a registered child vault; `positions()` returns slot, pool, ticks,
  liquidity, token id and epoch. The plan tuple must cover every slot exactly once
  (`POSITION_COUNT`, `DUPLICATE_SLOT`, `SLOT_OUT_OF_RANGE`).
- Configuration is frozen while a round is open (`MembershipLocked`), so a plan cannot be invalidated
  by a same-block edit.
- Testnet evidence: vault `0xdC4faDDfE8d14a0b9B1Cd9deF1Cad59373d965DC`, two positions on pool
  `0x838a2568…a0b4` (500/10) and `0xb0af7d10…7581` (3000/60), both rebalanced to ticks
  `[-600, 600]` in execute tx `0xc67be30909e74b4487dcc1e8c583062524a05edc23db7be55ae68faebb9fba55`.
  Repeated on 2026-12-01 on a second portfolio with different keepers (round 12, execute tx
  `0x29aa9976…f25a`; `docs/deployment.md` §12.7), including the pause and exit path.

### 2.2 Cross-pool allocation

- The plan declares, per leg, the target tick range, effective liquidity and the two token amounts.
  Liquidity is the allocation unit; weights are liquidity shares, not USD values.
- `PortfolioAllocationLib` computes current/proposed shares, enforces the weight band and sum
  (10,000 bps), per-pool and portfolio token budgets, and token conservation with a documented
  rounding tolerance.
- `PortfolioVault.allocate` moves capital atomically between two existing positions of the same
  portfolio (decrease + increase in one `modifyLiquidities` batch). It has no recipient, no arbitrary
  target and no ERC20 transfer.
- Limitation: both positions must share the portfolio's single token pair. Cross-pair reallocation
  would need a swap, which is explicitly out of scope (§4).

### 2.3 Risk budgeting

- Budget fields live on the mandate: `maxPositions`, `maxPerPosition`, `maxPerPool`,
  `maxPortfolio`, `permittedPools`, weight band, `maxWidthForPenalty`, `maxCenterDeviationTicks`,
  reward cap and windows.
- Usage is the worst-case token amount over each position's range at the target range, computed from
  `sqrtPrice` bounds (`SqrtPriceMath.getAmount0/1Delta`, rounded up). There is no oracle and no price
  assumption; the same bound is used by `validatePlan`, the keeper SDK and the API risk route, so all
  three agree by construction.
- Over-budget plans fail with `POSITION_ABOVE_CAP`, `POOL_BUDGET_EXCEEDED` or
  `PORTFOLIO_BUDGET_EXCEEDED` and are stored as `Rejected`, never scored.

### 2.4 Keeper competition over a portfolio

- `openRound` is permissionless and portfolio-triggered (any slot out of range) with a cooldown.
- Every eligible staked keeper submits one plan commitment; `finalizeRound` scores surviving plans
  with `PortfolioScoringLib` (width, centre, reward penalties; lower is better; published
  tie-breakers) and selects exactly one.
- `executeRound` is callable only by the selected keeper. It re-reads every pool, the trigger, drift,
  versions, membership hash and the risk budget, then delegatecalls `PortfolioExecutionModule`, which
  opens one authorization context and submits one `PositionManager.modifyLiquidities` batch.
- The hook validates every liquidity leg (`beforeAddLiquidity` / `beforeRemoveLiquidity`) against the
  open context, so a keeper cannot move liquidity outside the selected plan.
- Reward and reputation move only after the full batch succeeds; a vault revert records `Failed` and
  pays nothing.
- Testnet evidence: keeper Alpha proposal 12 (1e17 reward) beat keeper Beta proposal 11 (2e17); one
  invalid plan was rejected with `PORTFOLIO_ID_MISMATCH`; Alpha's `successfulExecutions` went to 1 and
  escrow paid `0.1e18` exactly once; Beta stayed at 0.

## 3. Non-functional acceptance

| Item | Result |
| --- | --- |
| Deterministic scoring | Integer-only; the frontend and SDK recompute the same penalties and flag divergence |
| Atomic execution | One `modifyLiquidities` batch; any leg revert fails the whole round |
| Contract size | All deployed contracts under EIP-170 with via-IR; `PortfolioVault` has 101 B headroom (documented) |
| Access control | Vault owner, coordinator-only execution, keeper-only own proposal, admin limited to `setAdmin`/pause |
| State rebuild | Indexer replays V2 logs idempotently; snapshot can be deleted and rebuilt |
| Public-network evidence | Base Sepolia deployment (§12 of `deployment.md`) with explorer links and tx hashes |

## 4. Deliberately not delivered

- **Cross-chain management.** No bridge, no remote vault, no cross-chain message.
- **Cross-token-pair reallocation.** Allocation stays inside the portfolio's single token pair; a
  swap-based rebalance would need a new authorization and oracle-free pricing decision (ADR-0002).
- **Arbitrary pools or token pairs.** The authorization registry enables specific pool keys whose hook
  is the RebalanceX V2 hook; unsupported fees, tick spacings, hooks, PoolManager or PositionManager
  are rejected at registration. This is not a general-purpose manager.
- **Price/yield optimisation.** Scores are rule-based penalties; there is no forecasting, APY claim or
  backtest.
- **Audited or production-safe status.** No audit, no formal verification, testnet evidence only.
- **Fee accounting beyond "fees stay in the vault".** No performance fee, no fee ledger.
- **Externally held PositionManager NFTs / delegation.** Every position is custodied by the vault.

## 5. Roadmap constraint

PRD §31 requires the single-position lifecycle to be proven before portfolio reallocation. The V1
lifecycle was implemented, tested and run end to end first (`docs/testing.md` §14); V2 adds a separate
coordinator, vault, registry and escrow rather than modifying V1, and the V1 contracts are unchanged
and still tested. That sequencing is the project's argument for meeting the constraint; it is not an
independent safety proof.

## 6. Reproducing the checklist

```bash
npm run contracts:test                      # includes every suite cited above
npm run verify:abis                         # frontend/SDK ABI drift
npm run self-test --workspace backend/keepers
npm run sdk-check --workspace backend/keepers
```

The public-network evidence is in [deployment.md](deployment.md) §12 (addresses, transactions,
onchain assertions) and can be re-read from the manifest
`backend/contracts/deployments/base-sepolia-v2.json`.
