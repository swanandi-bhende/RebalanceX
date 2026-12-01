# Demo and test runbook

> The running application is Base Sepolia only. Do not start Anvil, and do not run a command that
> rewrites `.env` or the keeper keys. Browser testing is `docs/frontend-testing-guide.md`. The local
> sections below are historical.

Commands assume the repository root and the tools in the README: Node >= 22.9, Foundry, the pinned
Uniswap sources from `npm run contracts:setup`. One root `.env`. Do not point that file at Base
Sepolia to run a check. Pass testnet variables in the process environment; `node --env-file` does
not override variables that are already set.

This is a testnet and local-anvil system. It does not claim yield, profitability, or an audit.

## What a five-minute demo should say

1. Concentrated liquidity only earns fees inside its range, so someone has to move it.
2. The LP writes the limits: width, centre, drift, reward cap, cooldown. Keepers never hold the
   position.
3. Keepers compete off chain and submit ranges. The coordinator scores them with a published integer
   formula. Lower is better. Ties are deterministic.
4. The selected keeper asks the vault to migrate. The vault calls Uniswap v4 `PositionManager` in
   one batch. `RebalanceXHook` allows the change only for that execution.
5. A portfolio is the same market over up to four positions that share one token pair. One plan, one
   batch, one reward. If the last leg reverts, nothing is paid and no earlier leg remains.
   `exitAll` stays available to the owner while the vault is active or paused, including during an
   open round.

## Local V1

Terminal 1: `npm run anvil` (chain id 84532, block time 2 seconds).

Terminal 2, only when replacing the local deployment is intentional:

```bash
npm run local:deploy
```

That rewrites `backend/contracts/deployments/local.json` and the local addresses in `.env`. It does
not remove `BASE_SEPOLIA_RPC_URL` or `DEPLOYER_PRIVATE_KEY`. It does replace the three
`KEEPER_*_PRIVATE_KEY` values with Anvil's public test keys. Copy `.env` first if those keys are
the funded Base Sepolia keepers.

Then, in separate terminals: `npm run indexer`, `npm run api`, `npm run web`, `npm run keepers`.
`npm run local:move` walks the demo pool to tick 1500 so a round can open. The proposal window is
about 45 seconds, then selection, execution, and one payout.

The 2026-12-01 pass did **not** repeat this from a fresh Anvil. Doing so would have replaced the
committed local manifest and the keeper keys currently in `.env`. The V1 path is covered by
`RebalanceCoordinator.t.sol`, `PositionVault.t.sol`, and `RebalanceXHookIntegration.t.sol`.

## Local V2

There is no second local-deploy script. V2 behaviour against the real PositionManager is the
Foundry suite, especially:

- `test_ExecuteFinalLegFailureRevertsWholeBatch` — the last leg is mis-aligned, the earlier legs do
  not remain, escrow is unchanged, the round is `Failed`.
- `test_ExitAllDuringOpenRound` and `test_ExitWorksAfterPoolDeactivation` — exit during a round and
  after a pool is disabled.
- `PortfolioFeasibility.t.sol` — one batch across two pools, no token transfer between them.

## Base Sepolia V2

Manifest: `backend/contracts/deployments/base-sepolia-v2.json`. Chain id `84532`. RXUSD and RXETH
are testnet `MockERC20`s, not USDC or WETH. Both recorded portfolios are `Closed`:

| Portfolio | Vault | Round |
| --- | --- | --- |
| `0x2434baa5…61a0` | `0xdC4faDDf…65DC` | historical round 4, then exited |
| `0xde7be17b…b016` | `0xf9934df0…CD66` | round 12 executed, proposal 24, then exited |

Do not redeploy to repeat the demo. A new portfolio needs the deployer or another funded LP, RXUSD
and RXETH, and keeper wallets that are not the LP's key. `script/E2EPortfolioV2.s.sol` is the
phased driver (`run`, `propose`, `select`, `execute`, `exit`).

### Indexer

Use a separate snapshot so the local file `.data/indexer-state.json` is left alone.

```bash
CHAIN_ID=84532 \
RPC_URL="$BASE_SEPOLIA_RPC_URL" \
INDEXER_STATE_FILE=.data/base-sepolia-v2-indexer-state.json \
INDEXER_START_BLOCK=65143460 \
INDEXER_CHUNK_BLOCKS=200 \
INDEXER_REBUILD=1 \
PORTFOLIO_REGISTRY_ADDRESS=0x39590C1F8fC9e9B956795D98B686f3a78B1F6689 \
PORTFOLIO_FACTORY_ADDRESS=0xDBd072957b04Affe64e1Cd60D0Ffe6DE1E788df1 \
PORTFOLIO_MANDATE_REGISTRY_ADDRESS=0x402634a002405f8aCbA024fCF9bFBb33C92abDBb \
PORTFOLIO_COORDINATOR_ADDRESS=0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6 \
PORTFOLIO_REWARD_ESCROW_ADDRESS=0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83 \
npm run indexer
```

Keep the V1 `COORDINATOR_ADDRESS` and `VAULT_FACTORY_ADDRESS` on the V1 Base Sepolia deployment.
The single `KEEPER_REGISTRY_ADDRESS` has to be the V2 registry if keeper events from that
deployment should be indexed. On 2026-12-01 the public RPC rejected 2,000-block `eth_getLogs`
ranges (RX-2). With 200-block chunks the snapshot advanced through the deploy window. Portfolio
creation itself is later, from block 65,600,482. Catching up across that gap is RPC-bound.

The read API serves `/api/portfolios`, positions, allocation, risk, rounds, executions, and
`/api/keepers/:address/portfolio-performance`. Responses include `stale` when the snapshot is older
than the poll window. Compare those payloads to `cast call` or a viem read before treating them as
current. This pass did not finish a full API-to-chain diff of every portfolio route because the
snapshot had not yet reached the E2E portfolios.

## Browser checks that still need a wallet

No wallet extension was available to this session. Do not treat the production build or the
component tests as a substitute for these steps.

1. `npm run web` against the local deployment, or a shell whose `NEXT_PUBLIC_*` values are the V2
   manifest and whose RPC is Base Sepolia. Do not put a private key in `NEXT_PUBLIC_*`.
2. Connect, disconnect, and switch away from chain 84532. The unsupported-network state should
   disable writes.
3. As the LP, open `/portfolios/new` and `/portfolios/<id>`. Confirm pause and **Exit all** are
   enabled while a round is open (RX-1). A second address must see owner-only controls disabled.
4. As a keeper that is not the LP, open `/keepers/portfolios/<id>`, submit a plan, and confirm the
   receipt before treating it as accepted.
5. Repeat the portfolio page at a narrow viewport. The fixed bottom bar is the mobile pause and
   exit control. The positions table scrolls sideways.

## Automated checks from 2026-12-01

```bash
npm run contracts:test                 # 500 passed, via-IR default
FOUNDRY_PROFILE=noir npm run contracts:test
npm run typecheck
npm run test:backend                   # shared 8, API 18
npm test --workspace backend/indexer   # 3
npm test --workspace backend/keepers   # plan-hash parity, including the deployed registry
npm test --workspace frontend          # 15
npm run verify:abis                    # 102 signatures, 0 missing
npm run self-test --workspace backend/keepers
npm run sdk-check --workspace backend/keepers
npm run build:web                      # next build, exit 0
```

`forge fmt --check` was run after formatting `PlanHashGolden.t.sol`.

Plan-hash pin, produced by `PortfolioTypes.hashPlan` and matched by `hashPortfolioPlan` and by
`planHash` on the deployed mandate registry:

`0xc6286b0caf4c1300b39333e319d355c957aeaf289c6af763fd972cac492d0c0c`
