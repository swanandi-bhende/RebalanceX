// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";

/// @notice Liquidity operations a RebalanceX vault may be authorized to perform.
/// @dev Values are part of the hook's calldata contract; do not reorder.
enum LiquidityAction {
    InitialMint,
    Rebalance,
    Exit
}

/// @notice One liquidity modification presented to the authorization registry.
/// @dev The hook passes exactly what the PoolManager is about to execute, so an approval can never be
///      reused for a different execution, vault, pool, range or size.
struct LiquidityOperation {
    address vault;
    PoolId poolId;
    LiquidityAction action;
    bytes32 executionId;
    int24 tickLower;
    int24 tickUpper;
    int256 liquidityDelta;
}

/// @notice Minimal surface the hook needs from RebalanceX to gate liquidity modifications.
/// @dev Implemented by the mandate/keeper registry. The hook never stores mandate rules itself:
///      it asks whether this exact operation is currently authorized.
interface IRebalanceXAuthorization {
    /// @notice Whether a pool was created with RebalanceX management enabled.
    function isSupportedPool(PoolId poolId) external view returns (bool);

    /// @notice Whether `vault` was deployed by the RebalanceX factory.
    function isRegisteredVault(address vault) external view returns (bool);

    /// @notice Whether `operation.vault` currently authorizes this exact liquidity operation.
    /// @dev Must return false for expired, consumed, stale-mandate or out-of-range operations.
    function isLiquidityOperationAuthorized(LiquidityOperation calldata operation) external view returns (bool);
}
