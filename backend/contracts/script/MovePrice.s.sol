// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {SwapParams} from "v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "v4-core/src/test/PoolSwapTest.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";

/// @notice Moves the demo pool away from the vault's range so the rebalance trigger fires.
/// @dev Usage: DEMO_TARGET_TICK=1500 forge script script/MovePrice.s.sol --rpc-url ... --broadcast
contract MovePrice is Script {
    using StateLibrary for IPoolManager;

    uint256 constant LP_KEY = 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d;

    function run() external {
        string memory json = vm.readFile("deployments/local.json");
        IPoolManager manager = IPoolManager(vm.parseJsonAddress(json, ".poolManager"));
        PoolSwapTest router = PoolSwapTest(vm.parseJsonAddress(json, ".swapRouter"));
        MockERC20 token0 = MockERC20(vm.parseJsonAddress(json, ".token0"));
        MockERC20 token1 = MockERC20(vm.parseJsonAddress(json, ".token1"));
        int24 tickSpacing = int24(vm.parseJsonInt(json, ".tickSpacing"));
        uint24 fee = uint24(uint256(vm.parseJsonInt(json, ".fee")));
        address hook = vm.parseJsonAddress(json, ".hook");

        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: fee,
            tickSpacing: tickSpacing,
            hooks: IHooks(hook)
        });
        PoolId poolId = key.toId();

        (uint160 sqrtPriceX96,,,) = manager.getSlot0(poolId);
        int24 currentTick = TickMath.getTickAtSqrtPrice(sqrtPriceX96);
        int24 targetTick = int24(vm.envOr("DEMO_TARGET_TICK", int256(1500)));
        bool zeroForOne = targetTick < currentTick;
        uint160 targetSqrt = TickMath.getSqrtPriceAtTick(targetTick);

        vm.startBroadcast(LP_KEY);
        token0.approve(address(router), type(uint256).max);
        token1.approve(address(router), type(uint256).max);
        router.swap(
            key,
            SwapParams({zeroForOne: zeroForOne, amountSpecified: -1e20, sqrtPriceLimitX96: targetSqrt}),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
        vm.stopBroadcast();

        _logTicks(manager, poolId, currentTick);
    }

    function _logTicks(IPoolManager manager, PoolId poolId, int24 previous) private view {
        (uint160 afterSqrt,,,) = manager.getSlot0(poolId);
        console2.log("previous tick", int256(previous));
        console2.log("new tick     ", int256(TickMath.getTickAtSqrtPrice(afterSqrt)));
    }
}
