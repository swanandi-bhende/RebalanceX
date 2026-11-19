# PositionVault and PositionVaultFactory — custody design

Source: [PositionVault.sol](../backend/contracts/src/PositionVault.sol),
[PositionVaultFactory.sol](../backend/contracts/src/PositionVaultFactory.sol),
[IPositionVault.sol](../backend/contracts/src/interfaces/IPositionVault.sol),
tests: [PositionVault.t.sol](../backend/contracts/test/PositionVault.t.sol).

## 1. What the vault is

One vault per LP mandate. The vault is the on-chain owner of exactly one Uniswap v4 PositionManager
NFT, in exactly one supported pool, for exactly one LP. It is custody-bearing by design (PRD §2.3):
the LP understands that the contract holds the NFT while the mandate is active, and that the LP can
always exit through the vault.

The treasury split is deliberate: keepers propose, the coordinator asks, the vault acts. No keeper
address appears in the vault, and no vault function pays anybody but the LP.

## 2. Authority table

| Capability | Who | Function |
| --- | --- | --- |
| Deposit the pool's two tokens | LP only | `deposit(amount0, amount1)` |
| Mint the position NFT | LP only, once | `initializePosition(...)` |
| Stop / restart rebalances | LP only | `pauseManagement()` / `resumeManagement()` |
| Withdraw the position and close | LP only, no coordinator | `exitPosition(amount0Min, amount1Min, deadline)` |
| Move the range | Coordinator only | `executeRebalance(RebalanceRequest, deadline)` |
| Withdraw leftover tokens | LP only, after `Closed` | `withdrawTokens(token, amount)` / `withdrawAll()` |
| Call PositionManager | The vault itself | three guarded functions only |

There is no admin, owner-upgrade or arbitrary-call entrypoint on the vault, and `factory`,
`positionManager`, `permit2`, `owner`, `coordinator` and `mandateId` are immutable.

## 3. Factory: one vault per mandate, unclaimable

`createVault(PoolKey key, bytes32 mandateId, address coordinator)`:

- **supported pool only** — the pool must be registered with `setPoolSupport`, and its `hooks` field
  must equal the factory's one-time `setHook` value. A pool without `RebalanceXHook` cannot get a
  vault.
- **mandate ids are globally consumed** — a second `createVault` with the same id reverts
  `MandateAlreadyUsed`, from any account. There is no "claim" function anywhere.
- **owner-scoped registry** — `getVault(owner, mandateId)` only resolves for the owner who created
  it; for anyone else it returns `address(0)`. `vaultsOf(owner)` is likewise per-owner.
- **registry is authoritative** — the vault constructor requires `msg.sender == factory`, registers
  itself in the same transaction, and `isRegisteredVault` is what the hook trusts.
- `VaultCreated(mandateId, owner, vault)` is emitted on creation; `PoolSupportUpdated` and
  `HookUpdated` record configuration changes.

Emergency control is limited to `setCreationPaused(true)`: no new vaults, existing custody untouched.

## 4. The hook sees the vault, not the keeper

`PositionVaultFactory` implements `IRebalanceXAuthorization`:

```solidity
isSupportedPool(poolId)                → factory pool registry
isRegisteredVault(vault)               → factory vault registry
isLiquidityOperationAuthorized(op)     → registered? supported? → vault.isOperationAuthorized(op)
```

Every PositionManager call made by a vault opens a short-lived **execution context**:

```solidity
activeExecutionId = keccak256(abi.encode(vault, action, nonce++));
activeAction      = action;                  // InitialMint | Rebalance | Exit
legs[]            = the exact (tickLower, tickUpper, liquidityDelta) tuples this call may touch
```

`isOperationAuthorized` is an exact match on execution id, action, pool id and one of the legs. The
context is cleared in the same transaction, so an approval cannot be replayed after the call — and a
keeper cannot fabricate one, because only the vault can write it. This is the whole reason the hook
never needs to know a keeper address.

| Vault action | Authorized legs |
| --- | --- |
| `InitialMint` | `(+liquidity)` at the requested range |
| `Rebalance` | `(-oldLiquidity)` at the old range, `(+newLiquidity)` at the new range, same execution id |
| `Exit` | `(-liquidity)` at the current range |

## 5. PositionManager action sequences

The vault builds every `modifyLiquidities` payload itself; no caller supplies calldata. All three
batches end with `CLOSE_CURRENCY` per currency, which settles a debit *or* takes a credit — always to
the vault. Using `SETTLE_PAIR`/`TAKE_PAIR` would revert on a currency whose delta has the other sign,
which is exactly what happens after a partial migration.

| Flow | Actions |
| --- | --- |
| `initializePosition` | `MINT_POSITION` → `CLOSE_CURRENCY` ×2 |
| `executeRebalance` | `DECREASE_LIQUIDITY(old)` → `MINT_POSITION(new)` → `BURN_POSITION(old)` → `CLOSE_CURRENCY` ×2 |
| `exitPosition` | `DECREASE_LIQUIDITY` → `BURN_POSITION` → `CLOSE_CURRENCY` ×2 |

Notes that were verified against the pinned periphery 1.0.4 source:

- `MINT_POSITION` takes an explicit liquidity plus `amount0Max`/`amount1Max`; the deprecated
  `MINT_POSITION_FROM_DELTAS` is never used.
- `BURN_POSITION` only calls `modifyLiquidity` when remaining liquidity is non-zero, so burning the
  old NFT after the decrease in the same batch is hook-free and needs no second authorization.
- The migration is a **single** `modifyLiquidities` call, so old-range removal and new-range mint are
  atomic; assets never sit unmanaged between two transactions (PRD §8.6 atomicity requirement).
- PositionManager settles through Permit2 with the vault as payer, so the vault grants ERC20 approval
  to Permit2 and a Permit2 allowance to the PositionManager once, in the constructor, for the pool's
  two currencies only.

## 6. Custody guarantees

- **Deposits go one way.** `deposit` uses `transferFrom(owner, vault)`. Only the owner can call it.
- **No recipient parameter exists** on mint, rebalance, pause or exit. `CLOSE_CURRENCY` pays the
  vault; the only outbound transfers are `withdrawTokens`/`withdrawAll`, hard-coded to `owner`.
- **No arbitrary call.** The vault's raw `call` usage is limited to `transfer`, `transferFrom` and
  `approve` on the two pool currencies. PositionManager interaction is funnelled through a single
  private `_modifyLiquidities` helper.
- **No keeper payment path.** Rewards belong to the future escrow module; the vault has no function
  that takes a payee.
- **Exit is unconditional.** `exitPosition` requires only `msg.sender == owner` and a live position.
  It works while management is paused, with the coordinator absent or non-existent, and with no
  keeper online. There is no timelock, review step or admin gate.
- **Leftovers are recoverable.** Unused deposited balances stay in the vault and are returned by
  `withdrawAll` after the exit.

## 7. State machine

```
Initializing --initializePosition--> Active --pauseManagement--> Paused
                                        ^                          |
                                        +------resumeManagement----+
Active/Paused --exitPosition--> Exiting --> Closed --withdraw--> (funds returned)
```

`deposit` is allowed in `Initializing`, `Active` and `Paused`; it reverts in `Exiting` and `Closed`.
`executeRebalance` requires `Active`. `exitPosition` requires `Active` or `Paused`. Withdrawals
require `Closed`.

## 8. Deliberately out of scope for this phase

- Mandate constraints (width bounds, max centre deviation, cooldown, max keeper reward) live in the
  upcoming `MandateRegistry`; the vault currently validates ticks, spacing, ranges and liquidity only.
- The coordinator is a constructor argument, not a registered contract. Once `RebalanceCoordinator`
  exists, the factory should pass its address and record it.
- Reward escrow and keeper bonds.
- Multiple positions per vault or externally-created position NFTs.
