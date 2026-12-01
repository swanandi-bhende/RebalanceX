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
| `via_ir` | `true` (default and `profile.ci`); `lib/**` stays non-IR | Keeps `PortfolioVault` under EIP-170; dependencies keep upstream settings |
| `compilation_restrictions` | `PositionManager` at 500 optimizer runs, `lib/**` always non-IR | Keeps the vendored dependencies at their upstream build settings and inside the 24 KB limit; IR applies to RebalanceX code only |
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

## 12. V2 portfolio deployment on Base Sepolia (2026-11-30)

This section is the reproducible record of the first public-network deployment of the V2 portfolio
system and the end-to-end run against it. Everything below is verifiable on Base Sepolia
(chain id `84532`) through Blockscout; nothing was faked with `anvil_setCode` or a local fork.

### 12.1 Dependencies re-checked before deployment

Base Sepolia's official Uniswap v4 deployment was re-read from
`developers.uniswap.org/docs/protocols/v4/deployments`, then each address was confirmed on chain
(code present, and the contract's own getter agrees with the address we pass on):

| Dependency | Address | Onchain check |
| --- | --- | --- |
| PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` | code; accepted by every `initialize` call |
| PositionManager | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` | code; `poolManager()` = PoolManager above |
| StateView | `0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4` | code; `poolManager()` = PoolManager above |
| Permit2 (canonical) | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | code |

The pinned `v4-core`/`v4-periphery` pair (`backend/contracts/foundry.lock`) is the one the contracts
are compiled and tested against; the deployment script imports `StateView` and `HookMiner` from that
pinned periphery, so the lens address is only used as an external call target, never as linked code.
No Anvil address is used anywhere in the Base Sepolia script.

### 12.2 Token pair (testnet-only)

The deployer holds no Circle USDC and no WETH on Base Sepolia, and both currencies are required to
mint a position. The script therefore deploys two 18-decimal `MockERC20`s and uses them as the shared
pair. **These are not official assets**; they exist only so the V2 flow can be exercised end to end.

| Role | Address | Symbol |
| --- | --- | --- |
| token0 | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` | RXUSD |
| token1 | `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` | RXETH |

### 12.3 Deployed contracts

Manifest: `backend/contracts/deployments/base-sepolia-v2.json` (written by the script itself).
Explorer links are `https://base-sepolia.blockscout.com/address/<address>`.

| Contract | Address | Blockscout verification |
| --- | --- | --- |
| PortfolioAuthorizationRegistry | `0x39590C1F8fC9e9B956795D98B686f3a78B1F6689` | verified |
| PositionVaultFactory | `0x2098088CAbD2A85eA8d3d3390366Ef44050b9a34` | verified |
| PortfolioFactory | `0xDBd072957b04Affe64e1Cd60D0Ffe6DE1E788df1` | verified |
| RebalanceXHook (CREATE2, mined) | `0x60dCB92eD6080Ab469b3BCc439550345026D8a00` | verified |
| PortfolioMandateRegistry | `0x402634a002405f8aCbA024fCF9bFBb33C92abDBb` | verified |
| PortfolioRewardEscrow | `0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83` | verified (`is_verified: true`, `is_partially_verified: true`) |
| KeeperRegistry | `0xB0eeBD8004Fe3870E9C8846E4e989255399Cdfa2` | verified 2026-12-01 (`is_verified: true`, `is_partially_verified: true`) |
| PortfolioCoordinator | `0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6` | verified 2026-12-01, linked to `PortfolioScoringLib` `0x75727d9e…1f93d` |
| RXUSD (MockERC20) | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` | verified 2026-12-01 |
| RXETH (MockERC20) | `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` | not verified — see below |

Rechecked on 2026-12-01 against chain id 84532. Every manifest address still has bytecode. The hook
mask is `0xa00` and `getHookPermissions()` enables only `beforeAddLiquidity` and
`beforeRemoveLiquidity`. Both pools are supported and enabled at tick 0. PositionManager and
StateView still report the official PoolManager. Coordinator, mandate registry, escrow, factory and
hook immutables match the manifest. The vault implementation is 24,475 bytes and its execution
module is 8,595 bytes. Both recorded portfolios are `Closed`, rounds are idle, and round 12 is
`Executed` with proposal 24 selected. Escrow for those portfolios still holds `0.9e18` RXUSD; refund
is a separate owner call after the mandate is closed and was not part of the recorded exit.

The earlier `Fail - Unable to verify` results used via-IR and 44,444,444 optimizer runs. That is the
default Foundry profile, and it does **not** match these four bytecodes. KeeperRegistry's deployed
code matches solc 0.8.26, Cancun, optimizer 500, `viaIR: false`, `bytecodeHash: none`. The
coordinator matches that same pipeline once `PortfolioScoringLib` is linked. Submitting those
settings, without `--watch`, returned `OK` for KeeperRegistry, PortfolioCoordinator and RXUSD.
Blockscout still marks them `is_partially_verified: true`, which is also how it marks the contracts
that were already listed as verified.

RXETH was not accepted in this pass. The first submit returned `Too many requests` from Blockscout.
A later `forge verify-contract` attempt either hit that rate limit or reported `Local bytecode
doesn't match on-chain bytecode` when the `posm` compilation profile was selected. The matching
no-IR artifact then could not be selected because the cache contained both `default` and `posm`.
RXETH's runtime is 2,941 bytes, the same size as the verified RXUSD, but the bytes are not
identical, so RXUSD's verification does not cover it.

Hook address permission bits: `0x60dCB92e…8a00 & 0x3fff == 0xa00` (`BEFORE_ADD_LIQUIDITY_FLAG |
BEFORE_REMOVE_LIQUIDITY_FLAG`), mined against the canonical CREATE2 deployer `0x4e59…4956C` so Forge's
salted deployment lands on the mined address.

Pools (same pair, both with the hook):

| Pool | Fee / spacing | Pool id |
| --- | --- | --- |
| RXUSD/RXETH narrow | 500 / 10 | `0x838a256854cb095ae7c400a5739592e49432a0db7d17db43e575f624d4c8a0b4` |
| RXUSD/RXETH wide | 3000 / 60 | `0xb0af7d109558a7dddcbd10b53c27786a32759056b05c27e448d063377fc77581` |

Both were initialised at `sqrtPriceX96 = 79228162514264337593543950336` (1:1) and registered in the
authorization registry; the script's postflight re-reads `StateView.getSlot0` and requires a
non-zero price for each.

### 12.4 Deployment transactions

Script: `backend/contracts/script/DeployPortfolioV2.s.sol`, run with

```bash
cd backend/contracts
BASE_SEPOLIA_RPC_URL=... DEPLOYER_PRIVATE_KEY=... \
  forge script script/DeployPortfolioV2.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
```

| Step | Transaction |
| --- | --- |
| LiquidityMathLib | `0x8fd2cbfe80ecd7a533d95f3c0c56cdbe4090906c4b21b8567a637212b1f6be3e` |
| PortfolioScoringLib | `0x5e07b3716c3ea14bef963ccdcda968c8e1f3c761f9215e643f3648e3948f65f3` |
| PortfolioExecutionLib | `0xf02bfddcdde72ecbe2fa3b699ba21db0133b0d9e4a1f528aa725874d71be9069` |
| RXUSD deployment | `0x26207a8f5180696212ef1456048c65a8eaea0a7467bcdf59f853c9e3bb4ebe5d` |
| RXETH deployment | `0x424384b5a8d5addb35a239ca621f1708e132ccc48d97ae7eaec3f95113b082e7` |
| token mints (x2) | `0xce1a97eb…0841e`, `0x20553a63…b5d6d` |
| PortfolioAuthorizationRegistry | `0xeaa96a15df2a2d65a7c493011526679704273cdecbf08c10931f2dc108b48993` |
| PositionVaultFactory | `0xa50fdf38c6c56cf8eea18085436af6776f67f166674484ce9c9a0e374b9a1af6` |
| PortfolioFactory | `0x9c1e544c40e33f905d85447117de23c44d070735007fa5a8e7b7009d98bef6dd` |
| `authorization.setFactory` | `0xe90e0b22043b618e184d99ca418b1c6dfe577d2e166457f417d58f61b8ac4fed` |
| RebalanceXHook (CREATE2) | `0xa42c886c8b4be2324c8f495ec580122d96834632322cd036860ec3e22ef65733` |
| `authorization.setHook` | `0xd18114e9073e80a8853d45bff079892fb2008566e14c6e26353930a913349f3c` |
| pool 500 `initialize` | `0x1377231a93754beb7ca9bec9e34bbc8c813134665fdedae8e833cb305586d815` |
| pool 3000 `initialize` | `0x635be319b58dbb809bcb905950c9166fa8b1cf96ac8e906e6c5f9be68ddc6e59` |
| `registerPool` (x2) | `0x9b26265a…503eb`, `0xbc80b344…ab1eb` |
| PortfolioMandateRegistry | `0x18d3cb984725f824e5b0635e3dfc9db0a1912ceef48d3a2999efcbe1c0074e20` |
| PortfolioRewardEscrow | `0x77a593e93ff470c314af6ec35ac206e9331e4d8f2618888286a8fc6aff8fd031` |
| KeeperRegistry | `0x8f85f070cedecb69121502b0fad1a14280513ec37afc6d32bdececdace67f0f4` |
| PortfolioCoordinator | `0x6059f09147acbf6b6b2ea3e4267908fad517eb0a6a06a19592562eb81f259497` |
| `keepers.setOperator(coordinator)` | `0x386c6dc55a1d1636aa45e48471df3a1b173b7545aa57885549d098e06c30285a` |

The script refuses to broadcast unless chain id is 84532, all four official addresses have code,
PositionManager and StateView report the same PoolManager, and (after deployment) every new
contract has code, the hook permission bits are exact, both pools are enabled and initialised, and
the registry's `factory()`, `hook()` and `positionManager()` links match.

### 12.5 End-to-end run

Driver: `backend/contracts/script/E2EPortfolioV2.s.sol`, split into phases because Forge's broadcast
pre-simulation replays each segment without waiting, so a single run cannot both submit proposals and
wait out the onchain proposal window. State (portfolio, vault, round, proposal ids) is passed between
phases through `backend/contracts/deployments/base-sepolia-v2-e2e.json`.

```bash
cd backend/contracts
export BASE_SEPOLIA_RPC_URL=... DEPLOYER_PRIVATE_KEY=... KEEPER_ALPHA_PRIVATE_KEY=... KEEPER_BETA_PRIVATE_KEY=...
for phase in "run()" "propose()"; do
  forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "$phase" --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
  [ "$phase" = "propose()" ] && sleep 330
done
for phase in "select()" "execute()" "exit()"; do
  forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "$phase" --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
done
```

Actors: LP/deployer `0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46`, keeper Alpha
`0x1ddD3B4B0CAa2fD0A436B976aac8a7DFb719E4d4`, keeper Beta `0x36Dc780DA078Ab4b8C5923bEd34eF4546DCb8ce6`.
Portfolio `0x2434baa5f6ca920698babd8285cae6ecee8a27082b3cd377cf8a0237ce8e61a0`, vault
`0xdC4faDDfE8d14a0b9B1Cd9deF1Cad59373d965DC` (owned by the LP).

| Step | Transaction | Result |
| --- | --- | --- |
| fund keepers + create portfolio | `0xf3d2e7577474a069cd21049eb2fec622c62a3eec3695a816c60d36df61a14d6e` | vault + portfolio id |
| deposit RXUSD / RXETH | `0xa161e02f…2b6fe`, `0x1716c1c4…d02f1` | 100e18 each |
| `addPositions` (2 pools) | `0x3403ec03d39066c9435a9926bc5e2103e056480e937ccd47ff241030a5a80a25` | 2 positions, 1e18 liquidity each |
| `createMandate` | `0xc09b49103c911800d520ed5e983db55dda29dc0bde767bf298112b730ab3f126` | v1 mandate |
| escrow deposit (1e18) | `0xa3db965b2c6e4f2817acf82dc6cdf530547821d2fa31ed696344d7995bb7151f` | reward budget |
| keeper registrations | `0xe17f2716…e4cf0d`, `0x989c822a…50b1476` | Alpha, Beta eligible |
| round 3 plans | `0x053148f0…`, `0x155248c6…`, `0x61e17010…` | invalid plan rejected, valid plans accepted |
| round 3 expiry | `0x41258cb1c8ef64e57b09687656dc5af7fbb484e4a223c6e0496bc059f96306a1` | execution window missed, `expireRound` |
| round 4 mandate refresh | `0x0a175bff8853845eea3920245e3b5f40fc536eb842b1097844fb9c8f1718b09a` | fresh windows |
| round 4 open | `0x1593ab3f454a376a7f3249703a89fa905db4f2598d1a5cf4ef7b4d5501231210` | round 4 |
| invalid plan (wrong portfolio id) | `0x7cd159d8bc1fb1d71a96c56f4e49fd8ed85ffbef3cd453888a9b910f0c6b0790` | rejected with `PORTFOLIO_ID_MISMATCH` (`0xa257c8ef`); proposal id 10 stored as `Rejected` |
| keeper B valid (wide range, 2x reward) | `0xda316293b0442788c5e061083f7907f615f1e0e41e6ef1f155842d0aca7834c6` | proposal 11 |
| keeper A valid (narrow range, 1x reward) | `0xfddcfedeee960944e1683ec43f72143b7843668197306e3b6d0b3c4e16e22561` | proposal 12 |
| `finalizeRound(4)` | `0xded9920eab1cb7a70a27252ec24174978b6dca74a82477c9fb62c12545cec594` | selects proposal 12 (keeper A) |
| `executeRound(4)` by keeper A | `0xc67be30909e74b4487dcc1e8c583062524a05edc23db7be55ae68faebb9fba55` | both positions rebalanced to `[-600, 600]` |
| `pauseManagement` | `0x93913f0269e89af3aa8082a899cc72b9e9908b46fdfbf77635ab08d31c10345c` | status `Paused` → `Exiting` |
| `exitAll` | `0xc41e3758d6d17a426f601b2e165c3de4e7fbb334fb91e16a92e58f29ee6cc8fc` | positions burned, status `Closed` |

Onchain assertions after `execute()` (`_assertExecution` in the script, re-checked independently
after the run):

| Check | Observed value |
| --- | --- |
| round 4 status | `Executed` (3) |
| selected proposal | 12 (keeper A), keeper B's proposal 11 left `Submitted` |
| vault positions | 2, slots 0/1 on pool 500 / pool 3000 (unchanged pool identity) |
| position ranges after execution | `tickLower -600`, `tickUpper 600`, liquidity `1e18` on both |
| vault `activeRoundId` | 0 (lock released) |
| keeper A | `successfulExecutions = 1`, `totalRewardsEarned = 1e17`, `expiredCommitments = 1` (round 3) |
| keeper B | `successfulExecutions = 0`, `totalRewardsEarned = 0` |
| escrow remaining | `0.9e18` (1e18 funded − 0.1e18 paid, exactly once) |
| hook `LiquidityModificationAuthorized` in execute tx | 4 events: add on pool 500 + pool 3000, remove on pool 500 + pool 3000 |
| hook events in exit tx | 2 remove events (one per pool) |
| LP pause + exit | `pauseManagement` succeeded from `Active`; `exitAll` burned both positions and closed the portfolio |

The reward and reputation update only on the successful execution: both keepers submitted plans in
round 4, only the selected keeper's counts moved, and only after `executeRound` completed. Round 3's
expiry is reflected as `expiredCommitments = 1` for keeper A without any reward or execution credit.

### 12.6 Known limitations of this run

- Rewards and stake use RXUSD (a mock), not WETH; the mechanics are real, the asset is not.
- Positions were minted out of range deliberately so the plan is required to move them; that is a
  test fixture, not a claim that in-range positions behave differently.
- Rounds 1–3 of the first E2E were consumed by debugging stale proposal deadlines (Forge replays
  broadcasts without honouring `vm.sleep`); only round 4 carries that run's result, and round 3 is the
  explicitly expired round used to assert the expiry path. Rounds 5–11 were consumed by the same class
  of bug and by an interrupted run; round 12 is the complete rehearsal recorded in §12.7.
- The four unverified contracts in §12.3 still need a Blockscout source upload (see the retry recipe in
  §13.6); their on-chain behaviour is verified, their explorer source is not.

### 12.7 Full rehearsal on the same deployment (2026-12-01)

A second complete run against the deployment above, with nothing redeployed: new portfolio, fresh
keeper wallets, same contracts and pools. Every phase exited 0.

| Role | Address / id |
| --- | --- |
| LP (deployer) | `0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46` |
| keeper Alpha (fresh) | `0x2832C4cc4d7D09D92cad52fb986eF777A9aCE72C` |
| keeper Beta (fresh) | `0x54E8B0812DaD1E8ee967D9Dfb6F0d9bB59a4b8c3` |
| portfolio | `0xde7be17bf31df71faf848f7c30024302509ff63bdec0ee6248eda5caa5d5b016` |
| vault (LP-owned) | `0xf9934df049c3d6DBBdE21b613d9D02D20BEECD66` |
| round / winner | round 12, proposal 24 (keeper Alpha) against 22 (rejected) and 23 (keeper Beta) |

| Step | Transaction | Result |
| --- | --- | --- |
| `run()`: create portfolio | `0xa771d17fab36d2332b104e921548b89fa85093774f08fab0dee8cf99f44ffad6` | vault `0xf9934df0…CD66` |
| `run()`: deposits + `addPositions` | `0x924cd121…1038`, `0x8af46791…5294`, `0xb0614604…345f` | 2 positions, 1e18 each, ticks `[1200, 2400]` |
| `run()`: `createMandate`, escrow `deposit` | `0xbc069c08…c556`, `0x77b3ae29…cf2` | 1e18 reward budget |
| `run()`: `openRound`, 2 × `register` | `0x89c5390e…b0f4`, `0x68840b2e…a259d`, `0xf36ac9cf…87c6` | round 10, both keepers eligible |
| `propose()`: `cancelRound(11)`, `updateMandate`, `openRound` | `0x7bf8ff14…ef3a`, `0xb20c57e1…cf59`, `0xfbef2d55…8aaf` | round 11 (left open by the interrupted earlier attempt) cancelled; round 12 opened with fresh 300 s / 1800 s windows |
| `propose()`: invalid plan | `0xbe49a186204da3b49b4cb0edfb31b7ad7ffc098c119e0015ed5610e2c1caad65` | proposal 22 rejected (`PORTFOLIO_ID_MISMATCH`) |
| `propose()`: keeper Beta / Alpha | `0x8e184e4c…19e3`, `0x3069ccaf…192f` | proposals 23 (wide, 2x reward) and 24 (narrow, 1x) |
| `select()`: `finalizeRound(12)` | `0xc6d2521c7c6e80aaf91b8de0fa6c4c9c7cc3d511768115e6ff16f61927f1ec2d` | selects 24 (keeper Alpha) |
| `execute()`: `executeRound(12)` | `0x29aa99766f28a70bf5bcf1c549e6e8b3a9406db1bf58ee36c81cf8b605a7f25a` | both positions to `[-600, 600]`, 1e17 paid |
| `exit()`: `pauseManagement`, `exitAll` | `0xd04b44b5…b2da2`, `0x6b74df16…609e` | vault `Closed` |

Values re-read from the contracts after the run (not only from the script's own assertions):

| Check | Observed |
| --- | --- |
| `getRound(12)` | status `3` (`Executed`), `selectedProposalId` 24, `proposalCount` 3 |
| round 12 proposals | `[22, 23, 24]`; 22 stored as rejected, 23 left `Submitted` |
| vault `status()` | `4` (`Closed`) |
| keeper Alpha | `successfulExecutions` 1, `totalRewardsEarned` 1e17, `expiredCommitments` 0 |
| keeper Beta | `successfulExecutions` 0, `totalRewardsEarned` 0 |
| `escrowOf(portfolio)` | `0.9e18` (1e18 funded − 0.1e18 paid, once) |
| round lock / positions at execute | `activeRoundId()` 0; 2 positions on pool 500 / pool 3000, liquidity 1e18, ticks `[-600, 600]` (asserted in `execute()`) |

What this run adds over §12.5: the same flow repeated on a *second* portfolio with *different* keepers
and no redeployment, which is the path an operator takes to demo again (§13.5). It does not replace
the first run's numbers or addresses.

The rehearsal also exposed one operational trap worth keeping in the runbook: round 11 was left `Open`
by an interrupted run, and even though `finalizeRound` will still select such a round, `executeRound`
reverts `ExecutionWindowClosed` because plan deadlines are absolute. `propose()` handles this itself —
it cancels the active round and opens a fresh one — so a resumed demo must start from `propose()`.

## 13. Testnet demo runbook (repeatable)

This is the operator sequence behind §12. It works from a clean checkout, takes roughly 15 minutes of
wall-clock time (most of it waiting for the proposal window), and costs a few cents of Base Sepolia
ETH. Nothing here depends on a previously recorded run.

### 13.1 Preconditions

| Check | Command | Expected |
| --- | --- | --- |
| right chain | `cast chain-id --rpc-url $BASE_SEPOLIA_RPC_URL` | `84532` |
| official dependencies have code | `cast code 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408 --rpc-url $BASE_SEPOLIA_RPC_URL \| wc -c` | non-zero, and the same for PositionManager `0x4B2C…ca80`, StateView `0x5712…B9B4`, Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| deployer funded | `cast balance $DEPLOYER --rpc-url $BASE_SEPOLIA_RPC_URL` | ≥ 0.01 ETH (a full deploy + run used ≈ 0.0012 ETH) |
| keeper wallets distinct | derive each address from its key | two different EOAs, neither the deployer nor the LP |
| pinned dependencies | `npm run contracts:setup` | exits 0 without re-cloning |
| clean build | `npm run contracts:build` | compiles; no size errors |

The deploy script itself repeats the chain id, code and constructor-link checks and refuses to
broadcast if any of them fail, so a mistake here fails before spending gas.

### 13.2 Deploy (skip if reusing an existing deployment)

```bash
cd backend/contracts
BASE_SEPOLIA_RPC_URL=... DEPLOYER_PRIVATE_KEY=... \
  forge script script/DeployPortfolioV2.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
```

The script deploys the three libraries, two testnet `MockERC20`s, the authorization registry, the
child-vault factory, the portfolio factory, the CREATE2 hook, both pools, the mandate registry, the
escrow, the keeper registry and the coordinator, then writes
`deployments/base-sepolia-v2.json`. Postflight fails the run unless every contract has code, the hook
permission bits are exactly `0xa00`, both pools are enabled and initialised, and the registry's
`factory()`, `hook()` and `positionManager()` links match.

### 13.3 Full run

```bash
cd backend/contracts
export BASE_SEPOLIA_RPC_URL=...
export DEPLOYER_PRIVATE_KEY=...
export KEEPER_ALPHA_PRIVATE_KEY=...
export KEEPER_BETA_PRIVATE_KEY=...

forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "run()" --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "propose()" --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
sleep 330
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "select()" --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "execute()" --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "exit()" --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
```

`run()` prints the portfolio id, the round id and `setup complete; run propose()`; `propose()` prints
`invalidProposalId`, `proposalB`, `proposalA` (the stored ids, including the rejected one); `select()`
prints `selectedProposalId`; `execute()` prints the vault `executionId`; `exit()` prints the vault
address and `E2E COMPLETE`. Each phase writes `deployments/base-sepolia-v2-e2e.json`, so a later phase
can be resumed after a failed step — but see the next paragraph for the one case where it cannot.

The phases are separate on purpose: Forge replays a broadcast's pre-simulation without honouring
`vm.sleep`, so one run cannot both submit plans and wait out a real proposal window. Plan deadlines are
derived from the round's absolute `proposalDeadline` / `executionDeadline`, never from
the script clock: Forge pre-simulates a broadcast and then sends it over the next seconds, so a
`block.timestamp + offset` deadline can already be stale when it is mined — that is what produced
`DEADLINE_INVALID` in the first attempts and during the 2026-11-30 re-run. The proposal window is
300 s, so wait at least 320 s (330 s in the snippet above) between `propose()` and `select()`.

A round that stays `Open` past its plan deadlines cannot be rescued: `finalizeRound` will select it,
but `executeRound` then reverts `ExecutionWindowClosed`, because the deadline is absolute and already
in the past. Resuming such a demo means running `propose()` again, which cancels the active round and
opens a fresh one with new windows; the portfolio, vault and keeper registrations are reused.

### 13.4 Independent checks after the run

```bash
cast call $COORDINATOR 'getRound(uint256)(...)' $ROUND_ID --rpc-url $BASE_SEPOLIA_RPC_URL
cast call $VAULT 'portfolioView()(...)' --rpc-url $BASE_SEPOLIA_RPC_URL
cast call $KEEPER_REGISTRY 'getKeeper(address)(...)' $KEEPER --rpc-url $BASE_SEPOLIA_RPC_URL
cast call $ESCROW 'escrowOf(bytes32)(uint256)' $PORTFOLIO_ID --rpc-url $BASE_SEPOLIA_RPC_URL
cast receipt $EXECUTE_TX --rpc-url $BASE_SEPOLIA_RPC_URL
```

Expected: round status `3` (`Executed`), proposal status `3` for the winner and `1` or `4` for the
other plans, vault status `4` (`Closed`) after exit, escrow reduced by exactly the winning reward,
`successfulExecutions` 1 for the winner and 0 for the loser, and one `LiquidityModificationAuthorized`
event per leg plus the hook remove events. The value table in §12.5 is the observed result of the
recorded run.

### 13.5 Rehearsal against an existing deployment

To repeat the demo without redeploying, run the same phases with **fresh** keeper wallets (the keeper
registry rejects a second `register` from an already-registered address) and a backed-up state file:

```bash
cp deployments/base-sepolia-v2-e2e.json /tmp/e2e-previous.json
KEEPER_ALPHA_PRIVATE_KEY=<new key> KEEPER_BETA_PRIVATE_KEY=<new key> \
  forge script script/E2EPortfolioV2.s.sol:E2EPortfolioV2 --sig "run()" --rpc-url ... --broadcast
# propose(), wait, select(), execute(), exit() as in §13.3
mv /tmp/e2e-previous.json deployments/base-sepolia-v2-e2e.json   # restore the recorded evidence
```

This creates a second portfolio on the same contracts and exercises the same code path; it does not
replace the addresses in §12.

Rehearsed on 2026-12-01 against this deployment: keepers `0x2832C4cc…E72C` / `0x54E8B081…b8c3`, new
portfolio `0xde7be17b…b016` with vault `0xf9934df0…CD66`, round 12, all five phases exit 0. The phase
by phase record is §12.7. Two notes from doing it:

- The state file (`deployments/base-sepolia-v2-e2e.json`) currently points at that rehearsal run
  (portfolio `0xde7be17b…b016`, round 12, proposal 24), because it is what a resumed phase reads. §12.5
  keeps the first run as the primary record; restoring `/tmp/e2e-previous.json` points the file back at
  round 4.
- Do not try to finish an interrupted run by jumping to `select()`: if the round sat open past its plan
  deadlines, execution is already impossible. Start again from `propose()`, which cancels the stale
  round and opens a fresh one. This is what happened to round 11 in the rehearsal.

### 13.6 Blockscout verification, retried with spacing

The public Blockscout instance rate-limits bursts. Verify one contract at a time, with a pause between
attempts, and treat `Already verified` as success:

```bash
cd backend/contracts
URL=https://base-sepolia.blockscout.com/api
forge verify-contract 0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83 \
  src/PortfolioRewardEscrow.sol:PortfolioRewardEscrow --chain 84532 --verifier blockscout \
  --verifier-url $URL --constructor-args $(cast abi-encode 'f(address,address,address)' \
  0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58 0x39590C1F8fC9e9B956795D98B686f3a78B1F6689 \
  0x402634a002405f8aCbA024fCF9bFBb33C92abDBb) --watch
```

Drop `--watch`: it polls the status endpoint in a loop and is what turns a submission into a 429. Submit
with `--skip-is-verified-check` (which avoids an ABI prefetch GET) and check the result once by hand.
Use the compiler settings the deployment was built with (`--via-ir --optimizer-runs 44444444
--evm-version cancun --compiler-version 0.8.26 --compilation-profile default`), not whatever profile
last wrote `out/`. Repeat for the keeper registry, coordinator and the two `MockERC20`s (§12.3 lists the
constructor arguments). Wait 60–90 seconds between attempts; the v2 API and `forge` share the same
limit. §12.3 records the final status for each address: escrow verified, the other four rejected with
`Fail - Unable to verify`.

### 13.7 Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `DEADLINE_INVALID` (`0x9ae32c7d`) | plan deadline computed from the script clock and stale by the time it was mined | the script now derives deadlines from the round's absolute windows; re-run `propose()` on a fresh round |
| `PORTFOLIO_ID_MISMATCH` (`0xa257c8ef`) | the deliberately invalid plan used a different portfolio id | expected; the run asserts it is rejected |
| `RoundNotOpen` / proposal rejected on re-run | a previous round on that portfolio is still open | use a fresh portfolio (`run()`), or `cancelRound`/`expireRound` first |
| `AlreadyRegistered` | keeper wallet already registered | use a fresh keeper key |
| `429 Too Many Requests` from Blockscout | public verifier rate limit | wait 60–90 s, verify one contract at a time |
| `insufficient funds` | deployer/keeper spent | fund the wallet; keepers need gas and stake-token balance |
| empty API / indexer after redeploy | stale `.data/indexer-state.json` points past the new deployment | delete the snapshot and replay from the new deployment block |
