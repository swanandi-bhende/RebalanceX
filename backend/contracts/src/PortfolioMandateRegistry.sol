// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";

import {IPortfolioMandate} from "./interfaces/IPortfolioMandate.sol";
import {IPortfolioRegistry} from "./interfaces/IPortfolioRegistry.sol";
import {PortfolioAllocationLib} from "./portfolio/PortfolioAllocationLib.sol";
import {PortfolioPlanReasons} from "./portfolio/PortfolioPlanReasons.sol";
import {PortfolioTypes} from "./portfolio/PortfolioTypes.sol";

/// @dev Minimal portfolio custody surface the mandate needs.
interface IPortfolioMandateVault {
    function owner() external view returns (address);
    function status() external view returns (PortfolioTypes.Status);
    function version() external view returns (uint32);
    function membershipVersion() external view returns (uint32);
    function membershipHash() external view returns (bytes32);
    function positionCount() external view returns (uint8);
    function positionAt(uint8 slot) external view returns (PortfolioTypes.Position memory);
    function activeRoundId() external view returns (uint256);
    function coordinator() external view returns (address);
}

/// @title PortfolioMandateRegistry
/// @notice One enforceable rulebook per portfolio, owned by the portfolio's LP.
/// @dev The mandate constrains the portfolio as a set: position count, per-pool caps, portfolio-wide
///      token caps, per-position caps, permitted pools, weight targets and keeper limits. Every
///      limit is a token amount or a basis point — there is no oracle, price, or USD valuation.
///      The registry never holds tokens and never calls PositionManager. `validatePlan` is the
///      enforcement surface: it refuses any plan that exceeds a budget, names a non-permitted pool,
///      carries a stale version or asks for more than the reward cap.
///      Versioning: `version` starts at 1 and increments on every update. `PortfolioPlan` binds to
///      `mandateVersion`, `portfolioVersion` (vault config) and `membershipVersion`/`membershipHash`,
///      so any budget, pool, membership or vault-config change invalidates outstanding proposals.
contract PortfolioMandateRegistry is IPortfolioMandate {
    /// @dev Bounds array scanning in `validatePlan` and in updates.
    uint256 public constant MAX_PERMITTED_POOLS = 16;
    /// @dev Longest proposal, execution or cooldown window; keeps deadline arithmetic bounded.
    uint32 public constant MAX_WINDOW = 30 days;
    uint16 private constant MAX_BPS = 10_000;

    IPortfolioRegistry public immutable registry;

    mapping(bytes32 => PortfolioTypes.PortfolioMandate) private _mandates;

    struct Check {
        uint256 total0;
        uint256 total1;
        uint256 weightSum;
        uint256[] pool0;
        uint256[] pool1;
    }

    constructor(address registry_) {
        if (registry_ == address(0)) revert InvalidMandate();
        registry = IPortfolioRegistry(registry_);
    }

    // ------------------------------------------------------------------ LP lifecycle

    /// @notice Create the mandate for a registered portfolio. Only the portfolio's LP may call it.
    function createMandate(bytes32 portfolioId, PortfolioTypes.MandateParams calldata params) external {
        address vault = registry.vaultOf(portfolioId);
        if (vault == address(0)) revert PortfolioNotRegistered(portfolioId);
        if (msg.sender != IPortfolioMandateVault(vault).owner()) revert Unauthorized();
        if (_mandates[portfolioId].createdAt != 0) revert MandateAlreadyExists(portfolioId);

        _validateParams(params);

        PortfolioTypes.PortfolioMandate storage m = _mandates[portfolioId];
        m.portfolioId = portfolioId;
        m.owner = msg.sender;
        m.vault = vault;
        m.status = PortfolioTypes.Status.Active;
        m.version = 1;
        m.createdAt = uint64(block.timestamp);
        m.updatedAt = uint64(block.timestamp);
        _writeParams(m, params);

        emit MandateCreated(portfolioId, msg.sender, 1);
    }

    /// @notice Replace every constraint. Bumps `version`, invalidating all pending proposals.
    /// @dev Blocked while a portfolio round is open so an executing plan cannot be re-scored
    ///      against limits it was not validated with.
    function updateMandate(bytes32 portfolioId, PortfolioTypes.MandateParams calldata params) external {
        PortfolioTypes.PortfolioMandate storage m = _requireMandate(portfolioId);
        if (msg.sender != m.owner) revert Unauthorized();
        if (m.status == PortfolioTypes.Status.Closed) revert MandateAlreadyClosed(portfolioId);
        _requireIdle(m.vault);

        _validateParams(params);
        _writeParams(m, params);
        m.version += 1;
        m.updatedAt = uint64(block.timestamp);

        emit MandateUpdated(portfolioId, m.version);
    }

    /// @notice Stop new rounds and proposals. Withdrawals and LP exit stay available.
    function pauseMandate(bytes32 portfolioId) external {
        PortfolioTypes.PortfolioMandate storage m = _requireMandate(portfolioId);
        if (msg.sender != m.owner) revert Unauthorized();
        if (m.status != PortfolioTypes.Status.Active) revert InvalidStatus();
        _requireIdle(m.vault);

        m.status = PortfolioTypes.Status.Paused;
        m.updatedAt = uint64(block.timestamp);
        emit MandatePaused(portfolioId);
    }

    function resumeMandate(bytes32 portfolioId) external {
        PortfolioTypes.PortfolioMandate storage m = _requireMandate(portfolioId);
        if (msg.sender != m.owner) revert Unauthorized();
        if (m.status != PortfolioTypes.Status.Paused) revert InvalidStatus();
        _requireIdle(m.vault);

        m.status = PortfolioTypes.Status.Active;
        m.updatedAt = uint64(block.timestamp);
        emit MandateResumed(portfolioId);
    }

    /// @notice Terminate the mandate. Closed is terminal; LP exit never consults the mandate.
    function closeMandate(bytes32 portfolioId) external {
        PortfolioTypes.PortfolioMandate storage m = _requireMandate(portfolioId);
        if (msg.sender != m.owner) revert Unauthorized();
        if (m.status == PortfolioTypes.Status.Closed) revert MandateAlreadyClosed(portfolioId);
        _requireIdle(m.vault);

        m.status = PortfolioTypes.Status.Closed;
        m.updatedAt = uint64(block.timestamp);
        emit MandateClosed(portfolioId);
    }

    /// @notice Record a successful execution for cooldown accounting.
    /// @dev Only the portfolio's coordinator may call it; it can never move funds.
    function recordExecution(bytes32 portfolioId) external {
        PortfolioTypes.PortfolioMandate storage m = _requireMandate(portfolioId);
        if (m.status != PortfolioTypes.Status.Active) revert InvalidStatus();
        address coordinator_ = IPortfolioMandateVault(m.vault).coordinator();
        if (coordinator_ == address(0) || msg.sender != coordinator_) revert NotPortfolioCoordinator(msg.sender);

        m.lastExecutedAt = uint64(block.timestamp);
        emit ExecutionRecorded(portfolioId, m.lastExecutedAt);
    }

    // ------------------------------------------------------------------ reads

    function mandateOf(bytes32 portfolioId) external view override returns (PortfolioTypes.PortfolioMandate memory) {
        return _mandates[portfolioId];
    }

    function mandateVersionOf(bytes32 portfolioId) external view override returns (uint32) {
        return _mandates[portfolioId].version;
    }

    /// @notice Whether a proposal bound to `version` may still execute.
    function isVersionCurrent(bytes32 portfolioId, uint32 version) public view override returns (bool) {
        PortfolioTypes.PortfolioMandate storage m = _mandates[portfolioId];
        return m.status == PortfolioTypes.Status.Active && version != 0 && m.version == version;
    }

    function isPoolPermitted(bytes32 portfolioId, bytes32 poolId) public view override returns (bool) {
        (bool found,) = _poolIndex(_mandates[portfolioId], poolId);
        return found;
    }

    function poolLimitOf(bytes32 portfolioId, bytes32 poolId)
        external
        view
        override
        returns (PortfolioTypes.PoolLimit memory)
    {
        (bool found, uint256 index) = _poolIndex(_mandates[portfolioId], poolId);
        if (!found) return PortfolioTypes.PoolLimit({poolId: bytes32(0), maxAmount0: 0, maxAmount1: 0});
        return _mandates[portfolioId].poolLimits[index];
    }

    // ------------------------------------------------------------------ plan validation

    /// @notice Validate a complete plan against the mandate and current portfolio state.
    /// @dev Checks, in order: mandate/vault liveness, all three version bindings, reward cap,
    ///      deadline window, position count, slot uniqueness and range sanity, then the per-position,
    ///      per-pool and portfolio token budgets plus the weight band and weight sum.
    ///      `amount0`/`amount1` are the plan's proposed token allocations, in token units. They are
    ///      not trusted: each leg must cover the worst-case split of the position's on-chain
    ///      liquidity over the planned range (`UNDER_DECLARED_AMOUNT` otherwise), so budgets are
    ///      enforced against real capital rather than against a cheap declaration.
    ///      Weights are basis points and are only enforced when the mandate sets targets.
    function validatePlan(bytes32 portfolioId, PortfolioTypes.PortfolioPlan calldata plan)
        external
        view
        override
        returns (bool ok, bytes4 reason)
    {
        PortfolioTypes.PortfolioMandate storage m = _mandates[portfolioId];
        if (m.status != PortfolioTypes.Status.Active) return (false, PortfolioPlanReasons.PORTFOLIO_INACTIVE);

        IPortfolioMandateVault vault = IPortfolioMandateVault(m.vault);
        if (vault.status() != PortfolioTypes.Status.Active) return (false, PortfolioPlanReasons.PORTFOLIO_INACTIVE);
        // Plans are submitted while a round is open, so an active round is not a rejection reason.
        // Mandate, membership and vault-config changes are blocked during a round, so the versions
        // bound above cannot move underneath the open round.
        if (plan.mandateVersion != m.version) return (false, PortfolioPlanReasons.STALE_MANDATE);
        if (plan.portfolioVersion != vault.version()) return (false, PortfolioPlanReasons.STALE_PORTFOLIO);
        if (plan.membershipVersion != vault.membershipVersion() || plan.membershipHash != vault.membershipHash()) {
            return (false, PortfolioPlanReasons.STALE_MEMBERSHIP);
        }
        if (plan.requestedReward > m.maxKeeperReward) return (false, PortfolioPlanReasons.REWARD_ABOVE_CAP);
        if (plan.deadline < block.timestamp || plan.deadline > block.timestamp + m.executionWindowSeconds) {
            return (false, PortfolioPlanReasons.DEADLINE_INVALID);
        }

        uint256 live = vault.positionCount();
        uint256 count = plan.positions.length;
        if (count == 0 || count > m.maxActivePositions || count != live) {
            return (false, PortfolioPlanReasons.POSITION_COUNT);
        }

        // Validate the slot vector first so a malformed plan is rejected for its structure, not for
        // a weight or budget that happens to be derived from the wrong slot.
        for (uint256 i; i < count; ++i) {
            uint8 slot = plan.positions[i].slot;
            if (slot >= live) return (false, PortfolioPlanReasons.SLOT_OUT_OF_RANGE);
            for (uint256 j; j < i; ++j) {
                if (plan.positions[j].slot == slot) return (false, PortfolioPlanReasons.DUPLICATE_SLOT);
            }
        }

        Check memory c;
        c.pool0 = new uint256[](m.poolLimits.length);
        c.pool1 = new uint256[](m.poolLimits.length);

        for (uint256 i; i < count; ++i) {
            PortfolioTypes.PositionPlan calldata p = plan.positions[i];
            if (p.tickLower >= p.tickUpper || p.tickLower < TickMath.MIN_TICK || p.tickUpper > TickMath.MAX_TICK) {
                return (false, PortfolioPlanReasons.RANGE_INVALID);
            }

            PortfolioTypes.Position memory position = vault.positionAt(p.slot);
            // Amounts are bound to real capital: the declared split must cover the worst-case split
            // of the position's on-chain liquidity over the planned range. Without this, a plan
            // could declare one wei and still move the whole position past every budget.
            (uint256 bound0, uint256 bound1) =
                PortfolioAllocationLib.positionAmountBounds(position.liquidity, p.tickLower, p.tickUpper);
            if (PortfolioAllocationLib.isUnderDeclared(p.amount0, p.amount1, bound0, bound1)) {
                return (false, PortfolioPlanReasons.UNDER_DECLARED_AMOUNT);
            }
            if (p.amount0 > m.maxAmount0PerPosition || p.amount1 > m.maxAmount1PerPosition) {
                return (false, PortfolioPlanReasons.POSITION_ABOVE_CAP);
            }

            c.total0 += p.amount0;
            c.total1 += p.amount1;
            c.weightSum += p.targetWeightBps;

            if (m.targetWeightBps.length != 0) {
                if (!PortfolioAllocationLib.withinDeviation(
                        p.targetWeightBps, m.targetWeightBps[p.slot], m.maxWeightDeviationBps
                    )) {
                    return (false, PortfolioPlanReasons.WEIGHT_OUT_OF_BOUNDS);
                }
            }

            bytes32 poolId = PoolId.unwrap(position.poolId);
            (bool found, uint256 k) = _poolIndex(m, poolId);
            if (!found) return (false, PortfolioPlanReasons.POOL_NOT_PERMITTED);
            c.pool0[k] += p.amount0;
            c.pool1[k] += p.amount1;
        }

        for (uint256 k; k < c.pool0.length; ++k) {
            if (PortfolioAllocationLib.exceedsPoolBudget(
                    c.pool0[k], c.pool1[k], m.poolLimits[k].maxAmount0, m.poolLimits[k].maxAmount1
                )) {
                return (false, PortfolioPlanReasons.POOL_BUDGET_EXCEEDED);
            }
        }
        if (PortfolioAllocationLib.exceedsPortfolioBudget(
                c.total0, c.total1, m.maxPortfolioAmount0, m.maxPortfolioAmount1
            )) {
            return (false, PortfolioPlanReasons.PORTFOLIO_BUDGET_EXCEEDED);
        }
        if (m.targetWeightBps.length != 0 && c.weightSum != PortfolioAllocationLib.BPS) {
            return (false, PortfolioPlanReasons.WEIGHT_OUT_OF_BOUNDS);
        }
        return (true, PortfolioPlanReasons.NONE);
    }

    /// @notice Stable hash of a plan, for audit and duplicate detection.
    function planHash(PortfolioTypes.PortfolioPlan calldata plan) external pure override returns (bytes32) {
        return keccak256(abi.encode(plan));
    }

    // ------------------------------------------------------------------ internals

    function _requireMandate(bytes32 portfolioId) private view returns (PortfolioTypes.PortfolioMandate storage m) {
        m = _mandates[portfolioId];
        if (m.createdAt == 0) revert MandateNotFound(portfolioId);
    }

    function _requireIdle(address vault) private view {
        if (IPortfolioMandateVault(vault).activeRoundId() != 0) revert PortfolioRoundActive(vault);
    }

    function _poolIndex(PortfolioTypes.PortfolioMandate storage m, bytes32 poolId)
        private
        view
        returns (bool found, uint256 index)
    {
        uint256 length = m.poolLimits.length;
        for (uint256 i; i < length; ++i) {
            if (m.poolLimits[i].poolId == poolId) return (true, i);
        }
        return (false, 0);
    }

    function _writeParams(PortfolioTypes.PortfolioMandate storage m, PortfolioTypes.MandateParams calldata p) private {
        m.maxActivePositions = p.maxActivePositions;
        m.maxAmount0PerPosition = p.maxAmount0PerPosition;
        m.maxAmount1PerPosition = p.maxAmount1PerPosition;
        m.maxPortfolioAmount0 = p.maxPortfolioAmount0;
        m.maxPortfolioAmount1 = p.maxPortfolioAmount1;
        m.maxWeightDeviationBps = p.maxWeightDeviationBps;
        m.maxKeeperReward = p.maxKeeperReward;
        m.proposalWindowSeconds = p.proposalWindowSeconds;
        m.executionWindowSeconds = p.executionWindowSeconds;
        m.cooldownSeconds = p.cooldownSeconds;

        delete m.targetWeightBps;
        uint256 weights = p.targetWeightBps.length;
        for (uint256 i; i < weights; ++i) {
            m.targetWeightBps.push(p.targetWeightBps[i]);
        }

        delete m.poolLimits;
        uint256 pools = p.permittedPools.length;
        for (uint256 i; i < pools; ++i) {
            m.poolLimits
                .push(
                    PortfolioTypes.PoolLimit({
                        poolId: p.permittedPools[i], maxAmount0: p.poolMaxAmount0[i], maxAmount1: p.poolMaxAmount1[i]
                    })
                );
        }
    }

    /// @dev Validates parameters against the registry's hard caps. Percentage fields are basis
    ///      points out of 10,000; token amounts are compared only with other token amounts, so the
    ///      rules stay unit-consistent without a price.
    function _validateParams(PortfolioTypes.MandateParams calldata p) private view {
        if (p.maxActivePositions == 0 || p.maxActivePositions > registry.maxPositions()) {
            revert InvalidMaxPositions(p.maxActivePositions);
        }
        if (p.maxAmount0PerPosition == 0 || p.maxAmount1PerPosition == 0) revert InvalidBudget();
        if (p.maxPortfolioAmount0 == 0 || p.maxPortfolioAmount1 == 0) revert InvalidBudget();
        if (p.maxPortfolioAmount0 < p.maxAmount0PerPosition || p.maxPortfolioAmount1 < p.maxAmount1PerPosition) {
            revert InvalidBudget();
        }

        if (p.maxWeightDeviationBps > MAX_BPS) revert InvalidWeights();
        uint256 weights = p.targetWeightBps.length;
        if (weights != 0) {
            // Targets are per slot, so a mandate that sets them covers every slot it allows.
            if (weights != p.maxActivePositions) revert InvalidWeights();
            uint256 sum;
            for (uint256 i; i < weights; ++i) {
                sum += p.targetWeightBps[i];
            }
            if (sum != MAX_BPS) revert InvalidWeights();
        }

        if (p.proposalWindowSeconds == 0 || p.proposalWindowSeconds > MAX_WINDOW) {
            revert InvalidWindow(p.proposalWindowSeconds);
        }
        if (p.executionWindowSeconds == 0 || p.executionWindowSeconds > MAX_WINDOW) {
            revert InvalidWindow(p.executionWindowSeconds);
        }
        if (p.cooldownSeconds > MAX_WINDOW) revert InvalidWindow(p.cooldownSeconds);

        uint256 pools = p.permittedPools.length;
        if (pools == 0 || pools > MAX_PERMITTED_POOLS) revert InvalidPoolSet();
        if (p.poolMaxAmount0.length != pools || p.poolMaxAmount1.length != pools) revert InvalidPoolLimit();

        for (uint256 i; i < pools; ++i) {
            bytes32 poolId = p.permittedPools[i];
            if (!registry.isSupportedPool(PoolId.wrap(poolId))) revert InvalidPoolSet();
            if (p.poolMaxAmount0[i] == 0 || p.poolMaxAmount1[i] == 0) revert InvalidPoolLimit();
            // A per-pool cap above the portfolio cap would be unreachable; reject it as a typo.
            if (p.poolMaxAmount0[i] > p.maxPortfolioAmount0 || p.poolMaxAmount1[i] > p.maxPortfolioAmount1) {
                revert InvalidPoolLimit();
            }
            for (uint256 j; j < i; ++j) {
                if (p.permittedPools[j] == poolId) revert InvalidPoolSet();
            }
        }
    }
}
