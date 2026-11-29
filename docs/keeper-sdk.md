# Keeper SDK: portfolios without the frontend

`backend/keepers/src/portfolio/sdk.ts` is the supported agent interface for **V2 portfolio
competitions**. An external operator can discover portfolios, load their membership and mandate,
monitor every pool a portfolio touches, generate a candidate allocation, reproduce the validation the
mandate registry will run, submit a proposal, and execute a selected plan — with no dependency on the
RebalanceX frontend, read API or indexer.

The V1 single-mandate agents (`alpha`, `beta`, `gamma`) keep working exactly as before; see
[keeper-agents.md](keeper-agents.md).

## What it drives

| Step | Method | Onchain call |
| --- | --- | --- |
| Discovery | `discover()` / `loadPortfolio(id)` | `PortfolioRegistered` logs, then vault + mandate reads |
| Monitoring | `poolTicks(snapshot)`, `trigger(id)` | `StateView.getSlot0` per pool |
| Candidate | `preview(id, {strategy})` | none (pure) |
| Local validation | `preview(id).validation` | none (pure, mirrors `validatePlan`) |
| Authoritative preview | `preview(id, {onchain: true})` | `mandateRegistry.validatePlan` (`eth_call`) |
| Submit | `submitProposal(id, strategy)` | `PortfolioCoordinator.submitProposal` |
| Selection | `roundOf(id)`, `round(roundId)`, `proposal(roundId, proposalId)` | `getRound`, `getProposal` |
| Execute | `executeRound(roundId)` | `PortfolioCoordinator.executeRound` |
| Housekeeping | `openRound(id)`, `finalizeRound(roundId)`, `expireRound(roundId)` | the matching coordinator method |

## Quickstart

```ts
import {createPortfolioKeeper} from "../backend/keepers/src/portfolio/sdk.js";

const keeper = createPortfolioKeeper({
  rpcUrl: process.env.RPC_URL!,
  chainId: 84532,
  privateKey: process.env.KEEPER_ALPHA_PRIVATE_KEY as `0x${string}`, // this keeper's own key
  addresses: {
    registry: process.env.PORTFOLIO_REGISTRY_ADDRESS as `0x${string}`,
    mandateRegistry: process.env.PORTFOLIO_MANDATE_REGISTRY_ADDRESS as `0x${string}`,
    coordinator: process.env.PORTFOLIO_COORDINATOR_ADDRESS as `0x${string}`,
    stateView: process.env.STATE_VIEW_ADDRESS as `0x${string}`,
    keeperRegistry: process.env.KEEPER_REGISTRY_ADDRESS as `0x${string}`,
  },
  startBlock: 0n,
  reward: 10n ** 17n,
});

for (const portfolio of await keeper.discover()) {
  const round = await keeper.roundOf(portfolio.portfolioId);
  if (!round) {
    if ((await keeper.trigger(portfolio.portfolioId)).met) await keeper.openRound(portfolio.portfolioId);
    continue;
  }
  const preview = await keeper.preview(portfolio.portfolioId, {strategy: "portfolio-beta", onchain: true});
  if (preview.validation?.ok) await keeper.submitProposal(portfolio.portfolioId, "portfolio-beta");
}
```

Omit `privateKey` for a **read-only** instance: discovery, monitoring, preview and history still work,
and every write method returns `{ok: false, reason: "read-only instance"}`.

The bundled agents are the same code path:

```bash
npm run keeper:portfolio          # all three portfolio agents, one wallet each
npm run portfolio-alpha --workspace backend/keepers
```

## Reading a portfolio

`loadPortfolio(id)` returns a single snapshot:

| Field | Source |
| --- | --- |
| `positions[]` | `PortfolioVault.positions()` — slot, pool, ticks, liquidity, token id, epoch, weight |
| `mandate` | `PortfolioMandateRegistry.mandateOf(id)` — caps, windows, weights, scoring, pool limits |
| `riskBudget` | `PortfolioVault.riskBudget()` |
| `allocation` | `PortfolioVault.allocation()` |
| `version`, `membershipVersion`, `membershipHash`, `activeRoundId` | vault getters |
| `pools[poolId]` | `PortfolioAuthorizationRegistry.poolConfig(poolId)` for every pool the positions use |

`trigger(id)` reproduces the coordinator's portfolio trigger exactly: the round may open when **one**
member position's pool tick sits outside that position's range.

## Strategies are pure functions

```ts
interface PortfolioStrategy {
  readonly name: string;
  readonly description: string;
  plan(input: PortfolioStrategyInput): {plan?: PortfolioPlan; reason?: string};
}
```

`PortfolioStrategyInput` is `{snapshot, round, ticks, keeper, requestedReward, now}` — no client, no
key, no clock of its own. Three are bundled:

| Strategy | Width per leg | Reward default |
| --- | --- | --- |
| `portfolio-alpha` | 50 % of `scoring.targetWidthTicks` | 40 % of the mandate cap |
| `portfolio-beta` | `scoring.targetWidthTicks` | 60 % of the cap |
| `portfolio-gamma` | 2 × target width (clamped by validation) | 25 % of the cap |

All three centre each leg on that pool's live tick, keep the capital each slot already holds, and
declare the exact worst-case token split of the new range. If no scaling of the targets fits the risk
budget — because a slot's **current** liquidity alone exceeds a cap — the strategy returns a reason
instead of a plan. That case cannot be fixed by a keeper: it needs an LP-side reduction or exit.

Write your own by returning a `PortfolioPlanDraft`; the SDK validates, hashes and submits it.

## Reproducing validation offchain

`validatePortfolioPlan(plan, snapshot, now)` mirrors `PortfolioMandateRegistry.validatePlan` and the
vault-side leg checks, and returns a stable reason code:

| Code | Meaning |
| --- | --- |
| `PORTFOLIO_INACTIVE` / `PORTFOLIO_ID_MISMATCH` | status or identity moved |
| `STALE_MANDATE` / `STALE_PORTFOLIO` / `STALE_MEMBERSHIP` / `STALE_ROUND` | a version or hash no longer matches |
| `PLAN_HASH_MISMATCH` | the commitment does not cover the plan |
| `POSITION_COUNT` / `SLOT_OUT_OF_RANGE` / `DUPLICATE_SLOT` | the plan does not cover every slot exactly once |
| `POSITION_NOT_MEMBER` | a leg names a vault that does not hold the slot |
| `RANGE_INVALID` / `TICK_MISALIGNED` / `REFERENCE_TICK_INVALID` | bad ticks, spacing or drift budget |
| `LIQUIDITY_TOO_LARGE` | effective liquidity above `uint96` |
| `UNDER_DECLARED_AMOUNT` | declared amounts below the worst-case split of `max(onchain, target)` liquidity |
| `POSITION_ABOVE_CAP` / `POOL_BUDGET_EXCEEDED` / `PORTFOLIO_BUDGET_EXCEEDED` | risk budget |
| `WEIGHT_OUT_OF_BOUNDS` | weights outside the mandate's band, or not summing to 10,000 |
| `REWARD_ABOVE_CAP` / `DEADLINE_INVALID` | reward or window |

The amount check is exact, not heuristic: `portfolio/tickmath.ts` ports v4's
`TickMath.getSqrtPriceAtTick` and `SqrtPriceMath.getAmount{0,1}Delta(..., roundUp)` in BigInt, and
`positionAmountBounds()` uses them exactly as `PortfolioAllocationLib` does. No floating point, no
oracle, no price claim.

`preview(id, {onchain: true})` additionally asks the mandate registry itself, which is the authority.
Both answers are returned together so an operator can see a local/onchain disagreement instead of
discovering it through a reverted transaction.

## Reproducing the plan hash

`hashPortfolioPlan(draft)` is a byte-for-byte port of `PortfolioTypes.hashPlan`: the scalar header is
hashed once, then each leg is folded in plan order. `withPlanHash(draft)` adds the result.
`planToTuple(plan)` converts the plan to the ABI tuple `submitProposal` and `validatePlan` accept.
`npm run sdk-check --workspace backend/keepers` parses every ABI, round-trips real `submitProposal`
calldata, and pins the fixture plan's hash.

## Safety boundaries

- **One wallet per keeper.** The SDK derives its account from the `KEEPER_*_PRIVATE_KEY` it is given
  and never reads another key. It has no access to an LP key path and no LP-key environment variable
  is consulted anywhere in the keeper workspace.
- **No principal transfer.** The only functions the SDK signs are
  `openRound`, `submitProposal`, `finalizeRound`, `executeRound` and `expireRound`
  (`KEEPER_SELECTORS`). There is no `transfer`, `approve`, `withdraw` or arbitrary-call helper; the
  vault moves its own principal, and the keeper's only payout is the escrow reward the coordinator
  sends to the selected keeper.
- **Selected keeper only.** `executeRound` refuses unless the stored proposal's `keeper` is this
  wallet, and it re-reads every pool first: each leg's tick against its own drift budget, every pool
  still enabled, the portfolio trigger still met, and the mandate/portfolio/membership versions
  unchanged since the round opened. The coordinator re-checks all of it onchain; this just avoids
  spending gas on a plan whose premise already moved.
- **Strategy ≠ runtime.** Strategies are pure; RPC lives in `clients.ts` / `discovery.ts`; signing
  lives in `clients.ts` (`NonceLane`); orchestration lives in `sdk.ts` and `agent.ts`.
- **Nonce safety.** `NonceLane` serialises every transaction of one wallet and tracks the nonce
  locally, using the chain's `pending` count as a floor. A failed send drops the cached nonce so the
  next attempt re-reads it.
- **Receipts and retries.** Every send estimates gas and doubles it, waits for a receipt with a
  90-second timeout, records `sent` / `confirmed` / `failed` / `dry-run` to
  `.data/keeper-transactions.jsonl`, and re-reads the round after `executeRound` because the
  coordinator records a vault revert as `Failed` while the transaction itself succeeds.
- **Dry run.** `KEEPER_DRY_RUN=1` (or `dryRun: true`) plans everything, records the intent and sends
  nothing.

## Environment

| Variable | Meaning |
| --- | --- |
| `PORTFOLIO_REGISTRY_ADDRESS` | `PortfolioAuthorizationRegistry` |
| `PORTFOLIO_MANDATE_REGISTRY_ADDRESS` | `PortfolioMandateRegistry` |
| `PORTFOLIO_COORDINATOR_ADDRESS` | `PortfolioCoordinator` |
| `STATE_VIEW_ADDRESS` | v4 `StateView` (shared with the V1 agents) |
| `KEEPER_REGISTRY_ADDRESS` | optional; used for the eligibility pre-check |
| `KEEPER_ALPHA_PRIVATE_KEY` / `_BETA_` / `_GAMMA_` | one dedicated key per keeper, shared with the matching V1 agent |
| `KEEPER_<NAME>_REWARD` | asking price, in reward-token units |
| `KEEPER_POLL_MS`, `KEEPER_START_BLOCK`, `KEEPER_LOG_FILE`, `KEEPER_DRY_RUN` | unchanged from the V1 agents |

If the `PORTFOLIO_*` variables are absent the `portfolio` agents log why they could not start and the
V1 agents are unaffected — including under `npm run keepers` (`all`).
