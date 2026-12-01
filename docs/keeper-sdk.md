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

## External operator onboarding

This section is for a keeper operator who is not running the demo stack and has no access to the
RebalanceX frontend, API or indexer. The SDK is the supported integration surface; the contracts are
the authority.

### 1. Prerequisites

| Requirement | Why |
| --- | --- |
| Node.js >= 22.9 (or any runtime that can import the SDK's ESM output) | the workspace targets `node --env-file-if-exists` and modern ESM |
| A dedicated EOA per keeper, with its own key | the coordinator records one proposal per keeper per round; sharing a wallet merges your identities and risks nonce races |
| Gas on the target chain | submission, finalisation and execution are separate transactions |
| The deployment's stake token | `KeeperRegistry.register(amount)` requires at least `minStake()` (1e16 on the recorded Base Sepolia run) |
| RPC access to the target chain | reads are direct contract calls, not the RebalanceX index |

The operator never needs an LP key, a vault role, or any RebalanceX-hosted credential. There is no
signup, API key or allowlist: registration is a permissionless onchain transaction.

### 2. Registration and stake

```text
stakeToken.approve(keeperRegistry, amount)   // stake token is chain-specific
keeperRegistry.register(amount)              // amount >= minStake()
keeperRegistry.getKeeper(you)                // {stake, lockedBond, jailed, successfulExecutions, ...}
keeperRegistry.isEligible(you)               // must be true before submitting
```

- `register` reverts below `minStake()`. Additional stake goes through `addStake`.
- Unstaking is two-step: `requestUnstake(amount)` starts a cooldown (`unstakeCooldown`, 600 s in the
  recorded run), then `withdrawUnstaked()` after it. `bondableStake` is what remains available.
- Expiring a selected round records an objective expiry against your address and locks part of your
  bond (`expiryPenaltyBps`, 500 bps = 5 % in the recorded run, paid to the configured penalty
  recipient). There is no subjective slashing path.
- A jailed keeper is not eligible. Jail is an admin action on the recorded deployment; check
  `getKeeper(you).jailed` before blaming the SDK.

The deployment's stake token is whatever `keeperRegistry.stakeToken()` returns. On the Base Sepolia
demo run it is **RXUSD, a testnet MockERC20**, not WETH or USDC (see `deployment.md` §12.2). Do not
assume the V1 mainnet-style WETH stake.

### 3. Configure the SDK

```bash
export RPC_URL=https://sepolia.base.org
export CHAIN_ID=84532
export PORTFOLIO_REGISTRY_ADDRESS=0x39590C1F8fC9e9B956795D98B686f3a78B1F6689
export PORTFOLIO_MANDATE_REGISTRY_ADDRESS=0x402634a002405f8aCbA024fCF9bFBb33C92abDBb
export PORTFOLIO_COORDINATOR_ADDRESS=0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6
export KEEPER_REGISTRY_ADDRESS=0xB0eeBD8004Fe3870E9C8846E4e989255399Cdfa2
export STATE_VIEW_ADDRESS=0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4
export KEEPER_ALPHA_PRIVATE_KEY=0x...        # your own key, never an LP or deployer key
export KEEPER_ALPHA_REWARD=100000000000000000
export KEEPER_DRY_RUN=1
```

Addresses above are the recorded Base Sepolia V2 deployment; always re-read them from your own
deployment manifest when operating elsewhere. `KEEPER_<NAME>_REWARD` is an asking price in reward-token
units and is clamped by the mandate's `maxKeeperReward`.

### 4. Operator checklist

1. **Read-only pass.** Create the keeper without `privateKey`. `discover()`, `loadPortfolio(id)` and
   `trigger(id)` must return the portfolios and ticks you expect.
2. **Dry run.** Set `KEEPER_DRY_RUN=1`. The agent plans, validates and records intent without sending.
   Confirm `preview(id).validation.ok` and that the onchain preview (`{onchain: true}`) agrees.
3. **Eligibility.** `keeperRegistry.isEligible(you)` is true; the wallet has gas; the reward token is
   the one the escrow pays.
4. **First live round.** Submit only when `trigger(id).met` and a round is open. The transaction should
   appear as `ProposalSubmitted` with your address and proposal id; a rejected plan carries a reason
   code such as `UNDER_DECLARED_AMOUNT` or `POOL_BUDGET_EXCEEDED`.
5. **Selection and execution.** After the proposal window, anyone may call `finalizeRound`. If your
   proposal won, the SDK re-reads every pool and executes. If another keeper won, do nothing; do not
   call `executeRound` with your wallet (it reverts `NotSelectedKeeper`).
6. **Expiry.** If the selected keeper does not execute inside `executionWindow`, anyone may call
   `expireRound`; the selected keeper records an expiry and the bond penalty. Calling it for someone
   else is allowed and does not reward you.
7. **Accounting.** Read `getKeeper(you)` after the round: `successfulExecutions` and
   `totalRewardsEarned` move only on a successful execution; the escrow pays once per round id.

### 5. Monitoring

| Signal | Source |
| --- | --- |
| open rounds per portfolio | `roundOf(portfolioId)` / `getRound(roundId)` |
| your proposal status | `getProposal(roundId, proposalId)` (`Submitted`, `Selected`, `Rejected`, `Expired`, `Cancelled`) |
| selection and execution | `ProposalSelected`, `PlanExecuted`, `RoundFailed` events |
| eligibility, stake, bond | `KeeperRegistry.getKeeper` / `isEligible` / `bondableStake` |
| your transactions | `.data/keeper-transactions.jsonl` (`sent`, `confirmed`, `failed`, `dry-run`) |

A `RoundFailed` event means the vault batch reverted; your transaction succeeded and no reward was
paid. Re-read the round before retrying, and do not re-send the same plan: the round is terminal.

### 6. What the SDK will not do

- It will not sign a transfer, approval, withdrawal or arbitrary call; the only selectors are the five
  round methods.
- It will not use another keeper's key or an LP key, and it does not read the frontend's local signer.
- It will not guarantee selection, profit or a positive expected return. Competition is scored on
  width, centre and reward; a cheaper or better-placed plan wins. Gas, stake lock-up and expiry
  penalties are real costs and are not modelled by the SDK.
- It will not operate on pools the deployment has not registered, or on a portfolio whose token pair
  differs from the pools you can price.

### 7. Support boundary

The repository documents the interface; it does not provide an operated keeper service, an SLA, or a
hosted endpoint. Base Sepolia is a testnet: state can be reset, the deployment is unaudited, and the
stake token is a mock. Use a fresh key you are willing to lose, and treat every result as test
evidence rather than production assurance.
