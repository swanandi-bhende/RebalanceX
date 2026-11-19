# Testing and integration evidence

Everything below is produced by `forge test` in `backend/contracts` against a locally deployed
Uniswap v4 stack — no mocks of the PoolManager path, no direct hook calls.

```bash
npm run contracts:test                    # default profile
npm run contracts:test:ir                 # via-IR profile
forge test --match-contract RebalanceXHookIntegrationTest -vv
forge test --match-test test_DeploymentEvidence -vv
```

Current result: **28 tests passing** (19 unit, 9 integration) under both the default and `--via-ir`
profiles. `--via-ir` compiles only RebalanceX sources with IR; the vendored tree keeps its upstream
build settings via `compilation_restrictions`.

## 1. Mined hook address

`HookMiner.find(address(this), uint160(Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG), ...)`
is the official miner shipped in the pinned `v4-periphery`; the test calls it directly with the hook's
real creation code and constructor arguments.

| Item | Value |
| --- | --- |
| Desired flags | `0xA00` (`1 << 11 | 1 << 9`) = 2560 |
| Deployed hook | `0x50da43B017E586f758062D1a491d4e46582F0A00` |
| Low 14 bits of that address | `0x0A00` = 2560 |
| CREATE2 salt | `0x0000000000000000000000000000000000000000000000000000000000009f35` |
| Deployer | the test contract (`address(this)`) |

`test_HookDeployedAtMinedAddressWithMatchingPermissions` asserts:

1. `address(hook) == minedAddress` (so the CREATE2 deployment really landed on the mined address),
2. `uint160(address(hook)) & Hooks.ALL_HOOK_MASK == 0xA00`,
3. `Hooks.validateHookPermissions(IHooks(address(hook)), hook.getHookPermissions())` does not revert,
4. the hook's immutables match the live PoolManager, PositionManager and authorization registry.

No `vm.etch` shortcut: the hook is deployed with `new RebalanceXHook{salt: salt}(...)`.

## 2. Local Uniswap v4 stack

| Contract | Address (deterministic per test run) |
| --- | --- |
| PoolManager | `0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| PositionManager | `0xF62849F9A0B5Bf2913b396098F7c7019b51A820a` |
| RebalanceXHook | `0x50da43B017E586f758062D1a491d4e46582F0A00` |
| Token 0 (mock ERC20, 18d) | `0x5991A2dF15A8F6A256D3Ec51E99254Cd3fb576A9` |
| Token 1 (mock ERC20, 18d) | `0xc7183455a4C133Ae270771860664b6B7ec320bB1` |
| Pool id | `0xec96f9021ef67b51b25e20eb95edc413a74432c6cd06b70b0f7b24da611d7992` |
| Pool key | token0/token1, fee `3000`, tickSpacing `60`, hooks = RebalanceXHook |
| Initial price | `sqrtPriceX96 = 79228162514264337593543950336` (1:1), tick `0` |

Two implementation notes:

- **Permit2** is compiled upstream with `pragma solidity 0.8.17`, incompatible with this workspace's
  `0.8.26`, so the test deploys its canonical bytecode via `DeployPermit2` (`vm.etch` at the standard
  address) instead of pulling the source into the compilation unit.
- **PositionManager** is compiled with a 500 optimizer-runs restriction
  (`compilation_restrictions` in `foundry.toml`) so it stays within the 24 KB contract-size limit,
  matching how `v4-periphery` builds it.

## 3. Liquidity path exercised

Initial mint, through the real PositionManager command interface:

```
actions: MINT_POSITION (0x02) + SETTLE_PAIR (0x0d)
MINT_POSITION params: (key, tickLower=-600, tickUpper=600, liquidity=1e18,
                       amount0Max=uint128.max, amount1Max=uint128.max, owner=test,
                       hookData=abi.encode(vault, executionId, InitialMint))
```

LP exit:

```
actions: DECREASE_LIQUIDITY (0x01) + TAKE_PAIR (0x11)
DECREASE_LIQUIDITY params: (tokenId, liquidity=1e18, amount0Min=0, amount1Min=0,
                            hookData=abi.encode(vault, executionId, Exit))
```

Both go through `PositionManager.modifyLiquidities()` → `PoolManager` → hook callbacks, so the
`sender` the hook receives is the PositionManager, exactly as in production.

## 4. Callback inputs recorded by assertions

The hook emits `LiquidityModificationAuthorized(vault, poolId, action, executionId, tickLower,
tickUpper, liquidityDelta)`. Tests wrap the PositionManager call in `vm.recordLogs()` and assert the
decoded event:

| Assertion | Authorized mint | Authorized exit |
| --- | --- | --- |
| emitter | hook address | hook address |
| `vault` (topic 1) | test contract | test contract |
| `poolId` (topic 2) | pool id above | pool id above |
| `action` | `InitialMint` (0) | `Exit` (2) |
| `executionId` | `keccak256("initial-mint")` | `keccak256("emergency-exit")` |
| `tickLower` / `tickUpper` | `-600` / `600` | `-600` / `600` |
| `liquidityDelta` | `+1e18` | `-1e18` |

Post-conditions: the minted NFT is owned by the vault address and
`posm.getPositionLiquidity(tokenId) == 1e18`; after the exit it is `0`.

## 5. Rejection evidence

Unauthorized operations are attempted through the same PositionManager entrypoint. The PoolManager
wraps hook reverts in `CustomRevert.WrappedError`, which the tests decode and assert field by field:

```solidity
(address target, bytes4 selector, bytes memory reason, bytes memory details) =
    abi.decode(stripped, (address, bytes4, bytes, bytes));
assertEq(target, address(hook));                       // the reverting hook
assertEq(selector, IHooks.beforeAddLiquidity.selector); // callback that fired
assertEq(bytes4(reason), RebalanceXHook.LiquidityModificationNotAuthorized.selector);
assertEq(details.length, 4);                            // IHooks.HookCallFailed context
```

| Scenario | Inner hook error | Asserted |
| --- | --- | --- |
| Authorized mint | — | event + NFT owner + liquidity |
| Authorized exit | — | event + liquidity drained |
| Mint with no approval | `LiquidityModificationNotAuthorized` | wrapped error decoded |
| Mint carrying an `Exit` approval | `ActionNotAllowed` | wrapped error decoded |
| Removal with no approval | `LiquidityModificationNotAuthorized` | wrapped error decoded |
| Direct `PoolManager.modifyLiquidity` call (bypassing PositionManager) | rejected | `vm.expectRevert` |

The last case is the guard that matters most: an EOA with hand-crafted hook data cannot move
liquidity, because the hook requires the PoolManager's caller to be the PositionManager.

## 6. Unit tests (19)

`test/RebalanceXHook.t.sol` covers permissions, constructor validation, both callbacks for every
action, non-PoolManager and non-PositionManager callers, unsupported pool, unregistered vault,
unauthorized operations, action/callback mismatch, unknown action byte, malformed hook data, and
binding of approvals to range and execution id, using `test/mocks/MockAuthorization.sol`.

## 7. Not yet covered

- Fork test against Base Sepolia deployments (local stack only, by design for this phase).
- Vault, factory, mandate registry and coordinator — the hook's registry is still a test mock.
- Production deployment: the script must use `HookMiner` with the CREATE2 deployer
  `0x4e59b44847b379578588920cA78FbF26c0B4956C` instead of the test contract, then pass the mined
  salt to `forge script`.
- Gas measurement of a full rebalance (decrease + mint in one `modifyLiquidities` batch).
