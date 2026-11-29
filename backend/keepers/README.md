# RebalanceX keeper agents

Three independent keeper processes that compete for the same mandates. Each one owns a separate
wallet, reads the chain directly, proposes a range and reward, watches for selection, and executes
only its own winning proposal.

| Agent | Wallet env var | Strategy | Default reward |
| --- | --- | --- | --- |
| Alpha | `KEEPER_ALPHA_PRIVATE_KEY` | tight range, ~50 % of `targetWidth`, centred on the reference tick | 40 % of the mandate's `maxKeeperReward` |
| Beta | `KEEPER_BETA_PRIVATE_KEY` | mandate `targetWidth`, centred on the reference tick | 60 % of the cap |
| Gamma | `KEEPER_GAMMA_PRIVATE_KEY` | mandate `maxWidth` for maximum tolerance | 25 % of the cap |

### V2 portfolio agents

Three more agents compete over whole **portfolios**: they evaluate every slot, then propose one
coordinated allocation plan for the portfolio round. They reuse the same three dedicated wallets.

| Agent | Strategy | Width per leg | Default reward |
| --- | --- | --- | --- |
| `portfolio-alpha` | tight | 50 % of `scoring.targetWidthTicks` | 40 % of the cap |
| `portfolio-beta` | target | `scoring.targetWidthTicks` | 60 % of the cap |
| `portfolio-gamma` | wide | 2 × target width | 25 % of the cap |

They need the V2 addresses as well:

```bash
PORTFOLIO_REGISTRY_ADDRESS=0x...            # PortfolioAuthorizationRegistry
PORTFOLIO_MANDATE_REGISTRY_ADDRESS=0x...
PORTFOLIO_COORDINATOR_ADDRESS=0x...
```

`STATE_VIEW_ADDRESS` is shared with the V1 agents. If the `PORTFOLIO_*` variables are missing the
portfolio agents log why they did not start; the V1 agents are unaffected.

The operator-facing SDK (discover, preview, validate, submit, execute without the frontend) is
documented in [docs/keeper-sdk.md](../../docs/keeper-sdk.md).

The defaults are only the agents' asking prices; every proposal is clamped to the mandate's
`maxKeeperReward` and revalidated onchain.

## What one poll does

1. Discover mandates by scanning `MandateCreated` logs from `KEEPER_START_BLOCK` and filter to `Active`.
2. For each mandate: read the vault (`status`, ticks, liquidity) and `coordinator.activeRoundOf`.
3. No active round → read the tick from `StateView.getSlot0`, check the mandate cooldown and the
   range-boundary trigger, then `openRound(mandateId, tick)` (permissionless).
4. Open round → if the window is closed, `finalizeRound`; otherwise build a tick-aligned candidate
   from the strategy, validate it locally, and `submitProposal`.
5. Selected round → if the deadline has passed, `expireSelectedProposal`; if this wallet is the
   selected keeper, re-read the pool tick, verify drift and trigger, then `executeProposal`.
6. Every transaction hash and result is appended to `.data/keeper-transactions.jsonl`.

A portfolio poll does the same for each Active portfolio, but over all of its slots: discover → read
membership/mandate/risk budget → read every pool through `StateView` → open on a portfolio-level
trigger (any slot out of range) → build and locally validate one coordinated plan → submit → finalise
→ re-read every pool and execute only when this wallet was selected. Portfolio sends go through a
`NonceLane` that serialises them and tracks the nonce locally.

Reads are retried with exponential backoff, transactions estimate gas and keep a wide margin (a
rebalance costs roughly 810k gas and the node's bare estimate leaves no room), take the pending nonce
and wait for a receipt, and a failed submission is retried on the next poll. `getSlot0` is decoded
positionally — reading it as a named object yields an undefined tick, which silently disables the
trigger.

## Setup

The contracts must already be deployed and the six addresses below present in the repository `.env`
(see [../../docs/deployment.md](../../docs/deployment.md)). Fund each keeper wallet with gas and, if
the deployment enforces a minimum stake, register it in `KeeperRegistry` — the coordinator only
accepts proposal submission and execution from eligible keepers.

```bash
cp .env.example .env        # if you have not already

# one dedicated key per agent — never an LP key, never the deployer key
KEEPER_ALPHA_PRIVATE_KEY=0x...
KEEPER_BETA_PRIVATE_KEY=0x...
KEEPER_GAMMA_PRIVATE_KEY=0x...

RPC_URL=http://127.0.0.1:8545
CHAIN_ID=84532
MANDATE_REGISTRY_ADDRESS=0x...
COORDINATOR_ADDRESS=0x...
STATE_VIEW_ADDRESS=0x...
KEEPER_REGISTRY_ADDRESS=0x...
KEEPER_START_BLOCK=0
```

Optional tuning:

| Variable | Meaning |
| --- | --- |
| `KEEPER_ALPHA_REWARD` / `KEEPER_BETA_REWARD` / `KEEPER_GAMMA_REWARD` | exact asking price in reward-token units (defaults above) |
| `KEEPER_POLL_MS` | poll interval, default `5000` |
| `KEEPER_START_BLOCK` | first block scanned for `MandateCreated` |
| `KEEPER_DRY_RUN=1` | read and plan everything, record intentions, send no transactions |
| `KEEPER_LOG_FILE` | transcript path, default `.data/keeper-transactions.jsonl` |

## Start each agent

From the repository root:

```bash
npm run keeper:alpha    # one process, Alpha wallet only
npm run keeper:beta     # one process, Beta wallet only
npm run keeper:gamma    # one process, Gamma wallet only
npm run keeper:portfolio # the three portfolio agents, one dedicated wallet each
npm run keepers         # every loop in this process, still separate wallets/clients
```

or from this workspace:

```bash
npm run alpha --workspace backend/keepers
npm run beta  --workspace backend/keepers
npm run gamma --workspace backend/keepers
npm run start --workspace backend/keepers   # all
npm run portfolio --workspace backend/keepers   # the three portfolio agents
```

For three fully separate processes (the demo setup), open three terminals and run one command each.
Watch the transcripts with:

```bash
tail -f .data/keeper-transactions.jsonl
```

Try a safe pass first with `KEEPER_DRY_RUN=1 npm run keepers`: it logs each intended action without
sending anything.

Offline checks need no chain or keys:

```bash
npm run typecheck --workspace backend/keepers   # strict TypeScript
npm run self-test --workspace backend/keepers   # V1 + portfolio strategies, alignment, budgets
npm run sdk-check --workspace backend/keepers   # ABI parse, submitProposal calldata, plan hash
```

## Safety boundaries

- Keepers only call `openRound`, `submitProposal`, `finalizeRound`, `executeProposal` and
  `expireSelectedProposal`. They hold no vault role: no LP key is read, and the vault's owner and
  coordinator immutables are untouched.
- A keeper cannot choose a recipient; the vault and hook pay only the vault and the selected keeper's
  escrow reward.
- Strategy modules only decide a width, a centre and a reward (V1) or a whole allocation (V2). They
  never sign or send anything; the shared runtime enforces validation, deadlines, the trigger and the
  selected-keeper check before every call.
- The portfolio SDK signs only `openRound`, `submitProposal`, `finalizeRound`, `executeRound` and
  `expireRound`. It has no transfer, approve, withdraw or arbitrary-call helper, and it never reads an
  LP key.

Design notes: [../../docs/keeper-agents.md](../../docs/keeper-agents.md).
