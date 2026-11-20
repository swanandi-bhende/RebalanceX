// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {FullMath} from "v4-core/src/libraries/FullMath.sol";
import {FixedPoint96} from "v4-core/src/libraries/FixedPoint96.sol";

/// @title LiquidityMathLib
/// @notice Token amounts backing a liquidity position at a given price.
/// @dev A linked library so the coordinator stays inside the EIP-170 size limit. Pure: the result
///      depends only on the price, range and liquidity supplied.
library LiquidityMathLib {
    /// @notice Token amounts returned by removing `liquidity` from [tickLower, tickUpper] at
    ///         `sqrtPriceX96`. Used only to derive LP-configured minimum amounts out.
    function amountsForLiquidity(uint160 sqrtPriceX96, int24 tickLower, int24 tickUpper, uint128 liquidity)
        public
        pure
        returns (uint256 amount0, uint256 amount1)
    {
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(tickUpper);
        return _amounts(sqrtPriceX96, sqrtLower, sqrtUpper, liquidity);
    }

    function _amounts(uint160 sqrtPriceX96, uint160 sqrtLower, uint160 sqrtUpper, uint128 liquidity)
        private
        pure
        returns (uint256 amount0, uint256 amount1)
    {
        if (sqrtLower > sqrtUpper) (sqrtLower, sqrtUpper) = (sqrtUpper, sqrtLower);

        if (sqrtPriceX96 <= sqrtLower) {
            amount0 = FullMath.mulDiv(uint256(liquidity) << FixedPoint96.RESOLUTION, sqrtUpper - sqrtLower, sqrtUpper)
                / sqrtLower;
        } else if (sqrtPriceX96 < sqrtUpper) {
            amount0 = FullMath.mulDiv(
                    uint256(liquidity) << FixedPoint96.RESOLUTION, sqrtUpper - sqrtPriceX96, sqrtUpper
                ) / sqrtPriceX96;
            amount1 = FullMath.mulDiv(liquidity, sqrtPriceX96 - sqrtLower, FixedPoint96.Q96);
        } else {
            amount1 = FullMath.mulDiv(liquidity, sqrtUpper - sqrtLower, FixedPoint96.Q96);
        }
    }
}
