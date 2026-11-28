// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";

import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";

/// @title PortfolioExecutionLib
/// @notice Batch construction for one atomic portfolio plan execution.
/// @dev A linked library so `PortfolioVault` keeps EIP-170 headroom. Callers pass primitive arrays
///      (never `Position` structs) so the vault never pays for repeated 12-slot memory copies.
///      Action ids are the v4-periphery `Actions` values the V1 vault already uses:
///      `INCREASE_LIQUIDITY = 0x00`, `DECREASE_LIQUIDITY = 0x01`, `MINT_POSITION = 0x02`,
///      `BURN_POSITION = 0x03`, `CLOSE_CURRENCY = 0x12`.
library PortfolioExecutionLib {
    uint8 internal constant INCREASE_LIQUIDITY = 0x00;
    uint8 internal constant DECREASE_LIQUIDITY = 0x01;
    uint8 internal constant MINT_POSITION = 0x02;
    uint8 internal constant BURN_POSITION = 0x03;
    uint8 internal constant CLOSE_CURRENCY = 0x12;

    /// @dev Tick bounds of the pinned v4-core `TickMath`, repeated so the library stays pure.
    int24 internal constant MIN_TICK = -887_272;
    int24 internal constant MAX_TICK = 887_272;

    error InvalidPosition(uint8 index);

    /// @notice Per-slot execution inputs, all indexed by slot.
    struct Inputs {
        bytes32[] poolIds;
        PoolKey[] keys;
        uint256[] tokenIds;
        int24[] oldLower;
        int24[] oldUpper;
        uint128[] oldLiquidity;
        int24[] lower;
        int24[] upper;
        uint128[] liquidity;
        uint128[] amount0Max;
        uint128[] amount1Max;
        uint128[] amount0Min;
        uint128[] amount1Min;
    }

    /// @notice Every liquidity modification the batch will produce, in the order it happens.
    /// @dev One decreasing leg per funded slot and one minting leg per target slot. A burn that
    ///      follows a full decrease emits no hook operation, so it needs no declared leg.
    function authLegs(Inputs memory data) public pure returns (PortfolioTypes.Leg[] memory legs) {
        uint256 count = data.tokenIds.length;
        uint256 size;
        for (uint256 i; i < count; ++i) {
            if (data.oldLiquidity[i] != 0) size += 1;
            if (data.liquidity[i] != 0) size += 1;
        }

        legs = new PortfolioTypes.Leg[](size);
        uint256 k;
        for (uint256 i; i < count; ++i) {
            if (data.oldLiquidity[i] != 0) {
                legs[k++] = PortfolioTypes.Leg({
                    poolId: PoolId.wrap(data.poolIds[i]),
                    tickLower: data.oldLower[i],
                    tickUpper: data.oldUpper[i],
                    liquidityDelta: -int256(uint256(data.oldLiquidity[i]))
                });
            }
            if (data.liquidity[i] != 0) {
                legs[k++] = PortfolioTypes.Leg({
                    poolId: PoolId.wrap(data.poolIds[i]),
                    tickLower: data.lower[i],
                    tickUpper: data.upper[i],
                    liquidityDelta: int256(uint256(data.liquidity[i]))
                });
            }
        }
    }

    /// @notice Encode the single PositionManager batch for a validated plan.
    /// @dev Order: every DECREASE_LIQUIDITY, every MINT_POSITION, every BURN_POSITION (all old
    ///      positions are empty by then), then one CLOSE_CURRENCY per currency. Settlement always
    ///      targets `vault`, so no recipient is caller-supplied, and every leg sits in one
    ///      `modifyLiquidities` call, so any revert rolls the whole portfolio back.
    ///      `newTokenIds` holds one id per slot after the batch.
    function build(Inputs memory data, address vault, bytes32 executionId, uint256 firstTokenId)
        public
        pure
        returns (bytes memory actions, bytes[] memory params, uint256[] memory newTokenIds)
    {
        uint256 count = data.tokenIds.length;
        bytes memory hookData = abi.encode(vault, executionId, uint8(1)); // LiquidityAction.Rebalance
        newTokenIds = new uint256[](count);

        uint256 size = 2; // two CLOSE_CURRENCY actions
        for (uint256 i; i < count; ++i) {
            if (data.oldLiquidity[i] != 0) size += 2; // decrease + burn
            if (data.liquidity[i] != 0) size += 1; // mint
        }
        params = new bytes[](size);
        uint256 cursor;
        uint256 nextTokenId = firstTokenId;

        for (uint256 i; i < count; ++i) {
            if (data.oldLiquidity[i] == 0) continue;
            actions = abi.encodePacked(actions, DECREASE_LIQUIDITY);
            params[cursor++] = abi.encode(
                data.tokenIds[i], uint256(data.oldLiquidity[i]), data.amount0Min[i], data.amount1Min[i], hookData
            );
        }

        for (uint256 i; i < count; ++i) {
            if (data.liquidity[i] == 0) continue;
            actions = abi.encodePacked(actions, MINT_POSITION);
            params[cursor++] = _mintParam(data, i, vault, hookData);
            newTokenIds[i] = nextTokenId++;
        }

        for (uint256 i; i < count; ++i) {
            if (data.oldLiquidity[i] == 0) continue;
            actions = abi.encodePacked(actions, BURN_POSITION);
            params[cursor++] = abi.encode(data.tokenIds[i], uint128(0), uint128(0), bytes(""));
        }

        actions = abi.encodePacked(actions, CLOSE_CURRENCY, CLOSE_CURRENCY);
        params[cursor++] = abi.encode(data.keys[0].currency0);
        params[cursor] = abi.encode(data.keys[0].currency1);
    }

    /// @notice Validate one approved plan against the current slot vector and fill its targets.
    /// @dev Returns the filled record: this is a linked library, so an `Inputs memory` argument is
    ///      decoded into the library's own memory and in-place writes would never reach the caller.
    ///      Reverts with the vault's own error selectors, so callers see a single error surface.
    function planTargets(
        PortfolioTypes.PositionPlan[] memory plan,
        uint256 count,
        uint128 maxAmount0,
        uint128 maxAmount1,
        Inputs memory data
    ) public pure returns (Inputs memory) {
        bool[] memory seen = new bool[](count);
        for (uint256 i; i < plan.length; ++i) {
            PortfolioTypes.PositionPlan memory leg = plan[i];
            uint8 slot = leg.slot;
            if (slot >= count || seen[slot]) revert InvalidPosition(slot);
            seen[slot] = true;
            if (leg.tickLower >= leg.tickUpper || leg.tickLower < MIN_TICK || leg.tickUpper > MAX_TICK) {
                revert InvalidPosition(slot);
            }
            // A plan leg always leaves liquidity behind; closing a slot is `exitAll`'s job.
            if (leg.targetLiquidity == 0) revert InvalidPosition(slot);
            if (leg.amount0 > maxAmount0 || leg.amount1 > maxAmount1) revert InvalidPosition(slot);

            data.lower[slot] = leg.tickLower;
            data.upper[slot] = leg.tickUpper;
            data.liquidity[slot] = leg.targetLiquidity;
            data.amount0Max[slot] = leg.amount0;
            data.amount1Max[slot] = leg.amount1;
        }
        return data;
    }

    /// @notice Allocate one `Inputs` record with one array per slot field.
    function newInputs(uint256 count) public pure returns (Inputs memory data) {
        data.poolIds = new bytes32[](count);
        data.keys = new PoolKey[](count);
        data.tokenIds = new uint256[](count);
        data.oldLower = new int24[](count);
        data.oldUpper = new int24[](count);
        data.oldLiquidity = new uint128[](count);
        data.lower = new int24[](count);
        data.upper = new int24[](count);
        data.liquidity = new uint128[](count);
        data.amount0Max = new uint128[](count);
        data.amount1Max = new uint128[](count);
        data.amount0Min = new uint128[](count);
        data.amount1Min = new uint128[](count);
    }

    function _mintParam(Inputs memory data, uint256 i, address vault, bytes memory hookData)
        private
        pure
        returns (bytes memory)
    {
        return abi.encode(
            data.keys[i],
            data.lower[i],
            data.upper[i],
            uint256(data.liquidity[i]),
            data.amount0Max[i],
            data.amount1Max[i],
            vault,
            hookData
        );
    }
}
