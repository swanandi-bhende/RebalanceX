# Architecture

How RebalanceX works today: the contracts on Base Sepolia, the rules they enforce, the keeper
market, and the read services around them. There are two deployments on the same network: the
single-position contracts and the portfolio contracts. They run side by side; the portfolio contracts
do not modify the single-position contracts.

## 1. Components

| Component | Path | Responsibility |
| --- | --- | --- |
| `RebalanceXHook` | `backend/contracts/src/RebalanceXHook.sol` | Guardrail at the PoolManager boundary. It allows a liquidity change only for the exact legs the vault is submitting. |
| `PositionVaultFactory` | `backend/contracts/src/PositionVaultFactory.sol` | Creates one vault per mandate, keeps the pool allowlist, and answers the hook's authorization questions. |
| `PositionVault` | `backend/contracts/src/PositionVault.sol` | Holds the LP's tokens and one PositionManager NFT. Deposits, mints, rebalances, pauses and exits. |
| `MandateRegistry` | `backend/contracts/src/MandateRegistry.sol` | Stores the LP's rules, version and lifecycle, and answers range and cooldown checks. |
| `KeeperRegistry` | `backend/contracts/src/KeeperRegistry.sol` | Stake with an available/locked split, unstake cooldown, operator-written reputation, jailing. |
| `RebalanceCoordinator` | `backend/contracts/src/RebalanceCoordinator.sol` | Runs one round per mandate: open, accept proposals, filter, score, select, execute, expire or cancel. |
| `RewardEscrow` | `backend/contracts/src/RewardEscrow.sol` | Holds one reward budget per mandate; pays the selected keeper once per round, after success. |
| `PortfolioVault` | `backend/contracts/src/PortfolioVault.sol` | Custody for up to four positions, each a PositionManager NFT in its own pool, sharing one token pair. |
| `PortfolioFactory` | `backend/contracts/src/PortfolioFactory.sol` | Creates portfolios as small clones and registers them. |
| `PortfolioMandateRegistry` | `backend/contracts/src/PortfolioMandateRegistry.sol` | The portfolio rulebook: budgets, pools, weights, windows, plan validation and plan hash. |
| `PortfolioCoordinator` | `backend/contracts/src/PortfolioCoordinator.sol` | Runs portfolio rounds: plan submission, scoring, selection, rechecks, expiry. |
| `PortfolioAuthorizationRegistry` | `backend/contracts/src/PortfolioAuthorizationRegistry.sol` | Per-pool execution contexts and the supported-pool list the hook consults. |
| `PortfolioRewardEscrow` | `backend/contracts/src/PortfolioRewardEscrow.sol` | One reward budget per portfolio and one payout per round. |
| `PortfolioExecutionModule` | `backend/contracts/src/PortfolioExecutionModule.sol` | The vault's delegatecall target that builds the multi-pool batch. |
| Libraries | `backend/contracts/src/libraries/*.sol`, `src/portfolio/*Lib.sol` | Scoring, liquidity math, plan hashing and execution calldata. |
| Indexer | `backend/indexer/src/index.ts` | Follows events, writes a rebuildable JSON snapshot, and publishes the discovery file below. |
| Read API | `backend/api/src/index.ts` | Read-only HTTP views over chain state with the indexer as fallback. |
| Keeper agents | `backend/keepers/src/index.ts`, `src/portfolio/` | Three competing agents, plus the external keeper SDK. |
| Frontend | `frontend/app/`, `frontend/lib/` | Next.js pages, wallet connection and transaction building. |

## 2. Execution flow

A single-position round:

1. The LP deposits both pool currencies and mints the first range. The vault checks the range
   against the mandate, opens an `InitialMint` context, and calls
   `PositionManager.modifyLiquidities` with `MINT_POSITION` and `CLOSE_CURRENCY`.
2. The position NFT belongs to the vault. Unused deposit stays in the vault.
3. When the tick leaves the range, a keeper opens a round, proposes a new range and a reward, and
   submits it. The coordinator stores and scores it.
4. The coordinator selects one proposal, then the selected keeper calls `executeProposal`.
5. The coordinator rechecks the mandate, cooldown, drift, reward funding and trigger in the same
   transaction, then calls the vault.
6. The vault opens a `Rebalance` context with two legs (remove the old range, add the new one) and
   sends one batch: `DECREASE_LIQUIDITY`, `MINT_POSITION`, `BURN_POSITION`, `CLOSE_CURRENCY` twice.
7. The hook checks the PoolManager caller, the PositionManager sender, the pool, the vault and the
   exact leg. Any failure reverts the whole batch.
8. On success the escrow pays the keeper once, the keeper counters move, and the cooldown starts.

The portfolio flow is the same shape over several positions: one plan names every slot, one
execution module builds one batch for every pool, and every position moves or none does.

## 3. The hook

`RebalanceXHook` is stateless and answers one question for each liquidity change: is this exact leg
authorized right now? It stores no mandates, prices or keeper data.

| Item | Value |
| --- | --- |
| Callbacks | `beforeAddLiquidity` and `beforeRemoveLiquidity` only |
| Permission bits | `0xA00` (bit 11 plus bit 9), fixed by the deployed address |
| Hook data | 96 bytes: `vault`, `executionId`, `action` |
| Actions | `0 = InitialMint`, `1 = Rebalance`, `2 = Exit` |

The callback requires the PoolManager as caller and the PositionManager as liquidity sender. It then
asks the authorization registry whether this exact `(vault, pool, action, executionId, ticks, delta)`
is open. The vault writes that context immediately before the batch and clears it in the same
transaction, so an approval cannot be replayed or forged. Mint actions cannot be used to remove
liquidity, and an exit approval cannot mint.

Consequences:

- Liquidity can only enter a managed pool through a vault. A plain add-liquidity call is rejected.
- Every managed action must carry the 96-byte hook data.
- Permissions are fixed when the pool is created; a later callback would need a new hook and pool.

## 4. Custody and authority

| Action | Authorized caller |
| --- | --- |
| Deposit, initial mint, pause or resume, exit, withdraw | Vault owner (the LP) |
| Single-position rebalance | The vault's coordinator |
| Portfolio plan execution | The vault's coordinator, through the execution module |
| Create vault or portfolio | Anyone; ids are derived from the caller and a nonce |
| Create, update, pause, resume or close a mandate | The mandate owner |
| Record an execution, lock or release a bond, record an expiry | The registry operator |
| Pay a keeper | The coordinator, once per round, capped by the mandate |
| Refund escrow | The LP, after the mandate is closed |
| Configure pools, hooks, creation pause, admin | Admin only; no fund custody |

The vault owns the position NFT. No keeper receives LP principal, and no function takes a recipient
address: settlements pay the vault, and withdrawals pay only the owner. There is no upgrade path,
no admin rescue and no arbitrary external call.

## 5. Mandates and rounds

A mandate stores the rules: target, minimum and maximum width, maximum centre deviation, trigger
buffer, maximum tick drift, slippage, token caps, maximum keeper reward, cooldown, proposal window
and scoring weights. A material update bumps `version`, and a plan bound to an older version is
rejected. A round opens only when the mandate is active, the vault is idle, the cooldown has passed,
the escrow is funded to the reward cap, and the trigger is met (the live tick is outside the range or
near an edge).

Proposals are filtered before scoring. Rejections are stored with a reason code, not reverted, and
count toward the 16-proposal cap. Rejected plans are never scored. Scoring is integer only:

```text
widthPenalty  = |width - targetWidth| * 1e18 / maxWidth
centrePenalty = |centre - referenceTick| * 1e18 / maxCentreDeviation
rewardPenalty = requestedReward * 1e18 / maxKeeperReward
score = (widthPenalty*widthWeight + centrePenalty*centreWeight + rewardPenalty*rewardWeight) / 1e6
```

The weights are parts per million that sum to 1,000,000, with a maximum of 800,000 each. Lower is
better. Ties break on lower reward, then earlier submission, then keeper address, then proposal id.
A portfolio plan is scored with five components — allocation deviation, width, centre, reward and
risk-budget use — using the same `1e18` scale and a 50 % cap per weight:

```text
score = (A*allocWeight + W*widthWeight + C*centreWeight + R*rewardWeight + B*budgetWeight) / 1e6
```

`A` is the total-variation distance between the plan's weights and the target weights. `W` and `C`
are equal-weight averages over the plan's legs. `B` is the larger token-cap utilisation of the two
currencies. Scores are snapshotted at submission, so a later mandate update cannot change them.

## 6. Portfolios

A portfolio is one LP-owned vault with up to four positions. Every position uses the same token pair,
each in its own pool with its own fee tier and tick spacing. A position is identified by vault,
mandate, pool, token id and ticks; the stable offchain key is
`keccak256(abi.encode(portfolioId, poolId, tokenId))`.

A plan covers every live slot exactly once. It binds the mandate version, the portfolio version, the
membership version and hash, the round, the keeper and a deterministic `planHash`. Validation checks,
in order: identity, liveness, versions, membership, round, hash, reward, deadlines, coverage, slot
order, then each leg's vault, range, reference tick, liquidity, declared amounts, weight band,
permitted pool, and finally the pool, portfolio and weight-sums. Any mismatch is rejected, never
reconciled.

Budgets are token amounts, never a price:

- a per-position cap and a per-portfolio cap for each currency;
- per-pool caps for each currency;
- a weight band in basis points, only for pools that share the token pair;
- target liquidity per leg, which bounds new capital.

Each leg must declare at least its worst-case capital at `max(currentLiquidity, targetLiquidity)` over
the planned range. A cheaper declaration is rejected, so a keeper cannot hide existing capital or grow
a position past a budget. One plan batch decreases, mints and burns every position in one
`PositionManager.modifyLiquidities` call. A failure reverts every leg, the round fails and nothing is
paid.

Allocation moves liquidity between two positions of the same portfolio with one batch, with no ERC20
transfer and no recipient. It cannot drain a position to zero, because an empty slot could not be
burned on exit. Cross-pair allocation and cross-chain management are explicitly out of scope.

## 7. Keeper interface

An external operator can use the SDK in `backend/keepers/src/portfolio/sdk.ts` without the frontend or
indexer. The SDK discovers portfolios from events, loads membership and mandates, reads every pool,
previews and locally validates plans, submits, waits for selection, and executes only its own
selection. It has no transfer, approval, withdrawal or arbitrary-call helper, and it never reads an LP
key.

Registration is permissionless: approve the deployment's stake token, call
`KeeperRegistry.register(amount)` with at least `minStake`, and keep the wallet funded for gas.
Unstaking is two steps with a cooldown. A selected keeper that lets the execution deadline pass can
be expired by anyone, and a capped part of its locked bond is slashed to the configured recipient.
There is no subjective slashing and no way for a keeper to edit its own counters.

The SDK reproduces validation and the plan hash in TypeScript so an operator can see a rejection
before paying gas. The chain remains the authority.

## 8. Read services

The indexer follows events and writes `.data/base-sepolia-v2-indexer-state.json`. Every record can be
rebuilt from logs, so the snapshot is disposable. Logs are sorted by block and log index, applied once
per `txHash:logIndex`, and a changed tip triggers a rebuild. Every tenth cycle the indexer re-reads
live state and corrects drift.

The API is read-only and is never an authority. It answers from chain reads and falls back to the
snapshot, adding `source`, `stale`, `lastIndexedBlock` and `reconciliation` to each response. Main
routes: `/api/health`, `/api/pools`, `/api/mandates`, `/api/rounds/:id/proposals`,
`/api/keepers/:address`, `/api/executions/:id`, and `/api/portfolios/**` for the portfolio views.
See `backend/api/src/index.ts` for the full list.

### 8.1 Public portfolio discovery

Neither registry lists portfolios globally: `portfoliosOf`, `portfolioCountOf` and `portfolioAt` are
owner-scoped, and a full event sweep is thousands of public RPC requests. Discovery therefore comes
from the indexer, in one of two forms: the paged `/api/portfolios` route, or the file
`frontend/public/discovery/portfolios.json` that the indexer writes after each chunk. A page is capped
at 50 rows, ordered by creation block then portfolio id, and deduplicated, so paging never repeats a
row. The file holds ids, owners, vaults, indexed statuses and creation blocks only; a card reads its
live status, active round and escrow from chain before it offers an action, and an old file is
labelled stale instead of being presented as a complete list. The page decides that label itself: a
file is stale when it is older than a day, or, once the chain block is known, more than 1,000 blocks
behind. A stale file still lists its rows as a hint and never turns one into a live action.

## 9. Design decisions

1. **The hook is a guardrail, not a scheduler.** Nothing reacts to the market by itself; a keeper or
   a person starts a round, and the vault acts only after selection.
2. **One custody contract per portfolio.** Separate child vaults would each be a PositionManager
   locker, so deltas could not net and moving capital would need ERC20 transfers between contracts.
   One vault keeps execution atomic and settlement internal; four positions measured about 865,000 gas.
3. **Locked libraries.** Scoring and execution math live in linked libraries, keeping
   `PortfolioVault` under the 24,576-byte contract limit (about 100 bytes of headroom). New execution
   logic belongs in the execution module, not the vault.
4. **No oracle.** Every budget is a token amount or a basis-point share. The worst-case capital of a
   range is computed from its own liquidity, so no price feed can be manipulated.
5. **Escrow pays once, after success.** The LP funds the reward cap before a round opens. The
   coordinator pays only after the vault returns successfully, and only once per round id.
6. **The indexer is derived.** Chain state is the source of truth; a stale snapshot changes the
   response, not the rules.
7. **Deterministic selection.** A pure integer score plus published tie-breakers means every caller
   computes the same winner.
8. **One root `.env`.** Frontend, services and scripts load the same file; secrets stay out of the
   browser and out of git.

## 10. Known limitations

- Unaudited MVP on a testnet. The tokens have no monetary value.
- A portfolio holds at most four positions and only pools that share one token pair. There is no
  cross-pair swap, no arbitrary pool and no cross-chain management.
- Keepers are trusted for liveness only. A selected keeper can let a round expire; the penalty is
  bounded, and the LP's exit is still available.
- Scores are rule-based penalties, not a forecast. There is no yield, APR or profit claim.
- The suite runs against a local Uniswap v4 stack; there is no fork test. The live portfolio run and
  its evidence are in [deployment](deployment.md).
- Fees stay in the vault. There is no fee ledger or performance fee.
- Public portfolio discovery is only as fresh as the last indexer run. A portfolio created after the
  last export is missing from the list, though not from the chain; a file older than a day says so.
- The hook unit tests use a mocked authorization registry; the real vault-to-hook path is covered by
  the vault, mandate and coordinator suites.

Next: [setup](setup.md), [tests](tests.md), [demo](demo.md), [deployment](deployment.md),
[security](security.md), [code provenance](code-provenance.md).
