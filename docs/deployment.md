# Deployment and environment runbook

Foundry workspace: `backend/contracts`. Configuration: single root `.env` (never committed).

## 1. Prerequisites

| Tool | Version used | Notes |
| --- | --- | --- |
| Foundry | 1.5.1-stable | `forge`, `anvil`, `cast` |
| Node.js | 22.23.4 | `>=22.9` for `--env-file-if-exists` |
| npm | 10.9.9 | workspaces, single lockfile |

## 2. First run

```bash
npm install                 # workspace JS dependencies
npm run contracts:setup     # fetch the pinned Uniswap/forge dependencies into backend/contracts/lib
cp .env.example .env        # single env file for every process
npm run contracts:build
npm run contracts:test
```

`backend/contracts/lib/` is **not** committed: third-party sources are fetched on demand so the
repository contains RebalanceX code only — no submodules, no nested repositories. `npm run
contracts:setup` is the only supported way to populate it.

The script is idempotent: it checks marker files (`PoolManager.sol`, `PositionManager.sol`,
`Permit2.sol`, `src/Test.sol`) and returns immediately when the tree is already complete, otherwise it
clears `lib/` and reinstalls from the pins. The first run downloads roughly 90 MB and can take several
minutes on a slow connection. `backend/contracts/foundry.lock` records the installed revisions and is
committed.

## 3. Pinned dependencies

`v4-periphery` publishes no git tags or GitHub releases, and `v4-core@v4.0.0` predates periphery
1.0.4, so a tag pair cannot express compatibility. `v4-periphery/foundry.lock` pins the core revision
it was built against; that pair is what we use.

| Dependency | Revision | Package version |
| --- | --- | --- |
| `Uniswap/v4-core` | `59d3ecf53afa9264a16bba0e38f4c5d2231f80bc` | 1.0.2 |
| `Uniswap/v4-periphery` | `c6e4754dab11bd38c6f08ac51c3c868569e93d64` | 1.0.4 |
| `Uniswap/permit2` | `cc56ad0f3439c502c246fc5cfcc3db92bb8b7219` | — |
| `foundry-rs/forge-std` | `f3dae6e6ee381f25eb6a246f7da9b85c91a68219` | 1.17.0 |

Changing a pin means changing `contracts:setup` in the root `package.json`, deleting
`backend/contracts/lib`, and re-running setup. Record the change in this file.

## 4. Compiler and remappings

`backend/contracts/foundry.toml`:

| Setting | Value | Why |
| --- | --- | --- |
| `solc` | `0.8.26` | Same compiler as v4-core and v4-periphery |
| `evm_version` | `cancun` | Required by v4 (transient storage) |
| `optimizer` / `optimizer_runs` | on / `44444444` | Matches Uniswap's deployment profile |
| `via_ir` | `false` (default), `true` in `profile.ci` and with `--via-ir` | Fast local tests; IR available if a contract hits stack-too-deep |
| `compilation_restrictions` | `PositionManager` at 500 optimizer runs, `lib/**` always non-IR | Keeps the vendored dependencies at their upstream build settings and inside the 24 KB limit; `--via-ir` then applies to RebalanceX code only |
| `bytecode_hash` | `none` | Deterministic bytecode for address mining |
| `rpc_endpoints` | `${BASE_SEPOLIA_RPC_URL}`, `${UNICHAIN_SEPOLIA_RPC_URL}`, `${ETHEREUM_SEPOLIA_RPC_URL}` | Foundry interpolates these from the environment, which the launcher loads from the root `.env` |

`backend/contracts/remappings.txt`:

```
forge-std/=lib/forge-std/src/
v4-core/=lib/v4-core/
v4-periphery/=lib/v4-periphery/
permit2/=lib/permit2/
solmate/=lib/v4-core/lib/solmate/
openzeppelin-contracts/=lib/v4-core/lib/openzeppelin-contracts/
```

## 5. Environment loading

There is exactly one `.env`, at the repository root. No `.env` file may be created anywhere else.

| Consumer | How it loads the root file |
| --- | --- |
| Foundry / ad-hoc commands | `node run.mjs <command>` loads `.env` then execs |
| frontend (Next.js) | `frontend/next.config.mjs` calls `process.loadEnvFile("../.env")` |
| `backend/api`, `backend/indexer`, `backend/keepers` | `node --env-file-if-exists=../../.env` in each npm script |

Deployment commands therefore look like:

```bash
node run.mjs forge script backend/contracts/script/Deploy.s.sol \
  --root backend/contracts --rpc-url base_sepolia --broadcast
```

Scripts read secrets with `vm.envUint("DEPLOYER_PRIVATE_KEY")`; private keys are never passed on the
command line and never use the `NEXT_PUBLIC_` prefix.

## 6. Local chain

```bash
npm run anvil        # anvil --chain-id 84532 --block-time 2
```

Chain id 84532 matches `CHAIN_ID` in `.env`, so the indexer and API can point at the local chain
without editing configuration. Anvil's well-known development keys are public; import them into
`KEEPER_ALPHA_PRIVATE_KEY` / `KEEPER_BETA_PRIVATE_KEY` / `KEEPER_GAMMA_PRIVATE_KEY` only for local
runs. Never fund them on a public network.

Testing:

```bash
npm run contracts:test        # forge test
npm run contracts:test:ir     # forge test --via-ir, mirrors the `ci` profile
npm run contracts:fmt         # forge fmt
```

CI can also set `FOUNDRY_PROFILE=ci` (the profile defined in `foundry.toml`) instead of passing
`--via-ir`.

## 7. Target network

Base Sepolia, chain id 84532. Addresses from the official Uniswap deployment list, verified on-chain
(bytecode present, `poolManager()` cross-checked):

| Contract | Address |
| --- | --- |
| PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| PositionManager | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` |
| StateView | `0x571291b572ed32ce6751a2cb2486ebee8defb9b4` |

Fallbacks: Unichain Sepolia (1301) and Ethereum Sepolia (11155111), both officially deployed.

## 8. Deployment order (contract phase)

1. Deploy `RebalanceXHook` with `HookMiner`-mined address (flags `1 << 11 | 1 << 9`), verify
   `getHookPermissions()` matches the mined bits.
2. Deploy registries, the vault factory and the reward escrow, then the coordinator with
   `(mandateRegistry, keeperRegistry, rewardEscrow, poolManager)` — the escrow address is a constructor
   argument, so it must exist first. The escrow takes the reward token and the mandate registry.
   The coordinator and escrow are linked against `ScoringLib` and `LiquidityMathLib`, which the
   deployment artefact records; deploy those libraries first or let the toolchain link them.
3. Initialize the pool with the hook in its `PoolKey` (a hook cannot be attached later).
4. Seed test tokens and liquidity.
5. Record every address, chain id, deployer and transaction hash in `.env` and the README.

## 9. Attribution

The workspace follows the official Uniswap hook starter patterns and does not copy unrelated code:

- `getHookPermissions()` returning `Hooks.Permissions`, an immutable PoolManager reference, and the
  "reject callers that are not the PoolManager" guard follow the Uniswap Foundation
  [`v4-template`](https://github.com/uniswapfoundation/v4-template) and Uniswap v4 docs.
- Hook permission bits and callback signatures come from the pinned `v4-core` sources.
- Position action encoding follows the pinned `v4-periphery` `Actions`/`CalldataDecoder`.
- Test scaffolding uses [`forge-std`](https://github.com/foundry-rs/forge-std) (`Test`, `vm`).

`frontend/design/template.html` is a third-party UI reference kept unchanged; only its visual tokens
were reimplemented in `frontend/app/globals.css`.

## 10. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Source "v4-core/..." not found` | `backend/contracts/lib` missing (it is gitignored) | `npm run contracts:setup` |
| `stack too deep` | optimistic non-IR compile | build/test with `--via-ir`, or set `FOUNDRY_PROFILE=ci` |
| `HookAddressNotValid` | hook deployed at an address whose bits do not match `getHookPermissions()` | mine the address again with `HookMiner` |
| `--env-file-if-exists` unknown flag | Node < 22.9 | upgrade Node |
| RPC env blank in `forge` | invoked directly instead of via `run.mjs` | use `node run.mjs forge ...` |
