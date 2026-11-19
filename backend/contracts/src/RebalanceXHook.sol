// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";
import {IRebalanceXAuthorization, LiquidityAction, LiquidityOperation} from "./interfaces/IRebalanceXAuthorization.sol";

/// @title RebalanceXHook
/// @notice Guardrail hook: accepts a v4 liquidity modification only when it is an authorized
///         RebalanceX operation on a registered vault in a supported pool.
/// @dev The hook schedules nothing. Keepers detect triggers offchain; the coordinator asks a vault
///      to act, and this hook verifies the execution context at the PoolManager boundary.
contract RebalanceXHook {
    error NotPoolManager();
    error UnsupportedSender(address sender);
    error InvalidConfiguration();
    error InvalidHookData();
    error UnknownAction(uint8 action);
    error ActionNotAllowed(LiquidityAction action);
    error UnsupportedPool(PoolId poolId);
    error VaultNotRegistered(address vault);
    error LiquidityModificationNotAuthorized(address vault, bytes32 executionId);

    event LiquidityModificationAuthorized(
        address indexed vault,
        PoolId indexed poolId,
        LiquidityAction action,
        bytes32 executionId,
        int24 tickLower,
        int24 tickUpper,
        int256 liquidityDelta
    );

    /// @dev vault (32) + executionId (32) + action (32, uint8 padded).
    uint256 private constant HOOK_DATA_LENGTH = 96;

    IPoolManager public immutable POOL_MANAGER;
    address public immutable POSITION_MANAGER;
    IRebalanceXAuthorization public immutable AUTHORIZATION;

    constructor(IPoolManager poolManager, address positionManager, IRebalanceXAuthorization authorization) {
        if (address(poolManager) == address(0) || positionManager == address(0) || address(authorization) == address(0))
        {
            revert InvalidConfiguration();
        }

        POOL_MANAGER = poolManager;
        POSITION_MANAGER = positionManager;
        AUTHORIZATION = authorization;
    }

    /// @notice Permission bits this hook requires. Encoded in the deployed address, so they are fixed
    ///         before the pool is initialized.
    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: false,
            afterInitialize: false,
            beforeAddLiquidity: true,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: true,
            afterRemoveLiquidity: false,
            beforeSwap: false,
            afterSwap: false,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    /// @notice Accepts an initial mint or a rebalance leg of an authorized execution.
    function beforeAddLiquidity(
        address sender,
        PoolKey calldata key,
        ModifyLiquidityParams calldata params,
        bytes calldata hookData
    ) external returns (bytes4) {
        _authorize(sender, key, params, hookData, true);
        return IHooks.beforeAddLiquidity.selector;
    }

    /// @notice Accepts a rebalance leg or the LP's emergency exit of an authorized execution.
    function beforeRemoveLiquidity(
        address sender,
        PoolKey calldata key,
        ModifyLiquidityParams calldata params,
        bytes calldata hookData
    ) external returns (bytes4) {
        _authorize(sender, key, params, hookData, false);
        return IHooks.beforeRemoveLiquidity.selector;
    }

    function _authorize(
        address sender,
        PoolKey calldata key,
        ModifyLiquidityParams calldata params,
        bytes calldata hookData,
        bool isAdd
    ) private {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
        // PositionManager is the PoolManager caller for every managed position action.
        if (sender != POSITION_MANAGER) revert UnsupportedSender(sender);
        if (hookData.length != HOOK_DATA_LENGTH) revert InvalidHookData();

        (address vault, bytes32 executionId, uint8 rawAction) = abi.decode(hookData, (address, bytes32, uint8));
        if (rawAction > uint8(LiquidityAction.Exit)) revert UnknownAction(rawAction);

        LiquidityAction action = LiquidityAction(rawAction);
        _requireAllowedAction(action, isAdd);

        LiquidityOperation memory operation = LiquidityOperation({
            vault: vault,
            poolId: key.toId(),
            action: action,
            executionId: executionId,
            tickLower: params.tickLower,
            tickUpper: params.tickUpper,
            liquidityDelta: params.liquidityDelta
        });
        _requireRegistryApproval(operation);
        emit LiquidityModificationAuthorized(
            operation.vault,
            operation.poolId,
            operation.action,
            operation.executionId,
            operation.tickLower,
            operation.tickUpper,
            operation.liquidityDelta
        );
    }

    /// @dev Initial mint and rebalance additions; rebalance removals and LP exits. Exit approvals
    ///      cannot create liquidity, and initial-mint approvals cannot withdraw it.
    function _requireAllowedAction(LiquidityAction action, bool isAdd) private pure {
        bool allowed = isAdd
            ? (action == LiquidityAction.InitialMint || action == LiquidityAction.Rebalance)
            : (action == LiquidityAction.Rebalance || action == LiquidityAction.Exit);
        if (!allowed) revert ActionNotAllowed(action);
    }

    function _requireRegistryApproval(LiquidityOperation memory operation) private view {
        if (!AUTHORIZATION.isSupportedPool(operation.poolId)) revert UnsupportedPool(operation.poolId);
        if (!AUTHORIZATION.isRegisteredVault(operation.vault)) revert VaultNotRegistered(operation.vault);
        if (!AUTHORIZATION.isLiquidityOperationAuthorized(operation)) {
            revert LiquidityModificationNotAuthorized(operation.vault, operation.executionId);
        }
    }
}
