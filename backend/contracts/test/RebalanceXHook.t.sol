// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";
import {RebalanceXHook} from "../src/RebalanceXHook.sol";

contract RebalanceXHookTest is Test {
    RebalanceXHook hook;
    address poolManager = makeAddr("poolManager");

    function setUp() public {
        hook = new RebalanceXHook(IPoolManager(poolManager));
    }

    function test_PermissionsMatchFlags() public view {
        Hooks.Permissions memory p = hook.getHookPermissions();
        assertFalse(p.beforeInitialize);
        assertFalse(p.afterInitialize);
        assertTrue(p.beforeAddLiquidity);
        assertFalse(p.afterAddLiquidity);
        assertTrue(p.beforeRemoveLiquidity);
        assertFalse(p.afterRemoveLiquidity);
        assertFalse(p.beforeSwap);
        assertFalse(p.afterSwap);
        assertFalse(p.beforeSwapReturnDelta);
        assertFalse(p.afterSwapReturnDelta);
        assertFalse(p.afterAddLiquidityReturnDelta);
        assertFalse(p.afterRemoveLiquidityReturnDelta);
    }

    function test_CallbacksRejectNonPoolManager() public {
        PoolKey memory key;
        ModifyLiquidityParams memory params;

        vm.expectRevert(RebalanceXHook.NotPoolManager.selector);
        hook.beforeAddLiquidity(address(this), key, params, "");

        vm.expectRevert(RebalanceXHook.NotPoolManager.selector);
        hook.beforeRemoveLiquidity(address(this), key, params, "");
    }
}
