// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";

import {LiquidityOperation} from "./IRebalanceXAuthorization.sol";

/// @notice The slice of the factory a vault needs. Declared separately so the vault does not depend
///         on the factory implementation.
interface IPositionVaultFactory {
    /// @notice Whether a pool was created with RebalanceX management enabled.
    function isSupportedPool(PoolId poolId) external view returns (bool);

    /// @notice Whether `vault` was deployed by this factory.
    function isRegisteredVault(address vault) external view returns (bool);

    /// @notice The RebalanceXHook every managed pool must carry.
    function hook() external view returns (address);

    /// @notice LP mandate rulebook a vault consults before minting its initial range.
    /// @dev Zero when the deployment has no registry configured; the vault then validates the pool's
    ///      tick spacing and bounds only.
    function mandateRegistry() external view returns (address);
}

/// @notice One LP mandate's custody boundary: owner, single v4 pool, single position NFT.
interface IPositionVault {
    enum Status {
        Initializing,
        Active,
        Paused,
        Exiting,
        Closed
    }

    /// @notice New range proposed by the coordinator for a rebalance.
    struct RebalanceRequest {
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint128 amount0Max;
        uint128 amount1Max;
        uint128 amount0Min;
        uint128 amount1Min;
    }

    /// @notice One liquidity leg the vault authorizes for the duration of a single execution.
    struct Leg {
        int24 tickLower;
        int24 tickUpper;
        int256 liquidityDelta;
    }

    function factory() external view returns (address);

    function positionManager() external view returns (address);

    function owner() external view returns (address);

    function coordinator() external view returns (address);

    function mandateId() external view returns (bytes32);

    function poolKey() external view returns (PoolKey memory);

    function poolId() external view returns (PoolId);

    function status() external view returns (Status);

    function positionTokenId() external view returns (uint256);

    function currentTickLower() external view returns (int24);

    function currentTickUpper() external view returns (int24);

    function positionLiquidity() external view returns (uint128);

    /// @notice Execution id of the in-flight PositionManager call, zero when idle.
    function activeExecutionId() external view returns (bytes32);

    /// @notice Whether this vault currently authorizes exactly this liquidity operation.
    /// @dev Called by the factory, which the hook queries. Reverts to false the moment the
    ///      execution context closes, so an approval cannot outlive the PositionManager call.
    function isOperationAuthorized(LiquidityOperation calldata operation) external view returns (bool);
}
