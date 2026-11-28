// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";

import {IPortfolioMandate} from "./interfaces/IPortfolioMandate.sol";
import {IPortfolioRegistry} from "./interfaces/IPortfolioRegistry.sol";
import {PortfolioAllocationLib} from "./portfolio/PortfolioAllocationLib.sol";
import {PortfolioPlanReasons} from "./portfolio/PortfolioPlanReasons.sol";
import {PortfolioScoringLib} from "./portfolio/PortfolioScoringLib.sol";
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
///      carries a stale version or round or asks for more than the reward cap. Keeper eligibility
///      is not checked here: the field is a binding, and the coordinator's keeper registry owns
///      eligibility.
///      Versioning: `version` starts at 1 and increments on every update. `PortfolioPlan` binds to
///      `mandateVersion`, `portfolioVersion` (vault config) and `membershipVersion`/`membershipHash`,
///      so any budget, pool, membership or vault-config change invalidates outstanding proposals.
contract PortfolioMandateRegistry is IPortfolioMandate {
    /// @dev Bounds array scanning in `validatePlan` and in updates.
    uint256 public constant MAX_PERMITTED_POOLS = 16;
    /// @dev Longest proposal, execution or cooldown window; keeps deadline arithmetic bounded.
    uint32 public constant MAX_WINDOW = 30 days;
    /// @dev Hard cap on a plan's width, matching the vault's own position cap. A plan wider than
    ///      this can never describe one portfolio, so it is rejected before any slot work.
    uint256 public constant MAX_PLAN_POSITIONS = PortfolioAllocationLib.MAX_POSITIONS;
    /// @dev Upper bound on the liquidity a leg may be checked against. Above this the capital bound
    ///      is unreachable by any `uint128` amount, and keeping it explicit means `validatePlan`
    ///      always returns a reason code instead of reverting inside the price math.
    uint128 public constant MAX_PLAN_LIQUIDITY = type(uint96).max;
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
    /// @dev Checks, in order: portfolio identity, mandate/vault liveness, the three version
    ///      bindings, the round binding, the keeper, the plan hash, the reward cap, both deadlines,
    ///      the hard position cap and full coverage of the live position set, slot uniqueness,
    ///      per-leg membership and range/reference sanity, then the per-position, per-pool and
    ///      portfolio token budgets plus the weight band and weight sum.
    ///      Every leg must name the vault that currently holds its slot, and the plan must cover
    ///      every live slot exactly once, so a partial or ambiguous instruction set is rejected
    ///      instead of being executed as a fragment.
    ///      `amount0`/`amount1` are the plan's proposed token allocations, in token units. They are
    ///      not trusted: each leg must cover the worst-case split of `max(on-chain liquidity,
    ///      targetLiquidity)` over the planned range (`UNDER_DECLARED_AMOUNT` otherwise), so budgets
    ///      are enforced against the real capital the plan would control — including capital it
    ///      would add — rather than against a cheap declaration.
    ///      Weights are basis points and are only enforced when the mandate sets targets.
    function validatePlan(bytes32 portfolioId, PortfolioTypes.PortfolioPlan calldata plan)
        external
        view
        override
        returns (bool ok, bytes4 reason)
    {
        return _validate(portfolioId, plan, false);
    }

    /// @notice Validate a plan in the transaction that executes it.
    /// @dev Identical to `validatePlan` except for the deadline phase: the proposal window has by
    ///      definition closed, so the proposal deadline is not re-windowed and the execution
    ///      deadline must still be in the future. Reusing every other check means an execution can
    ///      never trust a budget, membership or version that was true only at submission.
    function validateExecution(bytes32 portfolioId, PortfolioTypes.PortfolioPlan calldata plan)
        external
        view
        override
        returns (bool ok, bytes4 reason)
    {
        return _validate(portfolioId, plan, true);
    }

    function _validate(bytes32 portfolioId, PortfolioTypes.PortfolioPlan calldata plan, bool atExecution)
        private
        view
        returns (bool ok, bytes4 reason)
    {
        PortfolioTypes.PortfolioMandate storage m = _mandates[portfolioId];
        reason = _validateBindings(portfolioId, plan, m, atExecution);
        if (reason != PortfolioPlanReasons.NONE) return (false, reason);

        IPortfolioMandateVault vault = IPortfolioMandateVault(m.vault);
        uint256 live = vault.positionCount();
        uint256 count = plan.positions.length;
        // Full coverage: one leg per live slot, never wider than the 4-slot custody cap or the
        // mandate's own limit. A partial plan cannot express what happens to the slots it omits, so
        // it is rejected rather than executed with ambiguous intent; an oversized plan cannot
        // describe one portfolio at all, so it gets the same code instead of a second one.
        if (count == 0 || count > MAX_PLAN_POSITIONS || count > m.maxActivePositions || count != live) {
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
            reason = _validateLeg(m, vault, plan.positions[i], c);
            if (reason != PortfolioPlanReasons.NONE) return (false, reason);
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

    /// @dev Everything a plan promises about itself: identity, liveness, versions, round, keeper,
    ///      integrity hash, reward and both deadlines. Kept separate from the leg loop so the
    ///      reason ordering stays readable and each check has room to breathe.
    function _validateBindings(
        bytes32 portfolioId,
        PortfolioTypes.PortfolioPlan calldata plan,
        PortfolioTypes.PortfolioMandate storage m,
        bool atExecution
    ) private view returns (bytes4) {
        if (plan.portfolioId != portfolioId) {
            return PortfolioPlanReasons.PORTFOLIO_ID_MISMATCH;
        }
        if (m.status != PortfolioTypes.Status.Active) return PortfolioPlanReasons.PORTFOLIO_INACTIVE;

        IPortfolioMandateVault vault = IPortfolioMandateVault(m.vault);
        if (vault.status() != PortfolioTypes.Status.Active) return PortfolioPlanReasons.PORTFOLIO_INACTIVE;
        // Plans are submitted while a round is open, so an active round is not a rejection reason;
        // the plan simply has to name the round it was scored for. Mandate, membership and
        // vault-config changes are blocked during a round, so those bindings cannot move underneath it.
        if (plan.mandateVersion != m.version) return PortfolioPlanReasons.STALE_MANDATE;
        if (plan.portfolioVersion != vault.version()) return PortfolioPlanReasons.STALE_PORTFOLIO;
        if (plan.membershipVersion != vault.membershipVersion() || plan.membershipHash != vault.membershipHash()) {
            return PortfolioPlanReasons.STALE_MEMBERSHIP;
        }
        if (plan.roundId != vault.activeRoundId()) return PortfolioPlanReasons.STALE_ROUND;

        // Integrity before any budget is trusted: the commitment must cover exactly these fields.
        PortfolioTypes.PortfolioPlan memory copy = plan;
        if (PortfolioTypes.hashPlan(copy) != plan.planHash) return PortfolioPlanReasons.PLAN_HASH_MISMATCH;

        if (plan.requestedReward > m.maxKeeperReward) return PortfolioPlanReasons.REWARD_ABOVE_CAP;
        // One code for both deadlines. At submission the proposal deadline must sit inside the
        // proposal window and execution must be scheduled after it and inside the execution window;
        // `_validateParams` guarantees `executionWindowSeconds >= proposalWindowSeconds`, so any
        // acceptable proposal deadline still admits an execution deadline. At execution the proposal
        // window has closed by definition, so only the execution deadline is re-windowed.
        if (atExecution) {
            if (plan.executionDeadline < block.timestamp) return PortfolioPlanReasons.DEADLINE_INVALID;
            return PortfolioPlanReasons.NONE;
        }
        if (
            plan.proposalDeadline < block.timestamp || plan.proposalDeadline > block.timestamp + m.proposalWindowSeconds
        ) return PortfolioPlanReasons.DEADLINE_INVALID;
        if (
            plan.executionDeadline < plan.proposalDeadline
                || plan.executionDeadline > block.timestamp + m.executionWindowSeconds
        ) return PortfolioPlanReasons.DEADLINE_INVALID;
        return PortfolioPlanReasons.NONE;
    }

    /// @dev One leg: membership, range and reference sanity, the capital bound, caps, weight band
    ///      and the pool's permitted set. Accumulates the pool and portfolio totals in `c`.
    function _validateLeg(
        PortfolioTypes.PortfolioMandate storage m,
        IPortfolioMandateVault vault,
        PortfolioTypes.PositionPlan calldata p,
        Check memory c
    ) private view returns (bytes4) {
        PortfolioTypes.Position memory position = vault.positionAt(p.slot);

        // The leg must name the custody contract that actually holds the slot. A plan built against a
        // different vault (or a slot that left the portfolio) is not partial: it is invalid.
        if (p.vault != position.vault) return PortfolioPlanReasons.POSITION_NOT_MEMBER;

        if (p.tickLower >= p.tickUpper || p.tickLower < TickMath.MIN_TICK || p.tickUpper > TickMath.MAX_TICK) {
            return PortfolioPlanReasons.RANGE_INVALID;
        }
        // The reference price must sit inside the range it justifies, and the drift budget may not
        // exceed the range width: a wider drift would make the reference meaningless.
        if (
            p.referenceTick < p.tickLower || p.referenceTick > p.tickUpper
                || uint256(p.maxTickDrift) > uint256(int256(p.tickUpper) - int256(p.tickLower))
        ) return PortfolioPlanReasons.REFERENCE_TICK_INVALID;

        // Amounts are bound to real capital: the declared split must cover the worst-case split of
        // the capital the plan would control — the larger of the position's current on-chain
        // liquidity and the plan's target liquidity — over the planned range. Without the target, a
        // plan could grow a position past every budget; without the current value, a declaration
        // could hide the capital already there.
        uint128 effective = PortfolioAllocationLib.effectiveLiquidity(position.liquidity, p.targetLiquidity);
        if (effective > MAX_PLAN_LIQUIDITY) return PortfolioPlanReasons.LIQUIDITY_TOO_LARGE;
        (uint256 bound0, uint256 bound1) =
            PortfolioAllocationLib.positionAmountBounds(effective, p.tickLower, p.tickUpper);
        if (PortfolioAllocationLib.isUnderDeclared(p.amount0, p.amount1, bound0, bound1)) {
            return PortfolioPlanReasons.UNDER_DECLARED_AMOUNT;
        }
        if (p.amount0 > m.maxAmount0PerPosition || p.amount1 > m.maxAmount1PerPosition) {
            return PortfolioPlanReasons.POSITION_ABOVE_CAP;
        }

        c.total0 += p.amount0;
        c.total1 += p.amount1;
        c.weightSum += p.targetWeightBps;

        if (m.targetWeightBps.length != 0) {
            if (!PortfolioAllocationLib.withinDeviation(
                    p.targetWeightBps, m.targetWeightBps[p.slot], m.maxWeightDeviationBps
                )) {
                return PortfolioPlanReasons.WEIGHT_OUT_OF_BOUNDS;
            }
        }

        (bool found, uint256 k) = _poolIndex(m, PoolId.unwrap(position.poolId));
        if (!found) return PortfolioPlanReasons.POOL_NOT_PERMITTED;
        c.pool0[k] += p.amount0;
        c.pool1[k] += p.amount1;
        return PortfolioPlanReasons.NONE;
    }

    /// @notice Deterministic hash of a plan, for audit, deduplication and integrity checks.
    /// @dev Covers every field except `planHash` itself; see `PortfolioTypes.hashPlan`. Keepers and
    ///      the frontend compute the same value before submitting, and `validatePlan` rejects a plan
    ///      whose stored `planHash` does not match its contents.
    function planHash(PortfolioTypes.PortfolioPlan calldata plan) external pure override returns (bytes32) {
        PortfolioTypes.PortfolioPlan memory copy = plan;
        return PortfolioTypes.hashPlan(copy);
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
        m.scoring = p.scoring;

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

        // Scoring preferences are owner-set and versioned with the rest of the mandate. The weights
        // must be a real distribution, and both normalisers must be non-zero so no component is
        // silently disabled by a zero divisor.
        PortfolioTypes.ScoringConfig calldata sc = p.scoring;
        if (sc.maxWidthForPenalty == 0 || sc.maxCenterDeviationTicks == 0) revert InvalidWeights();
        if (
            sc.allocationWeight > PortfolioScoringLib.MAX_WEIGHT || sc.widthWeight > PortfolioScoringLib.MAX_WEIGHT
                || sc.centerWeight > PortfolioScoringLib.MAX_WEIGHT || sc.rewardWeight > PortfolioScoringLib.MAX_WEIGHT
                || sc.budgetWeight > PortfolioScoringLib.MAX_WEIGHT
        ) revert InvalidWeights();
        if (
            uint256(sc.allocationWeight) + sc.widthWeight + sc.centerWeight + sc.rewardWeight + sc.budgetWeight
                != PortfolioScoringLib.WEIGHT_SCALE
        ) revert InvalidWeights();
        // A shorter execution window than the proposal window can make a valid proposal deadline
        // unsatisfiable: no execution deadline may precede it and all must fit the execution window.
        // Rejecting the pair here means a mandate can never be configured with unusable windows.
        if (p.executionWindowSeconds < p.proposalWindowSeconds) revert InvalidWindow(p.executionWindowSeconds);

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
