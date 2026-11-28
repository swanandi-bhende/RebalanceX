// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";

import {PortfolioAuthorizationRegistry} from "./PortfolioAuthorizationRegistry.sol";
import {LiquidityAction} from "./interfaces/IRebalanceXAuthorization.sol";
import {LiquidityMathLib} from "./libraries/LiquidityMathLib.sol";
import {PortfolioExecutionLib} from "./libraries/PortfolioExecutionLib.sol";
import {PortfolioTypes} from "./portfolio/PortfolioTypes.sol";
import {PortfolioVaultLayout, PortfolioVaultStorage} from "./portfolio/PortfolioVaultStorage.sol";

/// @dev Minimal PositionManager surface used by plan execution.
interface IPositionManagerExecution {
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;
    function nextTokenId() external view returns (uint256);
}

/// @dev The three vault getters this module needs that are not part of the shared layout.
interface IPortfolioVaultExecutionView {
    function portfolioId() external view returns (bytes32);
    function positionManager() external view returns (address);
    function authorizationRegistry() external view returns (address);
}

/// @dev Same selectors as `IPortfolioExecution` and `IPortfolioVault`, so reverts are indistinguishable
///      from a call that never left the vault.
error Unauthorized();
error InvalidStatus();
error DeadlineTooLong();
error LengthMismatch();
error PoolNotEnabled(bytes32 poolId);
error InvalidPosition(uint8 index);

/// @title PortfolioExecutionModule
/// @notice Delegatecall target holding the whole plan-execution path of `PortfolioVault`.
/// @dev The vault forwards its own calldata here, so `address(this)`, `msg.sender` and storage are the
///      vault's: the module executes as the vault, custodies nothing itself, and cannot be called
///      directly for any effect (its own storage has no coordinator, so a direct call reverts).
///      Storage is reached through the shared slot-0 layout; the module reads `portfolioId`,
///      `positionManager` and `authorizationRegistry` through the vault's public getters.
contract PortfolioExecutionModule {
    using StateLibrary for IPoolManager;

    uint64 private constant MAX_DEADLINE_WINDOW = 30 minutes;
    /// @dev Minimum-out band: each decreasing leg must return at least 99 % of the capital the
    ///      position held at the live price. Max-in comes from the plan's declared amounts, which the
    ///      mandate bounded against the worst-case capital demand.
    uint16 private constant MIN_OUT_BPS = 9_900;

    event PlanExecuted(bytes32 indexed portfolioId, bytes32 executionId, uint256 activeRoundId);
    event ExecutionClosed(bytes32 indexed portfolioId, bytes32 executionId);

    /// @notice Execute every leg of an approved plan in one PositionManager batch.
    /// @dev Order: revalidate the round lock and every binding, derive per-slot inputs, open one
    ///      single-use authorization context listing every decreasing and minting leg, submit ONE
    ///      `modifyLiquidities` call (all decreases, all mints, all burns, both settlements), close the
    ///      context, and only then reconcile custody state. A revert anywhere in the batch reverts the
    ///      whole transaction, so no leg stays committed and no state below runs.
    function executePlan(PortfolioTypes.PortfolioPlan calldata plan, uint64 deadline)
        external
        returns (bytes32 executionId)
    {
        PortfolioVaultStorage storage s = PortfolioVaultLayout.load();
        if (msg.sender != s.coordinator) revert Unauthorized();
        if (s.status != PortfolioTypes.Status.Active) revert InvalidStatus();
        if (s.activeRoundId == 0 || plan.roundId != s.activeRoundId) revert InvalidStatus();
        if (deadline > block.timestamp + MAX_DEADLINE_WINDOW) revert DeadlineTooLong();

        uint256 count = s.positions.length;
        if (count == 0 || plan.positions.length != count) revert LengthMismatch();
        if (
            plan.portfolioId != IPortfolioVaultExecutionView(address(this)).portfolioId()
                || plan.portfolioVersion != s.version
        ) {
            revert InvalidStatus();
        }
        if (plan.membershipVersion != s.membershipVersion || plan.membershipHash != s.membershipHash) {
            revert InvalidStatus();
        }

        address positionManager = IPortfolioVaultExecutionView(address(this)).positionManager();
        PortfolioExecutionLib.Inputs memory inputs = _inputs(plan, s);

        address authorizationRegistry = IPortfolioVaultExecutionView(address(this)).authorizationRegistry();
        executionId = PortfolioAuthorizationRegistry(authorizationRegistry)
            .openExecution(LiquidityAction.Rebalance, PortfolioExecutionLib.authLegs(inputs));

        (bytes memory actions, bytes[] memory params, uint256[] memory newTokenIds) = PortfolioExecutionLib.build(
            inputs, address(this), executionId, IPositionManagerExecution(positionManager).nextTokenId()
        );

        IPositionManagerExecution(positionManager).modifyLiquidities(abi.encode(actions, params), deadline);
        PortfolioAuthorizationRegistry(authorizationRegistry).closeExecution();

        for (uint256 i; i < count; ++i) {
            PortfolioTypes.Position storage position = s.positions[i];
            position.tokenId = newTokenIds[i];
            position.tickLower = inputs.lower[i];
            position.tickUpper = inputs.upper[i];
            position.liquidity = inputs.liquidity[i];
            position.epoch += 1;
        }
        s.membershipVersion += 1;
        s.membershipHash = _membershipHash(s, count, newTokenIds);

        bytes32 portfolioId = IPortfolioVaultExecutionView(address(this)).portfolioId();
        emit PlanExecuted(portfolioId, executionId, s.activeRoundId);
        emit ExecutionClosed(portfolioId, executionId);
    }

    /// @dev Same digest as the vault's own `computeMembershipHash`, computed from the executed ids.
    function _membershipHash(PortfolioVaultStorage storage s, uint256 count, uint256[] memory newTokenIds)
        private
        view
        returns (bytes32)
    {
        bytes32[] memory poolIds = new bytes32[](count);
        uint256[] memory tokenIds = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            poolIds[i] = PoolId.unwrap(s.positions[i].poolId);
            tokenIds[i] = newTokenIds[i];
        }
        return keccak256(abi.encode(poolIds, tokenIds, s.childVaults));
    }

    /// @dev Live per-slot inputs: current custody state, the registered pool key, and the minimum-out
    ///      band derived from the capital each position holds at the current price.
    function _inputs(PortfolioTypes.PortfolioPlan calldata plan, PortfolioVaultStorage storage s)
        private
        view
        returns (PortfolioExecutionLib.Inputs memory inputs)
    {
        uint256 count = s.positions.length;
        inputs = PortfolioExecutionLib.newInputs(count);
        inputs = PortfolioExecutionLib.planTargets(
            plan.positions, count, s.riskBudget.maxAmount0PerPosition, s.riskBudget.maxAmount1PerPosition, inputs
        );

        for (uint256 i; i < count; ++i) {
            PortfolioTypes.Position storage position = s.positions[i];
            inputs.poolIds[i] = PoolId.unwrap(position.poolId);
            inputs.tokenIds[i] = position.tokenId;
            inputs.oldLower[i] = position.tickLower;
            inputs.oldUpper[i] = position.tickUpper;
            inputs.oldLiquidity[i] = position.liquidity;
            if (!s.registry.isPoolEnabled(position.poolId)) revert PoolNotEnabled(PoolId.unwrap(position.poolId));
            inputs.keys[i] = s.registry.poolConfig(position.poolId).key;

            (uint160 sqrtPriceX96,,,) = IPoolManager(s.registry.poolManager()).getSlot0(position.poolId);
            (uint256 expected0, uint256 expected1) = LiquidityMathLib.amountsForLiquidity(
                sqrtPriceX96, position.tickLower, position.tickUpper, position.liquidity
            );
            inputs.amount0Min[i] = uint128((expected0 * MIN_OUT_BPS) / 10_000);
            inputs.amount1Min[i] = uint128((expected1 * MIN_OUT_BPS) / 10_000);
        }
    }
}
