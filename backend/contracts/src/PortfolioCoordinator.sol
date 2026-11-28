// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";

import {IKeeperRegistry} from "./interfaces/IKeeperRegistry.sol";
import {IPortfolioExecution} from "./interfaces/IPortfolioExecution.sol";
import {IPortfolioMandate} from "./interfaces/IPortfolioMandate.sol";
import {IPortfolioRegistry} from "./interfaces/IPortfolioRegistry.sol";
import {IPortfolioRewardEscrow} from "./interfaces/IPortfolioRewardEscrow.sol";
import {PortfolioScoringLib} from "./portfolio/PortfolioScoringLib.sol";
import {PortfolioTypes} from "./portfolio/PortfolioTypes.sol";

/// @dev The custody surface a portfolio round needs. Kept separate from `IPortfolioVault` so the
///      coordinator depends on identity, the round lock and the execution entry point only.
interface IPortfolioRoundVault {
    function owner() external view returns (address);
    function status() external view returns (PortfolioTypes.Status);
    function version() external view returns (uint32);
    function membershipVersion() external view returns (uint32);
    function membershipHash() external view returns (bytes32);
    function positionCount() external view returns (uint8);
    function positionAt(uint8 slot) external view returns (PortfolioTypes.Position memory);
    function coordinator() external view returns (address);
    function openRound(uint256 roundId) external;
    function closeRound() external;
}

/// @title PortfolioCoordinator
/// @notice V2 portfolio-level keeper competition. One round per portfolio: permissionless open when
///         a portfolio-level trigger fires, bounded plan submissions validated by the mandate,
///         deterministic scoring, permissionless finalisation, and an execution step that rechecks
///         everything before the vault is touched.
/// @dev Deliberately separate from the V1 `RebalanceCoordinator` (which is near the EIP-170 limit).
///      Boundaries:
///      - round state lives here; the vault owns the round lock that freezes membership, allocation
///        and mandate updates for the duration of a round, so a proposal cannot be scored against
///        state that later moves;
///      - feasibility is the mandate registry's job (`validatePlan` / `validateExecution`); the
///        coordinator records those reason codes and never invents a second rule set;
///      - scoring is the pure `PortfolioScoringLib`; the breakdown is stored with the proposal, so a
///        later mandate update cannot rescore a submitted plan;
///      - nothing here reads a price, an APR, a fee forecast or a keeper-supplied yield claim.
contract PortfolioCoordinator {
    using StateLibrary for IPoolManager;

    enum RoundStatus {
        None,
        Open,
        Selected,
        Executed,
        Expired,
        Cancelled,
        Failed
    }

    enum ProposalStatus {
        None,
        Submitted,
        Selected,
        Executed,
        Rejected,
        Cancelled,
        Expired,
        Failed
    }

    struct Round {
        uint256 roundId;
        bytes32 portfolioId;
        address vault;
        /// @dev Mandate version snapshotted at open; every proposal is scored against it.
        uint32 mandateVersion;
        /// @dev Vault configuration version snapshotted at open.
        uint32 portfolioVersion;
        /// @dev Membership version and hash snapshotted at open.
        uint32 membershipVersion;
        bytes32 membershipHash;
        uint64 openedAt;
        uint64 proposalDeadline;
        uint64 executionDeadline;
        uint256 selectedProposalId;
        uint32 proposalCount;
        RoundStatus status;
    }

    struct Proposal {
        uint256 proposalId;
        uint256 roundId;
        address keeper;
        uint64 submittedAt;
        ProposalStatus status;
        /// @dev Stored score components and weights; fixed at submission.
        PortfolioScoringLib.Breakdown breakdown;
        /// @dev The full plan, so execution re-validates and runs exactly what was scored.
        PortfolioTypes.PortfolioPlan plan;
    }

    error Unauthorized();
    error InvalidConfiguration();
    error PortfolioNotRegistered(bytes32 portfolioId);
    error PortfolioInactive(bytes32 portfolioId);
    error NoPositions(bytes32 portfolioId);
    error TriggerNotMet(bytes32 portfolioId);
    error CooldownActive(bytes32 portfolioId);
    error RoundAlreadyOpen(bytes32 portfolioId, uint256 roundId);
    error InvalidRoundState(uint256 roundId);
    error ProposalWindowClosed(uint256 roundId);
    error ProposalWindowOpen(uint256 roundId);
    error TooManyProposals(uint256 roundId);
    error KeeperNotEligible(address keeper);
    error ExecutionWindowClosed(uint256 roundId);
    error ExecutionWindowOpen(uint256 roundId);
    error RoundNotSelected(uint256 roundId);
    error EscrowUnderfunded(bytes32 portfolioId);
    error StaleMandate(bytes32 portfolioId, uint32 version);
    error StalePortfolio(bytes32 portfolioId);
    error StaleMembership(bytes32 portfolioId);
    error StalePlan(bytes4 reason);
    error PoolDisabled(bytes32 poolId);
    error TickDriftExceeded(int24 currentTick, int24 referenceTick, uint24 allowed);

    event RoundOpened(
        uint256 indexed roundId,
        bytes32 indexed portfolioId,
        uint32 mandateVersion,
        uint32 portfolioVersion,
        uint64 proposalDeadline
    );
    event ProposalSubmitted(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score);
    event ProposalRejected(uint256 indexed roundId, uint256 indexed proposalId, bytes4 reason);
    event ProposalSelected(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score);
    event PlanExecuted(
        bytes32 indexed portfolioId,
        uint256 indexed roundId,
        uint256 indexed proposalId,
        address keeper,
        bytes32 executionId
    );
    event RoundExpired(uint256 indexed roundId);
    event RoundCancelled(uint256 indexed roundId);
    event RoundFailed(uint256 indexed roundId);
    event AdminUpdated(address indexed admin);

    uint32 public constant MAX_PROPOSALS_PER_ROUND = 16;

    /// @dev Recorded when a keeper loses eligibility between submission and finalisation.
    bytes4 private constant REASON_KEEPER_INELIGIBLE = bytes4(keccak256("KEEPER_INELIGIBLE"));

    IPortfolioRegistry public immutable PORTFOLIO_REGISTRY;
    IPortfolioMandate public immutable MANDATE_REGISTRY;
    IKeeperRegistry public immutable KEEPER_REGISTRY;
    IPortfolioRewardEscrow public immutable ESCROW;
    IPoolManager public immutable POOL_MANAGER;

    address public admin;

    uint256 public roundCount;
    uint256 public proposalCount;
    uint256 public totalRewardsPaid;

    mapping(uint256 => Round) private _rounds;
    mapping(uint256 => Proposal) private _proposals;
    mapping(uint256 => uint256[]) private _roundProposals;
    mapping(bytes32 => uint256) private _activeRoundOfPortfolio;

    constructor(
        address portfolioRegistry,
        address mandateRegistry,
        address keeperRegistry,
        address escrow,
        address poolManager
    ) {
        if (
            portfolioRegistry == address(0) || mandateRegistry == address(0) || keeperRegistry == address(0)
                || escrow == address(0) || poolManager == address(0)
        ) revert InvalidConfiguration();

        PORTFOLIO_REGISTRY = IPortfolioRegistry(portfolioRegistry);
        MANDATE_REGISTRY = IPortfolioMandate(mandateRegistry);
        KEEPER_REGISTRY = IKeeperRegistry(keeperRegistry);
        ESCROW = IPortfolioRewardEscrow(escrow);
        POOL_MANAGER = IPoolManager(poolManager);
        admin = msg.sender;
    }

    // ------------------------------------------------------------------ rounds

    /// @notice Open a portfolio round. Permissionless: anyone may open once the portfolio's own
    ///         trigger fires, so an LP never has to trust a keeper to notice.
    /// @dev The trigger is portfolio-level and price-free: at least one member position's pool tick
    ///      is outside that position's range, i.e. the portfolio is not earning fees on it. The
    ///      reference tick of every leg is the live tick at open, and the vault is put into its
    ///      round-locked state so membership, allocation and the mandate cannot move underneath the
    ///      competition.
    function openRound(bytes32 portfolioId) external returns (uint256 roundId) {
        address vaultAddress = PORTFOLIO_REGISTRY.vaultOf(portfolioId);
        if (vaultAddress == address(0)) revert PortfolioNotRegistered(portfolioId);
        IPortfolioRoundVault vault = IPortfolioRoundVault(vaultAddress);
        if (vault.coordinator() != address(this)) revert Unauthorized();
        if (vault.status() != PortfolioTypes.Status.Active) revert PortfolioInactive(portfolioId);

        PortfolioTypes.PortfolioMandate memory mandate = MANDATE_REGISTRY.mandateOf(portfolioId);
        if (mandate.status != PortfolioTypes.Status.Active) revert PortfolioInactive(portfolioId);
        if (_activeRoundOfPortfolio[portfolioId] != 0) {
            revert RoundAlreadyOpen(portfolioId, _activeRoundOfPortfolio[portfolioId]);
        }
        if (mandate.cooldownSeconds != 0 && block.timestamp < uint256(mandate.lastExecutedAt) + mandate.cooldownSeconds)
        {
            revert CooldownActive(portfolioId);
        }

        uint8 count = vault.positionCount();
        if (count == 0) revert NoPositions(portfolioId);
        if (!_triggerMet(vault, count)) revert TriggerNotMet(portfolioId);
        if (mandate.maxKeeperReward != 0 && ESCROW.escrowOf(portfolioId) < mandate.maxKeeperReward) {
            revert EscrowUnderfunded(portfolioId);
        }

        roundId = ++roundCount;
        Round storage round = _rounds[roundId];
        round.roundId = roundId;
        round.portfolioId = portfolioId;
        round.vault = vaultAddress;
        round.mandateVersion = mandate.version;
        round.portfolioVersion = vault.version();
        round.membershipVersion = vault.membershipVersion();
        round.membershipHash = vault.membershipHash();
        round.openedAt = uint64(block.timestamp);
        round.proposalDeadline = uint64(block.timestamp) + mandate.proposalWindowSeconds;
        round.status = RoundStatus.Open;

        _activeRoundOfPortfolio[portfolioId] = roundId;
        vault.openRound(roundId);

        emit RoundOpened(roundId, portfolioId, round.mandateVersion, round.portfolioVersion, round.proposalDeadline);
    }

    /// @notice Submit a bounded portfolio plan. Constraint violations are recorded as rejected
    ///         proposals with the mandate's reason code; only state and authorization faults revert.
    function submitProposal(uint256 roundId, PortfolioTypes.PortfolioPlan calldata plan)
        external
        returns (uint256 proposalId, bool accepted)
    {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Open) revert InvalidRoundState(roundId);
        if (block.timestamp > round.proposalDeadline) revert ProposalWindowClosed(roundId);
        if (round.proposalCount >= MAX_PROPOSALS_PER_ROUND) revert TooManyProposals(roundId);
        if (!KEEPER_REGISTRY.isEligible(msg.sender)) revert KeeperNotEligible(msg.sender);
        // The plan is bound to its keeper by the hash, so a proxy submission under another keeper's
        // name is rejected instead of being stored.
        if (plan.keeper != msg.sender) revert Unauthorized();

        proposalId = ++proposalCount;
        Proposal storage proposal = _proposals[proposalId];
        proposal.proposalId = proposalId;
        proposal.roundId = roundId;
        proposal.keeper = msg.sender;
        proposal.submittedAt = uint64(block.timestamp);
        proposal.plan = plan;

        round.proposalCount += 1;
        _roundProposals[roundId].push(proposalId);

        (bool ok, bytes4 reason) = MANDATE_REGISTRY.validatePlan(round.portfolioId, plan);
        if (!ok) {
            proposal.status = ProposalStatus.Rejected;
            emit ProposalRejected(roundId, proposalId, reason);
            return (proposalId, false);
        }

        PortfolioTypes.PortfolioPlan memory copy = plan;
        proposal.breakdown = _score(round.portfolioId, copy);
        proposal.status = ProposalStatus.Submitted;

        emit ProposalSubmitted(roundId, proposalId, msg.sender, proposal.breakdown.score);
        return (proposalId, true);
    }

    /// @notice Select the best proposal after the proposal window closes. Permissionless.
    /// @dev Re-checks keeper eligibility only: mandate, membership and vault configuration cannot
    ///      change while the round lock is held, so a validated plan cannot go stale mid-round.
    ///      Ranking is `PortfolioScoringLib.isBetter` (score, reward, deadline, keeper, plan hash).
    function finalizeRound(uint256 roundId) external returns (uint256 selectedProposalId) {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Open) revert InvalidRoundState(roundId);
        if (block.timestamp <= round.proposalDeadline) revert ProposalWindowOpen(roundId);

        uint256[] storage ids = _roundProposals[roundId];
        uint256 length = ids.length;
        for (uint256 i; i < length; ++i) {
            Proposal storage candidate = _proposals[ids[i]];
            if (candidate.status != ProposalStatus.Submitted) continue;
            if (!KEEPER_REGISTRY.isEligible(candidate.keeper)) {
                candidate.status = ProposalStatus.Rejected;
                emit ProposalRejected(roundId, candidate.proposalId, REASON_KEEPER_INELIGIBLE);
                continue;
            }
            if (selectedProposalId == 0 || _isBetter(candidate, _proposals[selectedProposalId])) {
                selectedProposalId = candidate.proposalId;
            }
        }

        if (selectedProposalId == 0) {
            round.status = RoundStatus.Expired;
            _closeRound(round);
            emit RoundExpired(roundId);
            return 0;
        }

        Proposal storage selected = _proposals[selectedProposalId];
        selected.status = ProposalStatus.Selected;
        round.selectedProposalId = selectedProposalId;
        round.executionDeadline = selected.plan.executionDeadline;
        round.status = RoundStatus.Selected;

        emit ProposalSelected(roundId, selectedProposalId, selected.keeper, selected.breakdown.score);
    }

    /// @notice Execute the selected plan. Only the selected keeper may call it.
    /// @dev Every binding is rechecked here, in this transaction: current pool tick against each
    ///      leg's reference and drift budget, pool enablement, portfolio and mandate versions,
    ///      membership, budgets and ranges (`validateExecution`), keeper eligibility and reward
    ///      funding. The vault call is wrapped: a revert is recorded as `Failed` and pays nothing,
    ///      because the whole call reverted atomically.
    function executeRound(uint256 roundId) external returns (bytes32 executionId) {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Selected) revert RoundNotSelected(roundId);
        Proposal storage proposal = _proposals[round.selectedProposalId];
        if (msg.sender != proposal.keeper) revert Unauthorized();
        if (block.timestamp > round.executionDeadline) revert ExecutionWindowClosed(roundId);

        PortfolioTypes.PortfolioPlan memory plan = _recheckExecution(round, proposal);
        bytes32 vaultExecutionId;
        try IPortfolioExecution(round.vault).executePlan(plan, round.executionDeadline) returns (bytes32 id) {
            vaultExecutionId = id;
        } catch {
            round.status = RoundStatus.Failed;
            proposal.status = ProposalStatus.Failed;
            _closeRound(round);
            emit RoundFailed(roundId);
            return bytes32(0);
        }

        round.status = RoundStatus.Executed;
        proposal.status = ProposalStatus.Executed;
        _closeRound(round);

        uint256 reward = plan.requestedReward;
        KEEPER_REGISTRY.recordExecution(proposal.keeper, reward);
        MANDATE_REGISTRY.recordExecution(round.portfolioId);
        if (reward != 0) {
            totalRewardsPaid += reward;
            ESCROW.payKeeper(round.portfolioId, roundId, proposal.keeper, reward);
        }

        emit PlanExecuted(round.portfolioId, roundId, proposal.proposalId, proposal.keeper, vaultExecutionId);
        return vaultExecutionId;
    }

    /// @notice Mark a selected round expired after its execution deadline. Permissionless.
    /// @dev The selected keeper is recorded as an expired commitment in the keeper registry; no
    ///      reward is paid and the plan can never execute afterwards.
    function expireRound(uint256 roundId) external {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Selected) revert RoundNotSelected(roundId);
        if (block.timestamp <= round.executionDeadline) revert ExecutionWindowOpen(roundId);

        Proposal storage proposal = _proposals[round.selectedProposalId];
        round.status = RoundStatus.Expired;
        proposal.status = ProposalStatus.Expired;
        _closeRound(round);

        KEEPER_REGISTRY.recordExpiry(proposal.keeper, roundId);
        emit RoundExpired(roundId);
    }

    /// @notice LP or admin stop for an open or selected round. Nothing is paid.
    function cancelRound(uint256 roundId) external {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Open && round.status != RoundStatus.Selected) {
            revert InvalidRoundState(roundId);
        }
        if (msg.sender != IPortfolioRoundVault(round.vault).owner() && msg.sender != admin) revert Unauthorized();

        if (round.status == RoundStatus.Selected) {
            _proposals[round.selectedProposalId].status = ProposalStatus.Cancelled;
        }
        round.status = RoundStatus.Cancelled;
        _closeRound(round);

        emit RoundCancelled(roundId);
    }

    // ------------------------------------------------------------------ views

    function getRound(uint256 roundId) external view returns (Round memory) {
        Round memory round = _rounds[roundId];
        if (round.roundId == 0) revert InvalidRoundState(roundId);
        return round;
    }

    function getProposal(uint256 roundId, uint256 proposalId) external view returns (Proposal memory) {
        Proposal memory proposal = _proposals[proposalId];
        if (proposal.proposalId == 0 || proposal.roundId != roundId) revert InvalidRoundState(roundId);
        return proposal;
    }

    function getRoundProposals(uint256 roundId) external view returns (uint256[] memory) {
        return _roundProposals[roundId];
    }

    function activeRoundOf(bytes32 portfolioId) external view returns (uint256) {
        return _activeRoundOfPortfolio[portfolioId];
    }

    /// @notice Live trigger check, for keepers deciding whether to open a round.
    function isTriggerMet(bytes32 portfolioId) external view returns (bool) {
        address vaultAddress = PORTFOLIO_REGISTRY.vaultOf(portfolioId);
        if (vaultAddress == address(0)) return false;
        IPortfolioRoundVault vault = IPortfolioRoundVault(vaultAddress);
        uint8 count = vault.positionCount();
        if (count == 0) return false;
        return _triggerMet(vault, count);
    }

    // ------------------------------------------------------------------ internals

    function _triggerMet(IPortfolioRoundVault vault, uint8 count) private view returns (bool) {
        for (uint8 i; i < count; ++i) {
            PortfolioTypes.Position memory position = vault.positionAt(i);
            int24 currentTick = _currentTick(position.poolId);
            if (currentTick < position.tickLower || currentTick > position.tickUpper) return true;
        }
        return false;
    }

    function _score(bytes32 portfolioId, PortfolioTypes.PortfolioPlan memory plan)
        private
        view
        returns (PortfolioScoringLib.Breakdown memory)
    {
        PortfolioTypes.PortfolioMandate memory mandate = MANDATE_REGISTRY.mandateOf(portfolioId);
        (int24[] memory referenceTicks, uint256 total0, uint256 total1) = _legInputs(plan.positions);
        return PortfolioScoringLib.score(
            plan.positions,
            mandate.targetWeightBps,
            referenceTicks,
            total0,
            total1,
            plan.requestedReward,
            _scoringParams(mandate)
        );
    }

    /// @dev Snapshots the LP's scoring preferences into the library's parameter struct. Taken from the
    ///      mandate at submission and stored with the breakdown, so an update cannot rescore it.
    function _scoringParams(PortfolioTypes.PortfolioMandate memory mandate)
        private
        pure
        returns (PortfolioScoringLib.Params memory params)
    {
        PortfolioTypes.ScoringConfig memory sc = mandate.scoring;
        params.targetWidthTicks = sc.targetWidthTicks;
        params.maxWidthForPenalty = sc.maxWidthForPenalty;
        params.maxCenterDeviationTicks = sc.maxCenterDeviationTicks;
        params.maxKeeperReward = mandate.maxKeeperReward;
        params.maxPortfolioAmount0 = mandate.maxPortfolioAmount0;
        params.maxPortfolioAmount1 = mandate.maxPortfolioAmount1;
        params.weights = PortfolioScoringLib.Weights({
            allocation: sc.allocationWeight,
            width: sc.widthWeight,
            center: sc.centerWeight,
            reward: sc.rewardWeight,
            budget: sc.budgetWeight
        });
    }

    /// @dev Per-leg reference ticks and declared totals. Declared amounts are already forced up to the
    ///      worst-case capital by `validatePlan`, so using them can only overstate utilisation: a plan
    ///      cannot lower its own penalty by declaring less.
    function _legInputs(PortfolioTypes.PositionPlan[] memory positions)
        private
        pure
        returns (int24[] memory referenceTicks, uint256 total0, uint256 total1)
    {
        uint256 count = positions.length;
        referenceTicks = new int24[](count);
        for (uint256 i; i < count; ++i) {
            referenceTicks[i] = positions[i].referenceTick;
            total0 += positions[i].amount0;
            total1 += positions[i].amount1;
        }
    }

    function _recheckExecution(Round storage round, Proposal storage proposal)
        private
        view
        returns (PortfolioTypes.PortfolioPlan memory plan)
    {
        PortfolioTypes.PortfolioMandate memory mandate = MANDATE_REGISTRY.mandateOf(round.portfolioId);
        if (mandate.status != PortfolioTypes.Status.Active) revert PortfolioInactive(round.portfolioId);
        if (mandate.version != round.mandateVersion) {
            revert StaleMandate(round.portfolioId, round.mandateVersion);
        }

        IPortfolioRoundVault vault = IPortfolioRoundVault(round.vault);
        if (vault.status() != PortfolioTypes.Status.Active) revert PortfolioInactive(round.portfolioId);
        if (vault.coordinator() != address(this)) revert Unauthorized();
        if (vault.version() != round.portfolioVersion) revert StalePortfolio(round.portfolioId);
        if (vault.membershipVersion() != round.membershipVersion || vault.membershipHash() != round.membershipHash) {
            revert StaleMembership(round.portfolioId);
        }

        plan = proposal.plan;
        (bool ok, bytes4 reason) = MANDATE_REGISTRY.validateExecution(round.portfolioId, plan);
        if (!ok) revert StalePlan(reason);
        if (!KEEPER_REGISTRY.isEligible(proposal.keeper)) revert KeeperNotEligible(proposal.keeper);

        uint256 count = plan.positions.length;
        for (uint256 i; i < count; ++i) {
            PortfolioTypes.PositionPlan memory leg = plan.positions[i];
            PortfolioTypes.Position memory position = vault.positionAt(leg.slot);
            if (!PORTFOLIO_REGISTRY.isPoolEnabled(position.poolId)) {
                revert PoolDisabled(PoolId.unwrap(position.poolId));
            }

            int24 currentTick = _currentTick(position.poolId);
            int256 drift = int256(currentTick) - int256(leg.referenceTick);
            if (drift < 0) drift = -drift;
            if (drift > int256(uint256(leg.maxTickDrift))) {
                revert TickDriftExceeded(currentTick, leg.referenceTick, leg.maxTickDrift);
            }
        }

        if (ESCROW.escrowOf(round.portfolioId) < plan.requestedReward) revert EscrowUnderfunded(round.portfolioId);
    }

    function _isBetter(Proposal storage candidate, Proposal storage incumbent) private view returns (bool) {
        return PortfolioScoringLib.isBetter(_rank(candidate), _rank(incumbent));
    }

    function _rank(Proposal storage proposal) private view returns (PortfolioScoringLib.Rank memory) {
        return PortfolioScoringLib.Rank({
            score: proposal.breakdown.score,
            requestedReward: proposal.plan.requestedReward,
            proposalDeadline: proposal.plan.proposalDeadline,
            keeper: proposal.keeper,
            planHash: proposal.plan.planHash
        });
    }

    /// @dev Release both sides of the round lock. The vault call cannot revert here: it is only
    ///      reachable while this coordinator holds a nonzero round id for the portfolio.
    function _closeRound(Round storage round) private {
        delete _activeRoundOfPortfolio[round.portfolioId];
        IPortfolioRoundVault(round.vault).closeRound();
    }

    function _currentTick(PoolId poolId) private view returns (int24 tick) {
        (uint160 sqrtPriceX96, int24 currentTick,,) = POOL_MANAGER.getSlot0(poolId);
        if (sqrtPriceX96 == 0) revert InvalidConfiguration();
        return currentTick;
    }

    // ------------------------------------------------------------------ administration

    function setAdmin(address admin_) external {
        if (msg.sender != admin || admin_ == address(0)) revert Unauthorized();
        admin = admin_;
        emit AdminUpdated(admin_);
    }
}
