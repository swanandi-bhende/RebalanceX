# RebalanceX

A permissionless marketplace for active liquidity management on Uniswap v4. LPs define a management
mandate, independent keepers compete to propose new tick ranges, and a custom hook enforces the
selected plan during real position changes.

UHI11 Hookathon submission — project ID `HK-UHI11-1204`.

> **Status:** the full contract set — hook, vault, factory, mandate registry, keeper registry and
> coordinator — is implemented and tested against a real local Uniswap v4 stack, including a stateful
> invariant campaign. The backend is implemented too: three competing keeper agents in
> `backend/keepers`, the event indexer in `backend/indexer` and the read API in `backend/api`. A full
> round (open → three competing proposals → selection → execution → range migration) runs locally
> against a seeded deployment; see [docs/local-demo.md](docs/local-demo.md). The frontend in
> `frontend/` is a Next.js App Router app following `frontend/design/template.html`: landing, LP
> dashboard, create-mandate, mandate details, keeper dashboard, proposal comparison and execution
> history, with wagmi wallet connection, network detection and transaction state.
> Design: [docs/architecture.md](docs/architecture.md).

## Why

Concentrated liquidity has to be repositioned as price moves. Today an LP either runs a bot or hands
unbounded authority to one automation provider. RebalanceX makes that a competitive, rule-bound
market:

- **LP-defined boundary** — width, centre deviation, slippage, reward cap, cooldown and exit are constraints, not suggestions.
- **Open competition** — any staked keeper can propose a range for the same mandate.
- **Transparent selection** — hard filters first, then a deterministic integer score with published tie-breakers.
- **Hook-enforced execution** — `RebalanceXHook` validates that liquidity is added or removed only by a registered vault with an active execution context.
- **Onchain accountability** — executions, expiries and rewards are recorded; slashing applies only to objectively verifiable missed commitments.

Requirements: [docs/PRD v1.txt](docs/PRD%20v1.txt).

## Layout

```
frontend/   Next.js app (App Router, Tailwind 4); design/ holds the original UI reference
backend/    contracts/ (Foundry, Uniswap v4 hook), keepers/, api/, indexer/
docs/       PRD, event docs, architecture
assets/     agent directives, diagrams, screenshots, demo
```

## Setup

Requires Node >= 22.9, Foundry, and Git.

```bash
npm install
npm run contracts:setup    # fetch the pinned Uniswap v4 + forge-std sources into backend/contracts/lib
cp .env.example .env       # single shared env file, never committed
```

Third-party sources are fetched on demand and gitignored, so this repository contains only
RebalanceX code. Full runbook: [docs/deployment.md](docs/deployment.md).

## Run

| Command | What it does |
| --- | --- |
| `npm run web` | Next.js dev server on :3000 (reads the root `.env` through `next.config.mjs`) |
| `npm run api` | Read API, `GET /api/health` on :4000 |
| `npm run indexer` | Event indexer bootstrap (verifies chain id against RPC) |
| `npm run keepers` | All three keeper agents in one process |
| `npm run keeper:alpha` / `keeper:beta` / `keeper:gamma` | One keeper process per agent |
| `npm run local:deploy` | Deploy and seed the whole stack on the local chain, then rewrite `.env` |
| `npm run local:env` | Regenerate `.env` from `backend/contracts/deployments/local.json` |
| `npm run local:move` | Move the demo pool to `DEMO_TARGET_TICK` (default 1500) so the rebalance trigger fires |
| `npm run contracts:setup` | Fetch the pinned Uniswap v4 + forge-std sources |
| `npm run contracts:build` | Foundry build |
| `npm run contracts:test` | Foundry tests: 221 total — hook, vault/factory, mandate registry, keeper registry, coordinator, security and an invariant/fuzz campaign, with the position paths exercised through a real local PoolManager/PositionManager (`contracts:test:ir` for the IR pipeline) |
| `npm run anvil` | Local chain on chain id 84532 |
| `npm run typecheck` | `tsc --noEmit` in every workspace |

Foundry does not read the root `.env`, so deployment commands go through the launcher:

```bash
node run.mjs forge script backend/contracts/script/Deploy.s.sol --root backend/contracts --rpc-url $RPC_URL --broadcast
```

## Local demo

The backend can be exercised end to end with no testnet funds. Against `npm run anvil`:

```bash
npm run local:deploy    # deploy + seed vault, mandate and three staked keepers; writes .env
npm run indexer         # event indexer → .data/indexer-state.json
npm run api             # read API on :4000
npm run local:move      # move the price to tick 1500, outside the vault's -600..600 range
npm run keepers         # Alpha, Beta and Gamma compete for the round
```

Each agent proposes its own width (600 / 1200 / 2400 ticks), the coordinator selects the lowest
score after the 45 s window, and the selected keeper executes the rebalance through the vault, moving
the position to the winning range. `npm run local:env` regenerates `.env` from
`backend/contracts/deployments/local.json`; the keeper keys it writes are anvil's public development
keys and are only valid on the local chain. Step-by-step runbook, expected output and troubleshooting:
[docs/local-demo.md](docs/local-demo.md). Backend references:
[backend/api/README.md](backend/api/README.md), [backend/indexer/README.md](backend/indexer/README.md),
[backend/keepers/README.md](backend/keepers/README.md).

## Pinned Uniswap v4

`v4-periphery` has no git tags, so the pair is pinned by commit (matching periphery's own lockfile).
Revisions are recorded in `contracts:setup`; the sources themselves are not committed:

| Dependency | Commit | Version |
| --- | --- | --- |
| v4-core | `59d3ecf5` | 1.0.2 |
| v4-periphery | `c6e4754d` | 1.0.4 |
| permit2 | `cc56ad0f` | — |

Target chain: **Base Sepolia (84532)**. PoolManager `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`,
PositionManager `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80`, StateView
`0x571291b572ed32ce6751a2cb2486ebee8defb9b4` — all verified on-chain (see docs/architecture.md §5).

## Hook and execution flow

`RebalanceXHook` enables exactly two callbacks — `beforeAddLiquidity` (bit 11) and
`beforeRemoveLiquidity` (bit 9), mining mask `0xA00` — and is stateless: it verifies the PoolManager
caller and PositionManager sender, then asks the authorization registry whether this exact operation
(`vault, poolId, action, executionId, tickLower, tickUpper, liquidityDelta`) is permitted. Actions are
`InitialMint`, `Rebalance` and `Exit`, passed through 96 bytes of hook data. Full design:
[docs/hook-design.md](docs/hook-design.md).

Execution path: keeper proposal → coordinator validates hard constraints and scores → selected keeper
calls `executeProposal` → vault calls `PositionManager.modifyLiquidities()` with `DECREASE_LIQUIDITY`,
`MINT_POSITION`, `BURN_POSITION` and `CLOSE_CURRENCY` in one batch → hook validates vault + execution
context → reward paid from the LP-funded escrow. The local integration tests already run that
PositionManager path against a hook deployed at a `HookMiner`-mined `0xA00` address; evidence is in
[docs/testing.md](docs/testing.md).

## Proposals and selection

`RebalanceCoordinator` runs one round per mandate. Keepers submit candidate ranges and rewards; hard
constraints are filtered first, then survivors get a deterministic integer score
`(widthPenalty × widthWeight + centerPenalty × centerWeight + rewardPenalty × rewardWeight) / 1e6`,
lower is better. Weights are LP mandate parameters in parts per million that sum to 1 000 000 with an
80 % per-weight cap; no APR, forecast or keeper yield claim feeds the score. Ties break on lower
reward, then earlier submission, then keeper address, then proposal id. The selected keeper is the
only one who can execute, and the coordinator rechecks mandate version, range, reward, tick drift and
containment before calling the vault. Round states: `OPEN → SELECTED → EXECUTED`, plus `EXPIRED`,
`CANCELLED` and `FAILED`. Design: [docs/coordinator-design.md](docs/coordinator-design.md), scoring:
[docs/scoring.md](docs/scoring.md).

## Keepers

`KeeperRegistry` is open registration with a configurable minimum stake. Stake is split into
available and locked collateral, only available stake can be unstaked, and every withdrawal waits out
a cooldown. Execution, expiry and reward counters can only be written by operator contracts, so a
keeper cannot edit its own reputation; the only penalty is an objective expiry charge on locked bond,
capped and paid to a fixed recipient. Details: [docs/keeper-design.md](docs/keeper-design.md).

Three offchain agents compete for every mandate, each with its own wallet and strategy: Alpha
proposes a tight range, Beta the mandate's target width, Gamma the maximum width. They discover
mandates from events, read the pool through `StateView`, propose and then execute only their own
selected proposal. Start them with `npm run keeper:alpha`, `keeper:beta`, `keeper:gamma`, or all three
with `npm run keepers`; `KEEPER_DRY_RUN=1` plans without sending. Setup:
[backend/keepers/README.md](backend/keepers/README.md), design:
[docs/keeper-agents.md](docs/keeper-agents.md).

## Rewards and escrow

`RewardEscrow` holds one reward token per deployment and a separate balance per mandate. The LP funds
it up to the mandate's reward cap before a round opens — the coordinator refuses to open an unfunded
round — and the selected keeper is paid only after a successful rebalance, in the same transaction.
The escrow accepts one payout per round id, so a reward cannot be claimed twice; failed, expired and
cancelled rounds pay nothing; and the LP reclaims the unused balance after closing the mandate.
Expiring a selected keeper requires a provably missed `executionDeadline` and charges a fixed,
capped percentage of the locked bond only. Design: [docs/escrow-design.md](docs/escrow-design.md).

## Mandates

`MandateRegistry` stores one LP-owned rulebook per vault: target/min/max range width, maximum centre
deviation, trigger buffer, tick drift, slippage bound, token caps, reward cap, cooldown and proposal
window. Material updates bump `mandateVersion`, so proposals bound to an older version stop being
executable, and updates are refused while the vault is mid-execution. Rules and lifecycle:
[docs/mandate-design.md](docs/mandate-design.md).

## Vault custody

`PositionVaultFactory` creates exactly one `PositionVault` per LP mandate and is the registry the hook
consults. The vault holds the PositionManager NFT and the LP's deposited tokens, pauses and exits on
the LP's word alone, and only moves the range when its coordinator asks. The LP mints the first range
through the official `PositionManager.modifyLiquidities()` path (`MINT_POSITION` + `CLOSE_CURRENCY`
after a mandate check on width bounds); the NFT is minted to the vault, its id and ticks are recorded,
and unused deposit stays in the vault. Each PositionManager call
opens a short-lived execution context listing the exact legs (ticks + signed delta) that call may
touch, then clears it, so approvals cannot be replayed. Design and authority table:
[docs/vault-design.md](docs/vault-design.md).

## Limitations

Hackathon MVP. Not audited, no yield or impermanent-loss guarantee, one pool, one position per vault,
no cross-chain or external-NFT management. The vault holds the position NFT while a mandate is active.
Testnet only.

## Partner integrations

No partner integrations.

## License

MIT — see [LICENSE](LICENSE).
