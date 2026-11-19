// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";
import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {
    IRebalanceXAuthorization,
    LiquidityAction,
    LiquidityOperation
} from "../src/interfaces/IRebalanceXAuthorization.sol";
import {MockAuthorization} from "./mocks/MockAuthorization.sol";

contract RebalanceXHookTest is Test {
    RebalanceXHook hook;
    MockAuthorization authorization;
    PoolKey key;

    address poolManager = makeAddr("poolManager");
    address positionManager = makeAddr("positionManager");
    address vault = makeAddr("vault");
    address stranger = makeAddr("stranger");

    bytes32 executionId = keccak256("execution-1");
    int24 tickLower = -600;
    int24 tickUpper = 600;
    int256 liquidityDelta = 1e18;

    function setUp() public {
        authorization = new MockAuthorization();
        hook = new RebalanceXHook(IPoolManager(poolManager), positionManager, authorization);

        key = PoolKey({
            currency0: Currency.wrap(address(0x1000)),
            currency1: Currency.wrap(address(0x2000)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });

        authorization.setSupportedPool(key.toId(), true);
        authorization.setRegisteredVault(vault, true);
    }

    function _params(int256 delta) internal view returns (ModifyLiquidityParams memory) {
        return
            ModifyLiquidityParams({tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: delta, salt: bytes32(0)});
    }

    function _hookData(LiquidityAction action) internal view returns (bytes memory) {
        return abi.encode(vault, executionId, action);
    }

    function _operation(LiquidityAction action, int256 delta) internal view returns (LiquidityOperation memory) {
        return LiquidityOperation({
            vault: vault,
            poolId: key.toId(),
            action: action,
            executionId: executionId,
            tickLower: tickLower,
            tickUpper: tickUpper,
            liquidityDelta: delta
        });
    }

    function _setAuthorized(LiquidityAction action, int256 delta, bool authorized) internal {
        authorization.setOperationAuthorized(_operation(action, delta), authorized);
    }

    function _expectAuthorized(LiquidityAction action, bool isAdd) internal {
        int256 delta = isAdd ? liquidityDelta : -liquidityDelta;
        _setAuthorized(action, delta, true);

        vm.expectEmit(true, true, false, true, address(hook));
        emit RebalanceXHook.LiquidityModificationAuthorized(
            vault, key.toId(), action, executionId, tickLower, tickUpper, delta
        );

        vm.prank(poolManager);
        if (isAdd) {
            bytes4 selector = hook.beforeAddLiquidity(positionManager, key, _params(delta), _hookData(action));
            assertEq(selector, IHooks.beforeAddLiquidity.selector, "add selector");
        } else {
            bytes4 selector = hook.beforeRemoveLiquidity(positionManager, key, _params(delta), _hookData(action));
            assertEq(selector, IHooks.beforeRemoveLiquidity.selector, "remove selector");
        }
    }

    function test_PermissionsAreExactlyLiquidityGuardrails() public view {
        Hooks.Permissions memory p = hook.getHookPermissions();
        assertTrue(p.beforeAddLiquidity);
        assertTrue(p.beforeRemoveLiquidity);
        assertFalse(p.afterAddLiquidity);
        assertFalse(p.afterRemoveLiquidity);
        assertFalse(p.beforeInitialize);
        assertFalse(p.afterInitialize);
        assertFalse(p.beforeSwap);
        assertFalse(p.afterSwap);
        assertFalse(p.beforeDonate);
        assertFalse(p.afterDonate);
        assertFalse(p.beforeSwapReturnDelta);
        assertFalse(p.afterSwapReturnDelta);
        assertFalse(p.afterAddLiquidityReturnDelta);
        assertFalse(p.afterRemoveLiquidityReturnDelta);
    }

    function test_ConstructorRejectsZeroAddresses() public {
        vm.expectRevert(RebalanceXHook.InvalidConfiguration.selector);
        new RebalanceXHook(IPoolManager(address(0)), positionManager, authorization);

        vm.expectRevert(RebalanceXHook.InvalidConfiguration.selector);
        new RebalanceXHook(IPoolManager(poolManager), address(0), authorization);

        vm.expectRevert(RebalanceXHook.InvalidConfiguration.selector);
        new RebalanceXHook(IPoolManager(poolManager), positionManager, IRebalanceXAuthorization(address(0)));
    }

    function test_AddLiquidity_AuthorizedInitialMint() public {
        _expectAuthorized(LiquidityAction.InitialMint, true);
    }

    function test_AddLiquidity_AuthorizedRebalance() public {
        _expectAuthorized(LiquidityAction.Rebalance, true);
    }

    function test_RemoveLiquidity_AuthorizedRebalance() public {
        _expectAuthorized(LiquidityAction.Rebalance, false);
    }

    function test_RemoveLiquidity_AuthorizedExit() public {
        _expectAuthorized(LiquidityAction.Exit, false);
    }

    function test_AddLiquidity_RevertsForNonPoolManager() public {
        _setAuthorized(LiquidityAction.InitialMint, liquidityDelta, true);
        vm.expectRevert(RebalanceXHook.NotPoolManager.selector);
        hook.beforeAddLiquidity(positionManager, key, _params(liquidityDelta), _hookData(LiquidityAction.InitialMint));
    }

    function test_RemoveLiquidity_RevertsForNonPoolManager() public {
        _setAuthorized(LiquidityAction.Exit, -liquidityDelta, true);
        vm.expectRevert(RebalanceXHook.NotPoolManager.selector);
        hook.beforeRemoveLiquidity(positionManager, key, _params(-liquidityDelta), _hookData(LiquidityAction.Exit));
    }

    function test_RevertsForUnexpectedSender() public {
        _setAuthorized(LiquidityAction.InitialMint, liquidityDelta, true);
        vm.prank(poolManager);
        vm.expectRevert(abi.encodeWithSelector(RebalanceXHook.UnsupportedSender.selector, stranger));
        hook.beforeAddLiquidity(stranger, key, _params(liquidityDelta), _hookData(LiquidityAction.InitialMint));
    }

    function test_AddLiquidity_RevertsWhenOperationNotAuthorized() public {
        _setAuthorized(LiquidityAction.InitialMint, liquidityDelta, false);
        vm.prank(poolManager);
        vm.expectRevert(
            abi.encodeWithSelector(RebalanceXHook.LiquidityModificationNotAuthorized.selector, vault, executionId)
        );
        hook.beforeAddLiquidity(positionManager, key, _params(liquidityDelta), _hookData(LiquidityAction.InitialMint));
    }

    function test_RemoveLiquidity_RevertsWhenOperationNotAuthorized() public {
        _setAuthorized(LiquidityAction.Exit, -liquidityDelta, false);
        vm.prank(poolManager);
        vm.expectRevert(
            abi.encodeWithSelector(RebalanceXHook.LiquidityModificationNotAuthorized.selector, vault, executionId)
        );
        hook.beforeRemoveLiquidity(positionManager, key, _params(-liquidityDelta), _hookData(LiquidityAction.Exit));
    }

    function test_AddLiquidity_RevertsForExitAction() public {
        _setAuthorized(LiquidityAction.Exit, liquidityDelta, true);
        vm.prank(poolManager);
        vm.expectRevert(abi.encodeWithSelector(RebalanceXHook.ActionNotAllowed.selector, LiquidityAction.Exit));
        hook.beforeAddLiquidity(positionManager, key, _params(liquidityDelta), _hookData(LiquidityAction.Exit));
    }

    function test_RemoveLiquidity_RevertsForInitialMintAction() public {
        _setAuthorized(LiquidityAction.InitialMint, -liquidityDelta, true);
        vm.prank(poolManager);
        vm.expectRevert(abi.encodeWithSelector(RebalanceXHook.ActionNotAllowed.selector, LiquidityAction.InitialMint));
        hook.beforeRemoveLiquidity(
            positionManager, key, _params(-liquidityDelta), _hookData(LiquidityAction.InitialMint)
        );
    }

    function test_AddLiquidity_RevertsForUnsupportedPool() public {
        authorization.setSupportedPool(key.toId(), false);
        _setAuthorized(LiquidityAction.InitialMint, liquidityDelta, true);
        vm.prank(poolManager);
        vm.expectRevert(abi.encodeWithSelector(RebalanceXHook.UnsupportedPool.selector, key.toId()));
        hook.beforeAddLiquidity(positionManager, key, _params(liquidityDelta), _hookData(LiquidityAction.InitialMint));
    }

    function test_AddLiquidity_RevertsForUnregisteredVault() public {
        authorization.setRegisteredVault(vault, false);
        _setAuthorized(LiquidityAction.InitialMint, liquidityDelta, true);
        vm.prank(poolManager);
        vm.expectRevert(abi.encodeWithSelector(RebalanceXHook.VaultNotRegistered.selector, vault));
        hook.beforeAddLiquidity(positionManager, key, _params(liquidityDelta), _hookData(LiquidityAction.InitialMint));
    }

    function test_RevertsForUnknownAction() public {
        vm.prank(poolManager);
        vm.expectRevert(abi.encodeWithSelector(RebalanceXHook.UnknownAction.selector, uint8(3)));
        hook.beforeAddLiquidity(positionManager, key, _params(liquidityDelta), abi.encode(vault, executionId, uint8(3)));
    }

    function test_RevertsForMalformedHookData() public {
        vm.prank(poolManager);
        vm.expectRevert(RebalanceXHook.InvalidHookData.selector);
        hook.beforeAddLiquidity(positionManager, key, _params(liquidityDelta), abi.encode(vault, executionId));
    }

    function test_AuthorizationIsBoundToRange() public {
        _setAuthorized(LiquidityAction.Rebalance, liquidityDelta, true);

        ModifyLiquidityParams memory otherRange = _params(liquidityDelta);
        otherRange.tickUpper = 1200;

        vm.prank(poolManager);
        vm.expectRevert(
            abi.encodeWithSelector(RebalanceXHook.LiquidityModificationNotAuthorized.selector, vault, executionId)
        );
        hook.beforeAddLiquidity(positionManager, key, otherRange, _hookData(LiquidityAction.Rebalance));
    }

    function test_AuthorizationIsBoundToExecutionId() public {
        _setAuthorized(LiquidityAction.Rebalance, liquidityDelta, true);
        bytes32 otherExecutionId = keccak256("other");

        vm.prank(poolManager);
        vm.expectRevert(
            abi.encodeWithSelector(RebalanceXHook.LiquidityModificationNotAuthorized.selector, vault, otherExecutionId)
        );
        hook.beforeAddLiquidity(
            positionManager,
            key,
            _params(liquidityDelta),
            abi.encode(vault, otherExecutionId, LiquidityAction.Rebalance)
        );
    }
}
