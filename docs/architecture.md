# RebalanceX — Architecture and Repository Foundation

Status: repository prepared for implementation. No product features are implemented yet.
Source of truth for requirements: [docs/PRD v1.txt](PRD%20v1.txt) (v1.1), project ID `HK-UHI11-1204`.

## 1. Repository audit

Baseline before this phase: 1 commit, 5 tracked-or-untracked files, no build system, no tests.

| Path | State found | Reuse decision |
| --- | --- | --- |
| `README.md` | 2-line stub | Replaced with a real entry point |
| `LICENSE` | MIT, 2026 Swanandi Bhende | Kept as-is |
| `docs/info.txt`, `docs/HK-UHI11-1204.txt` | Idea submission + event logistics | Kept; reference only |
| `docs/PRD v1.txt` | 2,171-line v1.1 PRD | Kept; drives all decisions below |
| `assets/agent.txt` | Agent working directives | **Adopted as project policy** (see §9) |
| `frontend/design/template.html` | 492-line "Auralis" audio AI landing page, Tailwind CDN | **Preserved unchanged**; design system extracted into `frontend/app/globals.css` |
| `backend/` | Empty, plus empty typo directory `backend/contacts` | Typo directory removed; Foundry workspace created at `backend/contracts` |

Reusable code: **none**. The template is a visual reference only — every string, section and mockup
describes an audio product ("AI audio that sounds human", "© 2024 Auralis AI"), and most copy is
Lorem ipsum. Nothing in it is RebalanceX functionality.

### Design system extracted from the template

| Token group | Values |
| --- | --- |
| Canvas / panels | canvas `#F7F7F5`, panel `#F3F2EF`, card `#FCFCFB`, line `#E7E7E4` |
| Ink | `#111111`, muted `#6B6B6B` |
| Material 3 tonal palette | `primary #000000`, `surface #FDF8F8`, `surface-container-low #F7F3F2` … `surface-container-highest #E5E2E1`, `outline #747878`, `error #BA1A1A` |
| Type | Geist, weights 400–700 |
| Scale | h1 84/1.05/−0.04em/600, h2 64/1.1, h3 32/1.2, body-lg 18/1.6, body-md 16/1.5, label-caps 12/0.1em/600 (display sizes now `clamp()` so the page works below 1280px) |
| Radii | 4 / 8 / 12 / 24 / 28 / full |
| Layout | 1280px content column, 32px gutter, 140–180px section rhythm, pill buttons, bordered cards, soft tonal layering, no drop shadows except hover |
| Interaction | backdrop-blur sticky nav, marquee strip (paused on hover), segmented pill tabs, hover lift on cards |

## 2. Directory structure

No new root-level directories. Everything lives in the four existing folders.

```
RebalanceX/
├── frontend/
│   ├── design/template.html      # untouched reference
│   ├── app/                      # Next.js App Router (layout, globals.css, page)
│   ├── components/  hooks/  lib/  public/
│   ├── next.config.mjs           # loads ../.env
│   └── package.json  tsconfig.json  postcss.config.mjs  next-env.d.ts
├── backend/
│   ├── contracts/                # Foundry workspace
│   │   ├── src/RebalanceXHook.sol
│   │   ├── src/{PositionVault,PositionVaultFactory,MandateRegistry,KeeperRegistry}.sol
│   │   ├── src/RebalanceCoordinator.sol
│   │   ├── src/interfaces/{IRebalanceXAuthorization,IPositionVault,IMandateRegistry,IKeeperRegistry}.sol
│   │   ├── test/RebalanceXHook.t.sol  test/RebalanceXHookIntegration.t.sol
│   │   ├── test/{PositionVault,MandateRegistry,KeeperRegistry,RebalanceCoordinator}.t.sol
│   │   ├── test/mocks/MockAuthorization.sol
│   │   ├── script/               # deployment scripts (empty, phase 3)
│   │   ├── lib/                  # pinned sources, fetched by contracts:setup, gitignored
│   │   └── foundry.toml  remappings.txt  foundry.lock
│   ├── keepers/src/index.ts      # alpha/beta/gamma bootstrap
│   ├── api/src/{config,index}.ts # health probe only
│   ├── indexer/src/index.ts      # chain-reachability bootstrap
│   └── tsconfig.base.json
├── docs/  (PRD, architecture, hook/vault/mandate/keeper/coordinator design, scoring, deployment, testing)
├── assets/ (agent.txt, diagrams/, screenshots/, demo/)
├── .env            # single local config, gitignored
├── .env.example    # documented variable list
├── .gitignore      # single root ignore file
├── package.json    # npm workspaces + scripts
├── run.mjs         # loads root .env, then execs a command (Foundry, ad-hoc)
└── README.md
```

`backend/contracts/script/` is intentionally empty; deployment scripts belong to the contract phase.

## 3. Dependency and version plan

### Solidity (pinned by commit, not tag)

`Uniswap/v4-periphery` publishes **no git tags or releases**, and `v4-core@v4.0.0` predates
periphery `1.0.4`, so tags cannot express a compatible pair. The PRD requires pinned versions;
periphery's own `foundry.lock` defines the authoritative pair.

| Dependency | Pin | Version | Why |
| --- | --- | --- | --- |
| `Uniswap/v4-core` | `59d3ecf53afa9264a16bba0e38f4c5d2231f80bc` | 1.0.2 | Exact revision periphery 1.0.4 is built against (`v4-periphery/foundry.lock`) |
| `Uniswap/v4-periphery` | `c6e4754dab11bd38c6f08ac51c3c868569e93d64` | 1.0.4 | Latest main at pin time; supplies `PositionManager`, `StateView` |
| `Uniswap/permit2` | `cc56ad0f3439c502c246fc5cfcc3db92bb8b7219` | — | Same revision periphery pins |
| `foundry-rs/forge-std` | `f3dae6e6ee381f25eb6a246f7da9b85c91a68219` | 1.17.0 | Test framework |

**No submodules and no vendored copies in git.** The revisions above live in the
`contracts:setup` script; sources are fetched into `backend/contracts/lib/`, which is gitignored, so
the repository tree contains RebalanceX code only. `backend/contracts/foundry.lock` records the
resolved revisions and is committed; `npm run contracts:setup` is idempotent. Fresh clone:

```bash
npm run contracts:setup
```

Compiler: `solc 0.8.26`, `evm_version = cancun`, optimizer on with `runs = 44444444`,
`via_ir = true` by default (the V2 portfolio vault needs IR to stay under EIP-170; `lib/**` stays
non-IR). v4-core and periphery themselves
build with `via_ir = true`; if a contract hits stack-too-deep, switch that profile rather than
rewriting logic.

### TypeScript / Node

| Package | Version |
| --- | --- |
| Node | 22.23.4 (engines `>=22.9` for `--env-file-if-exists`) |
| TypeScript | 5.9.3 (not 7.x — the native compiler is too new to trust under a 2-week deadline) |
| Next.js | 16.4.6 |
| React / React DOM | 19.3.1 |
| Tailwind CSS | 4.3.5 (`@tailwindcss/postcss`, CSS-first `@theme` tokens) |
| wagmi / viem | 3.7.11 / 2.58.1 |
| @tanstack/react-query | ^5 (wagmi peer) |
| tsx | 4.23.15 |

Installed with npm workspaces from the root: one `package-lock.json`, hoisted `node_modules`.
No pnpm/bun/Turborepo: three services and one app do not justify a monorepo tool.

## 4. Verified Uniswap v4 interfaces

Inspected in the pinned sources, not from memory:

- `IHooks.beforeAddLiquidity(address sender, PoolKey calldata key, ModifyLiquidityParams calldata params, bytes calldata hookData)`; `beforeRemoveLiquidity` identical. After-callbacks additionally take `BalanceDelta delta, BalanceDelta feesAccrued` and return `(bytes4, BalanceDelta)`.
- `ModifyLiquidityParams { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }` (`v4-core/src/types/PoolOperation.sol`).
- `Hooks.Permissions` is a 14-boolean struct; `beforeAddLiquidity` = bit 11, `beforeRemoveLiquidity` = bit 9. Permissions are fixed by the hook address bits, hence mined via `HookMiner` before pool creation.
- `PositionManager.modifyLiquidities(bytes calldata unlockData, uint256 deadline)`; `nextTokenId()`, `getPositionLiquidity(uint256)`.
- Action constants (`v4-periphery/src/libraries/Actions.sol`): `DECREASE_LIQUIDITY 0x01`, `MINT_POSITION 0x02`, `BURN_POSITION 0x03`, `SETTLE_PAIR 0x0d`, `TAKE_PAIR 0x11`, `CLOSE_CURRENCY 0x12`. `INCREASE_LIQUIDITY_FROM_DELTAS` / `MINT_POSITION_FROM_DELTAS` are marked **deprecated and sandwich-vulnerable** — do not use them.
- Action payloads are ABI-encoded, not Solidity structs: mint `(PoolKey, int24 tickLower, int24 tickUpper, uint256 liquidity, uint128 amount0Max, uint128 amount1Max, address owner, bytes hookData)`, decrease `(uint256 tokenId, uint256 liquidity, uint128 amount0Min, uint128 amount1Min, bytes hookData)`.
- `StateView` (`v4-periphery/src/lens/StateView.sol`): `getSlot0(PoolId) → (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)`, `getLiquidity`, `getPositionInfo`, `getTickInfo`. PositionManager and StateView both expose `poolManager()`.

## 5. Target chain

**Base Sepolia, chain ID 84532.** Addresses taken from the official Uniswap deployments page and
then verified against the live chain (bytecode present, `poolManager()` cross-checks):

| Contract | Address | Verification |
| --- | --- | --- |
| PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` | 24,009 bytes deployed |
| PositionManager | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` | 23,877 bytes; `poolManager()` → PoolManager above |
| StateView | `0x571291b572ed32ce6751a2cb2486ebee8defb9b4` | 3,531 bytes; `poolManager()` → PoolManager above |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | canonical; the PositionManager pulls through it |

Re-verified on 2026-11-21: both `PositionManager.poolManager()` and `StateView.poolManager()`
return `0x05E7…3408`, and the Permit2 and Universal Router addresses resolve to deployed code.

Alternatives recorded for fallback: Unichain Sepolia (1301) and Ethereum Sepolia (11155111), both
with official deployments. Base Sepolia wins on RPC reliability, faucet availability, explorer
verification and wallet support — not on faucet alone. A public deployment is optional per the
Hookathon rules; local Anvil remains the primary demo environment.

## 6. Architecture decisions

1. **Hook is a guardrail, not a scheduler.** `RebalanceXHook` implements only `beforeAddLiquidity`
   and `beforeRemoveLiquidity` (bits 11 and 9). Monitoring and transaction initiation belong to the
   keeper agents; the hook validates that a liquidity change belongs to a registered vault with an
   active execution context.
2. **One vault per mandate, vault owns the NFT.** Keepers never hold LP principal. The LP's first
   range is minted through the official `PositionManager.modifyLiquidities()` path after the vault
   checks the range against the mandate's static rules, and the vault records the returned token id
   and ticks while unused deposit stays in custody. Position changes route through the coordinator →
   vault → `PositionManager.modifyLiquidities()`. Exit must work without keeper cooperation. `PositionVaultFactory` is the authoritative registry (one vault per
   globally unique mandate id, owner-scoped lookups), and the vault exposes a short-lived execution
   context that the factory hands to the hook, so only the legs the vault is actually submitting are
   ever authorized. Details: [vault-design.md](vault-design.md).
3. **Contract modules:** `PositionVaultFactory`, `PositionVault`, `MandateRegistry`,
   `KeeperRegistry`, `RebalanceCoordinator`, `RewardEscrow`, `RebalanceXHook`. Kept as separate
   files under `src/` with explicit responsibilities; no inheritance cleverness until tests demand it.
   `MandateRegistry` is the LP rulebook: one mandate per vault, version bumped on every material
   update, and views (`isRangeAllowed`, `isVersionCurrent`, `canOpenRound`, `isCooldownActive`) that
   the coordinator must recheck in-transaction. Details: [mandate-design.md](mandate-design.md).
   `KeeperRegistry` custodies stake with an available/locked split, enforces a withdrawal cooldown,
   and lets only protocol operators write execution, expiry and reward counters — no subjective
   slashing. Details: [keeper-design.md](keeper-design.md).
   `RebalanceCoordinator` owns the round state machine (OPEN → SELECTED → EXECUTED, plus EXPIRED,
   CANCELLED, FAILED), hard-filters proposals, scores them with fixed integer weights, and is the only
   caller of a vault's `executeRebalance`. Details: [coordinator-design.md](coordinator-design.md); the
   score formula and its bounds: [scoring.md](scoring.md).
   `RewardEscrow` custodies one reward token per deployment with a balance per mandate: the LP funds it
   to the mandate's reward cap before a round opens, the coordinator pays the selected keeper once per
   round after a successful execution, and the LP reclaims the remainder after closing the mandate.
   Failed, expired and cancelled rounds pay nothing. Details: [escrow-design.md](escrow-design.md).
   The scoring and liquidity math live in linked libraries (`ScoringLib`, `LiquidityMathLib`) so the
   coordinator stays within the EIP-170 size limit (23,425 bytes, 1,151 bytes of headroom).
4. **Hook authorization is delegated, not stored.** The hook is stateless: it verifies the
   PoolManager caller and the PositionManager sender, then asks `IRebalanceXAuthorization` whether
   this exact operation (vault, pool, execution id, ticks, delta) is authorized. Mandate rules and
   execution windows stay with the vault/registry. Details: [hook-design.md](hook-design.md).
   Authorization reaches the hook through 96 bytes of `hookData`: `(vault, executionId, action)`.
   Permissions are the hard-to-change part, so they are locked in now.
5. **Single root `.env`, no nested env files.** Loading paths:
   - frontend: `next.config.mjs` calls `process.loadEnvFile("../.env")` before compilation, so
     `NEXT_PUBLIC_*` values are inlined and secrets stay out of the bundle.
   - backend services and keepers: `node --env-file-if-exists=../../.env` in their npm scripts.
   - Foundry and ad-hoc commands: `node run.mjs <cmd>`, which loads the same file first.
   - `.env` is gitignored; `.env.example` documents every key; no key is required twice.
6. **Indexer/API are a read cache, never an authority.** Health probe only for now; every
   eligibility and execution decision re-reads chain state in the transaction.
7. **Three keeper processes, three distinct keys**, one shared codebase. Strategies are
   configuration (tight / balanced / wide), not three codebases.
8. **TypeScript everywhere outside Solidity.** No Python, no second toolchain.

## 7. Implementation risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Atomic migration may not be expressible in one `modifyLiquidities()` call for the pinned periphery | Funds stranded between decrease and mint | Prove the action sequence in a Foundry integration test first; fall back to an explicit two-stage state machine with overlapping-execution lock |
| Hook address must be mined to match permission bits before pool creation | Cannot retro-fit a hook into a live pool | `HookMiner` with flags `1<<11 | 1<<9`; mine and test in phase 1 |
| `via_ir = false` may hit stack-too-deep in coordinator/scoring code | Build failures late | `profile.ci` and per-contract profiles; test compile in CI early |
| Deprecated delta-based actions are tempting shortcuts | Sandwich-vulnerable mint/decrease | Use `MINT_POSITION` / `DECREASE_LIQUIDITY` with explicit min/max amounts; documented in §4 |
| Pool/pool-key must exist with the hook from initialization | Demo cannot attach hook later | Deploy hook → initialize pool → seed liquidity, in that order, scripted |
| Keeper keys in a plain `.env` | Key leakage, accidental mainnet use | Local-only keys, `.env` ignored, no `NEXT_PUBLIC_` prefix, no mainnet RPC configured |
| Testnet drift (pool state, faucet limits, RPC rate limits) | Demo breaks live | Anvil-first demo; Base Sepolia as secondary; record block numbers |
| Big-bang feature build under a short deadline | Nothing demoable | Phased: contracts+tests → keeper → UI → indexer; each phase verified |
| Frontend on brand-new majors (Next 16, Tailwind 4, wagmi 3) | Unknown API edges | Only scaffold wired so far; pin exact versions and keep the wallet layer until after contracts |
| No audit; custody-bearing vault | Real loss if misused | Explicit "hackathon MVP, not audited" copy in README and UI; testnet only |

## 8. Next phases

1. **Contracts:** done — hook with a mined `0xA00` address,
   `PositionVaultFactory` + `PositionVault`, `MandateRegistry`, `KeeperRegistry`, and
   `RebalanceCoordinator` with deterministic scoring and a full round state machine, all tested
   through a real local PoolManager/PositionManager (mint → propose → select → rebalance → exit).
2. **Keepers:** three strategy agents polling `StateView`, proposing, executing selected rounds.
3. **Frontend:** wallet connect, LP dashboard, mandate creation, proposal comparison, keeper view —
   built on the tokens already in `globals.css`.
4. **Indexer/API:** event indexing and read models, explicitly rebuildable from chain.
5. **Docs and submission:** `docs/deployment.md`, hook design, scoring spec, security notes, README
   judging artifact, demo video.

## 9. Engineering policy

`assets/agent.txt` is adopted: remove dead code before refactors, keep folders and file names
purposeful, phase multi-file work, verify with the project type-checker and Foundry tests before
claiming completion, re-read files before editing, and never commit on the agent's behalf.

Verification commands used for this phase:

```bash
forge build --root backend/contracts        # compiles against pinned v4-core
forge test  --root backend/contracts        # 175 tests: hook, vault, mandate, keeper, coordinator
npm run typecheck --workspaces --if-present # api, indexer, keepers, web
npm run api                                 # GET /api/health → chainId 84532
npm run indexer                             # RPC chain id must match CHAIN_ID
npm run keepers                             # reports configured keeper keys
npm run web                                 # Next dev on :3000
```

## 10. Integrated runtime (release, 2026-11-21)

The release candidate is one chain, one deployment manifest and five processes. Nothing in the
system holds a private copy of protocol state except the indexer, which is derived and rebuildable.

| Component | Talks to | Direction |
| --- | --- | --- |
| Next.js frontend (`:3000`) | contracts via wagmi/viem through `NEXT_PUBLIC_RPC_URL`; read API via `NEXT_PUBLIC_API_URL` | reads + user-signed writes |
| Dev signer route (`/api/local-wallet`) | local node only | signs demo transactions when the local wallet flag is on |
| Indexer | `PoolManager`, `PositionVaultFactory`, `MandateRegistry`, `KeeperRegistry`, `RebalanceCoordinator`, `RewardEscrow`, plus every vault discovered from `VaultCreated` | `eth_getLogs` polling, writes `.data/indexer-state.json` |
| Read API (`:4000`) | indexer snapshot file | read-only HTTP views |
| Keeper agents | `MandateRegistry`, `RebalanceCoordinator`, `StateView`, `KeeperRegistry` | discovery + writes |
| Foundry scripts | deployment manifest | deploy + seed + price moves |

The hook and `PositionManager` are deliberately not indexed: their authoritative effects
(`LiquidityModificationAuthorized`, NFT id changes) are already reflected in vault state and are
checked live on chain by the UI, so the indexer would duplicate state with a second source of truth.
The LP dashboard reads `vault.positionTokenId`, `currentTickLower/Upper` and the PositionManager's
`ownerOf` directly.

Local addresses for this run:

| Contract | Address |
| --- | --- |
| PoolManager | `0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9` |
| PositionManager | `0x5FC8d32690cc91D4c39d9d3abcBD16989F875707` |
| StateView | `0x0165878A594ca255338adfa4d48449f69242Eb8F` |
| RebalanceXHook | `0x9bbA5B5E44092281366181c7EC87737e32e1ca00` |
| PositionVaultFactory | `0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6` |
| MandateRegistry | `0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0` |
| RewardEscrow | `0x9A676e781A523b5d0C0e43731313A708CB607508` |
| KeeperRegistry | `0x0B306BF915C4d645ff596e518fAf3F9669b97016` |
| RebalanceCoordinator | `0x959922bE3CAee4b8Cd9a407cc3ac1C251C2007B1` |
| PositionVault | `0x94099942864EA81cCF197E9D71ac53310b1468D8` |

Integration checks for the release:

| Check | Result |
| --- | --- |
| Frontend reads/writes | all configured addresses present in the browser env; every write path has a wallet-signed fallback when the dev signer is off |
| Indexer | `/api/health` → `ok`, chain 84532, lag 0; at the time of the round-17 check: 1 pool, 2 mandates, 16 rounds, 35 proposals, 4 keepers, 3 executions, 3 payouts (the keeper agents keep proposing, so these counts grow) |
| Keepers | three wallets discovered the mandate, proposed in the same round, and one executed (round 17) |
| Addresses and wiring | every configured cross-reference read back; no mismatch (`smart-contracts.md` §4) |
| ABIs | 102 used signatures, 0 missing against compiled artifacts |
| Pool | pool id recomputed from the pool key equals the deployed id |
| Tests | 221 Foundry tests pass; `tsc --noEmit` and `next build` clean |

Testnet status: the official Base Sepolia v4 addresses were re-verified on chain, and RebalanceX is
deployed there twice — the V1 stack on 2026-11-22 (`deployments/base-sepolia.json`) and the V2
portfolio stack on 2026-11-30 (`deployments/base-sepolia-v2.json`, with a full LP/keeper run recorded
in [deployment.md](deployment.md) §12). The V1 testnet deployment is unseeded; the V2 one is seeded
with two testnet MockERC20s and two demo keepers. The local run remains the primary evidence base.

V2 adds a parallel component set (`PortfolioFactory`, `PortfolioVault`, `PortfolioMandateRegistry`,
`PortfolioCoordinator`, `PortfolioRewardEscrow`, `PortfolioAuthorizationRegistry`,
`PortfolioExecutionModule`) next to the V1 contracts rather than modifying them. Its data flow is
documented in [portfolio-design.md](portfolio-design.md), the round/execution path in
[portfolio-coordinator.md](portfolio-coordinator.md), and the requirement mapping in
[v2-acceptance.md](v2-acceptance.md).
