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

## 11. Local deployment record (2026-11-21)

Chain id **84532** (Anvil), manifest `backend/contracts/deployments/local.json`, deploy block 8.
`npm run local:deploy` is idempotent from a clean chain; re-running on a dirty chain refuses to
overwrite existing manifests.

| Contract | Address |
| --- | --- |
| PoolManager | `0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9` |
| PositionManager | `0x5FC8d32690cc91D4c39d9d3abcBD16989F875707` |
| StateView | `0x0165878A594ca255338adfa4d48449f69242Eb8F` |
| Permit2 (installed bytecode) | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| RebalanceXHook | `0x9bbA5B5E44092281366181c7EC87737e32e1ca00` |
| PositionVaultFactory | `0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6` |
| MandateRegistry | `0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0` |
| RewardEscrow | `0x9A676e781A523b5d0C0e43731313A708CB607508` |
| KeeperRegistry | `0x0B306BF915C4d645ff596e518fAf3F9669b97016` |
| RebalanceCoordinator | `0x959922bE3CAee4b8Cd9a407cc3ac1C251C2007B1` |
| PositionVault | `0x94099942864EA81cCF197E9D71ac53310b1468D8` |
| RXA (token0, reward/bond) | `0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0` |
| RXB (token1) | `0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9` |
| PoolSwapTest | `0xa513E6E4b8f2a923D98304ec87F64353C4D5C853` |

Transaction evidence:

| Step | Transaction |
| --- | --- |
| Hook CREATE2 | `0x89c7ce1ab07da482bb034e580f02518f828b42eeeecda3192d89af04cb6c94bc` |
| Pool initialize | `0x6a8a31eb51f07050e94f94d3976648741628ad1910985866955fb84137ba73eb` |
| Vault create | `0xe58e91faf6f3c9e916cc53a3d30f26146104f2607419a778c9e1b4af9e360484` |
| Deposit | `0x9c8a2659dd4f2a51877da33cd1fe8be500d89053bc33076cd0843cced0db6e7c` |
| Mandate create | `0x00d040feceeebb9ba8721a17500e7eee9bd99096a70859be2f605c0afcd1102f` |
| Initial position mint | `0xd1f3d2a6aef30be79e17c299fe1b5f6ff95fca1999673789ab07232132dbbb17` |
| Escrow funding | `0xa6f1c8e30b05c1212a45f515fbf4b2e09bc9d247a2157b580a211449c58357d5` |
| Keeper registrations | `0x1e1335b3…8e4d`, `0x961fcd9e…84ad`, `0x4ebda13a…4fb5` |

Broadcast artefacts: `backend/contracts/broadcast/DeployLocal.s.sol/84532/run-latest.json`
(46 transactions).

## 12. Base Sepolia deployment (2026-11-22)

Deployed with `npm run deploy:base-sepolia` (script `script/DeployBaseSepolia.s.sol`, runner
`scripts/deploy-base-sepolia.mjs`). Chain id **84532**, deployment block **62,096,984**, total cost
≈ 0.00011 ETH. Manifest: `backend/contracts/deployments/base-sepolia.json`; broadcast:
`backend/contracts/broadcast/DeployBaseSepolia.s.sol/84532/run-latest.json`.

This path uses the **official** Uniswap v4 deployment and canonical assets. It does not deploy
MockERC20 tokens and does not install Permit2 (both are already live on Base Sepolia).

| Contract | Address |
| --- | --- |
| PoolManager (official) | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| PositionManager (official) | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` |
| StateView (official) | `0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4` |
| Permit2 (canonical) | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| PositionVaultFactory | `0x83c0d423c623F676770D0539acC69e49A2a64ab9` |
| RebalanceXHook | `0xC117fb153dA570Abce61dd01C60F662FDfD90A00` |
| MandateRegistry | `0x69d998618c7AEA1224C4bc5898519613c86EE42d` |
| RewardEscrow | `0x8dCf0b82b61fa6A2D9CDDFb5efC8603367367427` |
| KeeperRegistry | `0x05bc92B1d0ed23f33b93E298152Ac75E5EEC2139` |
| RebalanceCoordinator | `0x1a784a5d71cC3f237900E8264D11B6534113E16A` |
| LiquidityMathLib (linked) | `0x69Cf560Fa0051880Cd519d72EE23d5e83aF295BD` |
| ScoringLib (linked) | `0x228e802E3699262AFFef4a0C5Dd9436c2d0C449b` |
| USDC (token0) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| WETH (token1, reward + bond) | `0x4200000000000000000000000000000000000006` |
| Pool id (USDC/WETH 0.30 %, hook) | `0x8ca5caf1f9a8ae8973db2c230e055afe8f34d778d04de717d38795303b9c8057` |

Transactions:

| Step | Transaction |
| --- | --- |
| LiquidityMathLib | `0xa75b15985b3753b63f3928d282c732c6a9ddb8f385a50d3acb5559c82df3ea18` |
| ScoringLib | `0x50abde87ce0215326a7664281583ed55ed4e0e1175b71f04a492e91162c348f7` |
| Factory | `0x9bfa24e4499f666c386b653d7dd70a87d797e07dc162a37d9fd0451f07b892bf` |
| Hook (CREATE2, mined) | `0xf58e3e2d86acf0ec2447d7d8ea277a6a99b7874177daafd1a4d847aa6f57cb51` |
| `factory.setHook` | `0xf0866cae58d11345492ad7fa2ae5ca98bec6f6197d5dfca93b21e8cc1b9f6289` |
| `factory.setPoolSupport` | `0x4eb603c82dffbcd698d0f7fb714a0165926b2c08f17ae7e0b779a66ae9bdd3bb` |
| MandateRegistry | `0x5ac3f203fb99eb1266b2ea113de3e20f6016fdb8b4e18264695ffc5c30ed62d8` |
| `factory.setMandateRegistry` | `0x9dc56ebf2ab79c5bb99e5d90dd4c479b48fef447234b78578e04927e38a31d5b` |
| RewardEscrow | `0x0d052b3188eac484f8fee0904421eecf2d4e47ceaa1ccedd8cb9574415539ac5` |
| KeeperRegistry | `0x8da2fcfae3cf79721bf2edf33f4297f4de40a21505dd50f018fcda39d8acdf7f` |
| RebalanceCoordinator | `0x479334452663d91f621ed86655cdabad5c6a346d24995be4228c9921b4768863` |
| `keeperRegistry.setOperator(coordinator)` | `0x1f7dd235d3701c4aad6f3c46b10f851242fdb84f381f2da7007fb366822b9b80` |
| `coordinator.setExecutionWindow(1800)` | `0xb365591c04ac907e5a47f351c7634627d0478e3f60aec992ec27c5b655d5eb29` |
| Pool `initialize` (USDC/WETH, hook) | `0xd02718f99eb28107ddbce9fc6dd8855e9a7aa71de4907affe361c7b0f481128d` |

Onchain verification after broadcast:

| Check | Result |
| --- | --- |
| Hook code + permission bits | code present; `0xC117…0A00 & 0x3fff = 0xa00` (beforeAdd + beforeRemove) |
| `factory.poolManager()` / `hook()` / `hook.AUTHORIZATION()` | official PoolManager / deployed hook / deployed factory |
| `coordinator.REWARD_ESCROW()` / `KEEPER_REGISTRY()` | escrow / keeper registry above |
| `factory.isSupportedPool(poolId)` | `true` |
| `StateView.getSlot0(poolId)` | sqrtPrice `1.4437e36`, tick `334380`, lpFee `3000` (1 WETH ≈ 3,000 USDC) |
| `escrow.rewardToken()`, `keeperRegistry.stakeToken()` | WETH `0x4200…0006` |
| `coordinator.executionWindow()` | `1800` seconds |
| `keeperRegistry.minStake()` | `0.01` WETH (`1e16`) |
| `factory.vaultCount()` | `0` (unseeded; see below) |

### Seeding status

`seeded: false`. The deployer holds no Base Sepolia USDC (and only 0.1 ETH), so no LP position,
mandate, escrow funding or keeper registration was created: adding a position requires both pool
currencies, and keeper registration requires WETH. This is deliberate — the deployment is the real
protocol against the real v4 deployment, not a fabricated demo with mock tokens. LP onboarding is a
user-funded step: wrap ETH for WETH, acquire test USDC, then create a vault and mandate through the
frontend or the same contract calls used in §11.

Note that Base Sepolia and the local Anvil demo share chain id 84532, so `broadcast/` keeps the two
runs separate by script name (`DeployLocal.s.sol/84532` vs `DeployBaseSepolia.s.sol/84532`), not by
chain id. To deploy, follow §8 and note two differences from local:
Permit2 is already deployed (skip the `anvil_setCode` step) and the demo `MockERC20` tokens should be
replaced with neutral test tokens (see `code-provenance.md` §2 for the AGPL note).
