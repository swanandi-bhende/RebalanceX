# RebalanceXHook — callback and permission design

Source: [backend/contracts/src/RebalanceXHook.sol](../backend/contracts/src/RebalanceXHook.sol)
Authorization interface: [IRebalanceXAuthorization.sol](../backend/contracts/src/interfaces/IRebalanceXAuthorization.sol)
Tests: [RebalanceXHook.t.sol](../backend/contracts/test/RebalanceXHook.t.sol)

## 1. What the hook is

A guardrail at the PoolManager boundary. It answers one question per liquidity modification:

> Is this exact add/remove about to be executed by the PositionManager on behalf of a registered vault,
> under a currently authorized RebalanceX operation in a supported pool?

The hook is **stateless**: it stores no mandates, no keeper data and no execution state. It asks the
authorization registry (later: mandate/keeper registry backed by vault execution contexts) for the
answer. It never schedules anything, never monitors the market and never initiates a transaction.

Deliberately absent: swap callbacks, initialize callbacks, donate callbacks, post-liquidity
callbacks, price prediction, keeper identity checks (keeper authorization happens in the coordinator
before the vault acts).

## 2. Permission flags

`getHookPermissions()` enables exactly two callbacks. The bits live in the hook address, so they are
fixed before the pool is initialized and cannot change afterwards.

| Callback | Enabled | Flag | Bit | Value |
| --- | --- | --- | --- | --- |
| `beforeAddLiquidity` | yes | `Hooks.BEFORE_ADD_LIQUIDITY_FLAG` | 11 | `0x800` |
| `beforeRemoveLiquidity` | yes | `Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG` | 9 | `0x200` |
| `afterAddLiquidity` | no | — | — | — |
| `afterRemoveLiquidity` | no | — | — | — |
| `beforeInitialize` / `afterInitialize` | no | — | — | — |
| `beforeSwap` / `afterSwap` | no | — | — | — |
| `beforeDonate` / `afterDonate` | no | — | — | — |
| `*ReturnDelta` | no | — | — | — |

**Mining mask: `0xA00`** (`1 << 11 | 1 << 9`). A deployment at an address whose low 14 bits do not
match will be rejected by the PoolManager when the pool is initialized.
`getHookPermissions()` is not called by v4-core at runtime — it is the declaration consumed by
`HookMiner`, deployment scripts and tests.

## 3. Callback behavior

Both callbacks run the same five checks in order, then emit an event and return their selector.

```
1. msg.sender == POOL_MANAGER            else NotPoolManager
2. sender == POSITION_MANAGER            else UnsupportedSender(sender)
3. hookData.length == 96                 else InvalidHookData
4. action in {allowed for this callback} else UnknownAction / ActionNotAllowed
5. pool supported                        else UnsupportedPool(poolId)
6. vault registered                      else VaultNotRegistered(vault)
7. registry authorizes the exact op      else LiquidityModificationNotAuthorized(vault, executionId)
```

Why check `sender`: the PoolManager passes the **initial caller** of `modifyLiquidity`, which is the
PositionManager for every managed position action — not the keeper's EOA and not the vault. A direct
EOA call to the PoolManager is rejected even if it forges valid-looking hook data.

### Action matrix

| Callback | `InitialMint` | `Rebalance` | `Exit` |
| --- | --- | --- | --- |
| `beforeAddLiquidity` | allowed | allowed | rejected (`ActionNotAllowed`) |
| `beforeRemoveLiquidity` | rejected | allowed | allowed |

So an exit authorization cannot be reused to mint a fresh position, and an initial-mint
authorization cannot be used to withdraw. A rebalance uses the same `executionId` for both its
decrease and its mint leg.

## 4. Hook data encoding

```solidity
abi.encode(address vault, bytes32 executionId, uint8 action) // exactly 96 bytes
```

| Field | Meaning |
| --- | --- |
| `vault` | PositionVault acting for the mandate; must be factory-registered |
| `executionId` | Coordinator-issued id binding this operation to one selected proposal / exit |
| `action` | `0 = InitialMint`, `1 = Rebalance`, `2 = Exit` |

The vault passes this data through the PositionManager action payloads (`MINT_POSITION` /
`DECREASE_LIQUIDITY` take `hookData`). Because it is calldata-only, a forged payload still has to be
approved by the registry for that exact vault, execution, pool, range and liquidity delta.

## 5. Authorization interface

```solidity
interface IRebalanceXAuthorization {
    function isSupportedPool(PoolId poolId) external view returns (bool);
    function isRegisteredVault(address vault) external view returns (bool);
    function isLiquidityOperationAuthorized(LiquidityOperation calldata operation) external view returns (bool);
}
```

`LiquidityOperation` carries `vault, poolId, action, executionId, tickLower, tickUpper,
liquidityDelta`; approvals are therefore bound to the exact modification the PoolManager is about to
execute. The registry implementation is the next phase (mandate registry + vault execution contexts).
Until it exists, the hook is exercised against `test/mocks/MockAuthorization.sol`.

Ownership of these answers, per the PRD:

| Question | Owner (next phase) |
| --- | --- |
| Is the pool managed by RebalanceX? | Mandate registry pool allowlist |
| Is this a real vault? | PositionVaultFactory |
| Is this operation authorized now? | PositionVault execution context: `InitialMint` once at setup, `Rebalance` while a selected proposal's execution window is open, `Exit` while the owner's exit call is in flight |

## 6. Errors and event

| Error | Trigger |
| --- | --- |
| `NotPoolManager()` | callback invoked by anything other than the configured PoolManager |
| `UnsupportedSender(address)` | PoolManager caller is not the configured PositionManager |
| `InvalidConfiguration()` | constructor given a zero PoolManager, PositionManager or registry |
| `InvalidHookData()` | hook data is not exactly 96 bytes |
| `UnknownAction(uint8)` | action byte greater than `Exit` |
| `ActionNotAllowed(LiquidityAction)` | action not permitted for this callback (matrix above) |
| `UnsupportedPool(PoolId)` | pool is not registered as managed |
| `VaultNotRegistered(address)` | vault is not known to the factory |
| `LiquidityModificationNotAuthorized(address,bytes32)` | registry refused this exact operation |

```solidity
event LiquidityModificationAuthorized(
    address indexed vault,
    PoolId indexed poolId,
    LiquidityAction action,
    bytes32 executionId,
    int24 tickLower,
    int24 tickUpper,
    int256 liquidityDelta
);
```

The event carries the exact liquidity modification the PoolManager was about to execute, so the demo
and indexer can pair the hook's authorization trace with the PositionManager transaction and tests can
assert the real callback inputs.

## 7. Operational consequences

- **Liquidity can only enter the pool through a vault.** A plain `cast` / script add-liquidity call on
a managed pool is rejected by design (`UnsupportedSender` or `LiquidityModificationNotAuthorized`).
Demo seeding liquidity is therefore the LP's own `InitialMint` through a mandate, or a second mandate —
not a raw PoolManager call.
- **Every managed action must carry hook data.** PositionManager action payloads must include the
96-byte blob, otherwise `InvalidHookData` reverts the whole `modifyLiquidities` batch.
- **Permissions are frozen at deploy.** If a later phase needs a post-callback, it requires a new hook
address, a new mined address and a new pool — plan accordingly before the demo pool exists.

## 8. Tests

`forge test` — 19 unit tests plus 9 integration tests that run through a real local PoolManager and
PositionManager; see [testing.md](testing.md) for the deployment evidence. Unit coverage:

- permission set is exactly the two liquidity callbacks, nothing else
- constructor rejects zero addresses
- authorized `InitialMint` and `Rebalance` additions; authorized `Rebalance` and `Exit` removals
- rejected caller before the PoolManager, rejected non-PositionManager sender
- rejected unsupported pool, unregistered vault, unauthorized operation
- action/callback mismatch in both directions
- unknown action byte, malformed hook data
- authorization bound to range and to execution id
