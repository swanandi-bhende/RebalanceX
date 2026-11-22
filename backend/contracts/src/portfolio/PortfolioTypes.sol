// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";

/// @notice Shared V2 portfolio data model.
/// @dev A portfolio is one LP-owned management relationship. Each position inside it stays
///      individually identifiable by vault, mandate, pool, PositionManager token id and range.
///      Positions are single-pool and single-NFT; the portfolio owns them all so that one
///      `modifyLiquidities` batch can move capital across pools without ERC20 transfers.
library PortfolioTypes {
    /// @notice Lifecycle of the LP relationship.
    /// @dev None is the zero value so an unregistered portfolio can never look Active.
    enum Status {
        None,
        Active,
        Paused,
        Exiting,
        Closed
    }

    /// @notice One managed position.
    /// @dev `vault` is the custody contract for this position. Today that is the portfolio vault
    ///      itself; it is stored per position so a future external child vault can be added without
    ///      changing the identity tuple. `mandateId` is the portfolio mandate governing the position.
    struct Position {
        bytes32 positionId;
        address vault;
        bytes32 mandateId;
        PoolId poolId;
        address currency0;
        address currency1;
        uint256 tokenId;
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint32 epoch;
        uint16 targetWeightBps;
    }

    /// @notice Portfolio-level risk budgets. Token-unit caps need no oracle; weight deviation is
    ///         only meaningful for positions that share a currency pair.
    struct RiskBudget {
        uint128 maxAmount0PerPosition;
        uint128 maxAmount1PerPosition;
        uint256 maxPortfolioAmount0;
        uint256 maxPortfolioAmount1;
        uint16 maxTurnoverBps;
        uint16 maxWeightDeviationBps;
        uint8 maxPositions;
    }

    /// @notice A pool approved for V2 portfolios.
    /// @dev The full `PoolKey` is stored because a pool id alone does not prove which hook or fee
    ///      tier was initialized. `initialized` is set only after the registry confirmed the pool
    ///      exists in the PoolManager; a supported pool must also be currently enabled.
    struct PoolConfig {
        PoolKey key;
        bool supported;
        bool initialized;
        uint64 registeredAt;
        uint64 updatedAt;
    }

    /// @notice Allocation configuration. `targetWeightBps` has one entry per position and is empty
    ///         until the LP sets it; the sum must be 10,000 when set.
    struct Allocation {
        uint16[] targetWeightBps;
        uint16 maxWeightDeviationBps;
        uint32 updatedAt;
    }

    /// @notice Portfolio-level keeper competition settings.
    struct Competition {
        uint32 proposalWindowSeconds;
        uint32 cooldownSeconds;
        uint32 widthWeight;
        uint32 centerWeight;
        uint32 rewardWeight;
        uint256 maxKeeperReward;
    }

    /// @notice Read-only portfolio snapshot.
    struct PortfolioView {
        bytes32 portfolioId;
        address owner;
        bytes32 mandateId;
        Status status;
        uint32 version;
        uint32 membershipVersion;
        bytes32 membershipHash;
        uint64 createdAt;
        uint64 updatedAt;
        uint256 activeRoundId;
        uint8 positionCount;
    }

    /// @notice One position inside a keeper plan.
    struct PositionPlan {
        uint8 slot;
        int24 tickLower;
        int24 tickUpper;
        uint24 maxTickDrift;
        uint16 targetWeightBps;
    }

    /// @notice A complete portfolio plan submitted by a keeper.
    /// @dev The membership hash and versions bind the plan to the portfolio state it was scored
    ///      against; any structural or mandate change makes the plan stale.
    struct PortfolioPlan {
        uint32 mandateVersion;
        uint32 membershipVersion;
        bytes32 membershipHash;
        PositionPlan[] positions;
        uint256 requestedReward;
        uint64 deadline;
    }

    /// @notice Controller-initiated capital reallocation between two positions of one portfolio.
    /// @dev Both positions are slots of this portfolio, so the source and destination custody
    ///      contract, LP owner and token pair are the same by construction; the vault still checks
    ///      them explicitly. No ERC20 transfer, recipient or external target is involved: the batch
    ///      decreases liquidity on the source position and increases it on the destination.
    struct AllocationRequest {
        uint8 sourceSlot;
        uint8 destinationSlot;
        uint128 sourceLiquidity;
        uint128 destinationLiquidity;
        uint128 amount0Min;
        uint128 amount1Min;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    /// @notice Initial multi-position mint request. One entry per position, all in one batch.
    struct MintRequest {
        PoolKey[] keys;
        int24[] tickLower;
        int24[] tickUpper;
        uint128[] liquidity;
        uint128[] amount0Max;
        uint128[] amount1Max;
    }

    /// @notice One liquidity leg presented to the authorization registry.
    struct Leg {
        PoolId poolId;
        int24 tickLower;
        int24 tickUpper;
        int256 liquidityDelta;
    }
}
