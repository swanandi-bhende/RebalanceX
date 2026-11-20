// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {FullMath} from "v4-core/src/libraries/FullMath.sol";
import {FixedPoint96} from "v4-core/src/libraries/FixedPoint96.sol";

import {IMandateRegistry} from "./interfaces/IMandateRegistry.sol";
import {IKeeperRegistry} from "./interfaces/IKeeperRegistry.sol";
import {IPositionVault} from "./interfaces/IPositionVault.sol";
import {PositionVault} from "./PositionVault.sol";

/// @title RebalanceCoordinator
/// @notice Onchain proposal marketplace: one round per mandate, competing keeper proposals, hard
///         filtering, a deterministic integer score, and execution through the registered vault.
/// @dev Everything a proposal claims is rechecked in the transaction that uses it. The score is a
///      weighted integer penalty where lower is better, computed only from mandate terms and the
///      proposal itself — never from keeper-supplied yield or APR claims.
contract RebalanceCoordinator {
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
        Expired,
        Rejected,
        Cancelled,
        Failed
    }

    struct Round {
        uint256 roundId;
        bytes32 mandateId;
        address vault;
        bytes32 poolId;
        int24 referenceTick;
        int24 currentTickAtOpen;
        uint32 mandateVersion;
        uint64 openedAt;
        uint64 proposalDeadline;
        uint64 selectedAt;
        uint64 executionDeadline;
        uint256 selectedProposalId;
        uint256 bondLocked;
        uint32 proposalCount;
        RoundStatus status;
    }

    struct Proposal {
        uint256 proposalId;
        uint256 roundId;
        address keeper;
        int24 tickLower;
        int24 tickUpper;
        int24 referenceTick;
        uint24 maxTickDrift;
        uint256 requestedReward;
        uint32 mandateVersion;
        uint64 submittedAt;
        uint64 deadline;
        uint256 score;
        uint256 widthPenalty;
        uint256 centerPenalty;
        uint256 rewardPenalty;
        uint32 widthWeight;
        uint32 centerWeight;
        uint32 rewardWeight;
        ProposalStatus status;
    }

    struct ProposalData {
        int24 tickLower;
        int24 tickUpper;
        uint24 maxTickDrift;
        uint256 requestedReward;
        uint64 deadline;
    }

    struct ScoreBreakdown {
        uint256 widthPenalty;
        uint256 centerPenalty;
        uint256 rewardPenalty;
        uint256 widthWeight;
        uint256 centerWeight;
        uint256 rewardWeight;
        /// @dev Parts-per-million scale the weights are expressed in.
        uint256 weightScale;
        uint256 score;
    }

    error Unauthorized();
    error InvalidConfiguration();
    error InvalidRoundState(uint256 roundId);
    error MandateInactive(bytes32 mandateId);
    error MandateVersionMismatch(bytes32 mandateId, uint32 version);
    error TriggerNotMet(int24 currentTick);
    error RoundAlreadyOpen(bytes32 mandateId, uint256 roundId);
    error CooldownActive(bytes32 mandateId);
    error ProposalWindowClosed(uint256 roundId);
    error ProposalWindowOpen(uint256 roundId);
    error TooManyProposals(uint256 roundId);
    error KeeperNotEligible(address keeper);
    error ProposalNotFound(uint256 proposalId);
    error ProposalPastDeadline(uint256 proposalId);
    error ExecutionWindowOpen(uint256 proposalId);
    error RoundNotSelected(uint256 roundId);
    error TickDriftExceeded(int24 currentTick, int24 referenceTick, uint24 allowed);
    error RangeOutsideMandate();
    error InvalidTickRange();
    error TickSpacingMismatch(int24 tickSpacing);
    error RewardLimitExceeded(uint256 requested, uint256 maximum);
    error SlippageLimitExceeded();
    error InvalidScoringWeights();
    error InvalidScoreComponent();

    event RoundOpened(uint256 indexed roundId, bytes32 indexed mandateId, int24 referenceTick, uint64 proposalDeadline);
    event ProposalSubmitted(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper);
    event ProposalRejected(uint256 indexed roundId, uint256 indexed proposalId, bytes32 reasonCode);
    event ProposalSelected(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score);
    event RebalanceExecuted(
        bytes32 indexed mandateId,
        uint256 indexed roundId,
        address indexed keeper,
        uint256 oldTokenId,
        uint256 newTokenId,
        int24 newTickLower,
        int24 newTickUpper
    );
    event ProposalExpired(uint256 indexed roundId, uint256 indexed proposalId, uint256 slashedAmount);
    event RoundCancelled(uint256 indexed roundId);
    event RoundFailed(uint256 indexed roundId);
    event ExecutionWindowUpdated(uint32 seconds_);
    event SelectionBondUpdated(uint256 amount);
    event AdminUpdated(address indexed admin);

    /// @dev Fixed-point scale for every penalty component: each penalty is in [0, SCORE_SCALE].
    uint256 private constant SCORE_SCALE = 1e18;
    /// @dev Weights are parts per million of the total and must sum to exactly this value.
    uint32 private constant WEIGHT_SCALE = 1_000_000;
    /// @dev No single weight may exceed 80% of the total.
    uint32 private constant MAX_WEIGHT = 800_000;
    uint32 private constant MAX_PROPOSALS_PER_ROUND = 16;
    uint32 private constant MAX_EXECUTION_WINDOW = 1 hours;

    bytes32 private constant REASON_VERSION = keccak256("MANDATE_VERSION");
    bytes32 private constant REASON_INACTIVE = keccak256("MANDATE_INACTIVE");
    bytes32 private constant REASON_DEADLINE = keccak256("PROPOSAL_DEADLINE");
    bytes32 private constant REASON_REWARD = keccak256("REWARD_LIMIT");
    bytes32 private constant REASON_TICKS = keccak256("INVALID_TICK_RANGE");
    bytes32 private constant REASON_SPACING = keccak256("TICK_SPACING");
    bytes32 private constant REASON_WIDTH = keccak256("RANGE_WIDTH");
    bytes32 private constant REASON_CENTER = keccak256("CENTER_DEVIATION");
    bytes32 private constant REASON_DRIFT = keccak256("TICK_DRIFT");
    bytes32 private constant REASON_CONTAINMENT = keccak256("TICK_CONTAINMENT");

    IMandateRegistry public immutable MANDATE_REGISTRY;
    IKeeperRegistry public immutable KEEPER_REGISTRY;
    IPoolManager public immutable POOL_MANAGER;

    address public admin;
    uint32 public executionWindow;
    uint256 public selectionBond;

    uint256 public roundCount;
    uint256 public proposalCount;

    mapping(uint256 => Round) private _rounds;
    mapping(uint256 => Proposal) private _proposals;
    mapping(uint256 => uint256[]) private _roundProposals;
    mapping(bytes32 => uint256) private _activeRoundOfMandate;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    constructor(address mandateRegistry, address keeperRegistry, address poolManager) {
        if (mandateRegistry == address(0) || keeperRegistry == address(0) || poolManager == address(0)) {
            revert InvalidConfiguration();
        }

        MANDATE_REGISTRY = IMandateRegistry(mandateRegistry);
        KEEPER_REGISTRY = IKeeperRegistry(keeperRegistry);
        POOL_MANAGER = IPoolManager(poolManager);
        admin = msg.sender;
        executionWindow = 30 minutes;
    }

    // ------------------------------------------------------------------ rounds

    /// @notice Open a round for a mandate whose trigger condition is currently true.
    /// @dev Permissionless: any keeper may open, but the reference tick must equal the live pool tick
    ///      so a stale offchain quote can never be used as the round anchor.
    function openRound(bytes32 mandateId, int24 referenceTick) external returns (uint256 roundId) {
        IMandateRegistry.Mandate memory mandate = MANDATE_REGISTRY.getMandate(mandateId);
        if (uint256(mandate.status) != uint256(IMandateRegistry.MandateStatus.Active)) {
            revert MandateInactive(mandateId);
        }
        if (mandate.vault == address(0)) revert InvalidConfiguration();
        if (_activeRoundOfMandate[mandateId] != 0) {
            revert RoundAlreadyOpen(mandateId, _activeRoundOfMandate[mandateId]);
        }

        IPositionVault vault = IPositionVault(mandate.vault);
        if (vault.coordinator() != address(this)) revert Unauthorized();
        if (vault.positionLiquidity() == 0) revert RangeOutsideMandate();
        if (!MANDATE_REGISTRY.canOpenRound(mandateId)) revert MandateInactive(mandateId);
        if (MANDATE_REGISTRY.isCooldownActive(mandateId)) revert CooldownActive(mandateId);

        int24 currentTick = _currentTick(mandate.poolId);
        if (referenceTick != currentTick) revert TriggerNotMet(currentTick);
        if (!_triggerMet(vault, mandate.triggerBufferTicks, currentTick)) revert TriggerNotMet(currentTick);

        roundId = ++roundCount;
        Round storage round = _rounds[roundId];
        round.roundId = roundId;
        round.mandateId = mandateId;
        round.vault = mandate.vault;
        round.poolId = mandate.poolId;
        round.referenceTick = currentTick;
        round.currentTickAtOpen = currentTick;
        round.mandateVersion = mandate.version;
        round.openedAt = uint64(block.timestamp);
        round.proposalDeadline = uint64(block.timestamp) + mandate.proposalWindowSeconds;
        round.status = RoundStatus.Open;

        _activeRoundOfMandate[mandateId] = roundId;

        emit RoundOpened(roundId, mandateId, currentTick, round.proposalDeadline);
    }

    /// @notice Submit a candidate range. Constraint violations are recorded as rejected proposals
    ///         with a reason code; only state and authorization faults revert.
    function submitProposal(uint256 roundId, ProposalData calldata data)
        external
        returns (uint256 proposalId, bool accepted)
    {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Open) revert InvalidRoundState(roundId);
        if (block.timestamp > round.proposalDeadline) revert ProposalWindowClosed(roundId);
        if (round.proposalCount >= MAX_PROPOSALS_PER_ROUND) revert TooManyProposals(roundId);
        if (!KEEPER_REGISTRY.isEligible(msg.sender)) revert KeeperNotEligible(msg.sender);

        IMandateRegistry.Mandate memory mandate = MANDATE_REGISTRY.getMandate(round.mandateId);

        proposalId = ++proposalCount;
        Proposal storage proposal = _proposals[proposalId];
        proposal.proposalId = proposalId;
        proposal.roundId = roundId;
        proposal.keeper = msg.sender;
        proposal.tickLower = data.tickLower;
        proposal.tickUpper = data.tickUpper;
        proposal.referenceTick = round.referenceTick;
        proposal.maxTickDrift = data.maxTickDrift;
        proposal.requestedReward = data.requestedReward;
        proposal.mandateVersion = round.mandateVersion;
        proposal.submittedAt = uint64(block.timestamp);
        proposal.deadline = data.deadline;

        round.proposalCount += 1;
        _roundProposals[roundId].push(proposalId);

        bytes32 reason = _submissionFault(round, mandate, data);
        if (reason != bytes32(0)) {
            proposal.status = ProposalStatus.Rejected;
            emit ProposalRejected(roundId, proposalId, reason);
            return (proposalId, false);
        }

        proposal.widthWeight = mandate.widthWeight;
        proposal.centerWeight = mandate.centerWeight;
        proposal.rewardWeight = mandate.rewardWeight;
        (proposal.widthPenalty, proposal.centerPenalty, proposal.rewardPenalty, proposal.score) =
            _score(mandate, round.referenceTick, data.tickLower, data.tickUpper, data.requestedReward);
        proposal.status = ProposalStatus.Submitted;

        emit ProposalSubmitted(roundId, proposalId, msg.sender);
        return (proposalId, true);
    }

    /// @notice Select the best eligible proposal after the proposal window closes.
    /// @dev Permissionless and deterministic: lowest score, then lower reward, then earlier
    ///      submission, then keeper address ordering.
    function finalizeRound(uint256 roundId) external returns (uint256 selectedProposalId) {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Open) revert InvalidRoundState(roundId);
        if (block.timestamp <= round.proposalDeadline) revert ProposalWindowOpen(roundId);

        selectedProposalId = _selectBest(round);
        if (selectedProposalId == 0) {
            round.status = RoundStatus.Expired;
            delete _activeRoundOfMandate[round.mandateId];
            emit ProposalExpired(roundId, 0, 0);
            return 0;
        }

        Proposal storage proposal = _proposals[selectedProposalId];
        proposal.status = ProposalStatus.Selected;
        round.selectedProposalId = selectedProposalId;
        round.selectedAt = uint64(block.timestamp);
        round.executionDeadline = proposal.deadline;
        round.status = RoundStatus.Selected;

        emit ProposalSelected(roundId, selectedProposalId, proposal.keeper, proposal.score);
    }

    /// @notice Execute the selected proposal through the vault.
    /// @dev Only the selected keeper may call it, and every mandate, tick, drift and version
    ///      condition is rechecked here rather than trusted from proposal time.
    function executeProposal(uint256 roundId) external returns (uint256 newTokenId) {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Selected) revert RoundNotSelected(roundId);

        Proposal storage proposal = _proposals[round.selectedProposalId];
        if (msg.sender != proposal.keeper) revert Unauthorized();
        if (block.timestamp > proposal.deadline) revert ProposalPastDeadline(proposal.proposalId);

        IMandateRegistry.Mandate memory mandate = MANDATE_REGISTRY.getMandate(round.mandateId);
        _recheckExecution(round, proposal, mandate);

        IPositionVault.RebalanceRequest memory request = _buildRequest(round, proposal, mandate);
        uint256 oldTokenId = IPositionVault(round.vault).positionTokenId();

        try PositionVault(round.vault).executeRebalance(request, proposal.deadline) returns (uint256 tokenId) {
            newTokenId = tokenId;
            round.status = RoundStatus.Executed;
            proposal.status = ProposalStatus.Executed;
            delete _activeRoundOfMandate[round.mandateId];

            _releaseBond(round, proposal.keeper);
            KEEPER_REGISTRY.recordExecution(proposal.keeper, proposal.requestedReward);
            MANDATE_REGISTRY.recordExecution(round.mandateId);

            emit RebalanceExecuted(
                round.mandateId, roundId, proposal.keeper, oldTokenId, tokenId, proposal.tickLower, proposal.tickUpper
            );
        } catch {
            // The vault call reverted atomically, so position and balances are unchanged. Record the
            // failure and free the bond; the keeper keeps its history but earns nothing.
            round.status = RoundStatus.Failed;
            proposal.status = ProposalStatus.Failed;
            delete _activeRoundOfMandate[round.mandateId];
            _releaseBond(round, proposal.keeper);
            emit RoundFailed(roundId);
        }
    }

    /// @notice Mark a selected round expired after its execution deadline, applying the objective
    ///         keeper expiry penalty and freeing the remaining bond. Permissionless.
    function expireSelectedProposal(uint256 roundId) external returns (uint256 slashedAmount) {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Selected) revert RoundNotSelected(roundId);

        Proposal storage proposal = _proposals[round.selectedProposalId];
        if (block.timestamp <= proposal.deadline) revert ExecutionWindowOpen(proposal.proposalId);

        round.status = RoundStatus.Expired;
        proposal.status = ProposalStatus.Expired;
        delete _activeRoundOfMandate[round.mandateId];

        if (round.bondLocked != 0) {
            uint256 lockedBefore = KEEPER_REGISTRY.getKeeper(proposal.keeper).lockedStake;
            KEEPER_REGISTRY.recordExpiry(proposal.keeper, roundId);
            uint256 lockedAfter = KEEPER_REGISTRY.getKeeper(proposal.keeper).lockedStake;
            slashedAmount = lockedBefore - lockedAfter;

            uint256 releasable = lockedAfter >= round.bondLocked ? round.bondLocked : lockedAfter;
            if (releasable > 0) KEEPER_REGISTRY.releaseBond(proposal.keeper, releasable);
            round.bondLocked = 0;
        }

        emit ProposalExpired(roundId, proposal.proposalId, slashedAmount);
    }

    /// @notice LP/owner or admin emergency stop for an open or selected round.
    function cancelRound(uint256 roundId) external {
        Round storage round = _rounds[roundId];
        if (round.status != RoundStatus.Open && round.status != RoundStatus.Selected) {
            revert InvalidRoundState(roundId);
        }

        IMandateRegistry.Mandate memory mandate = MANDATE_REGISTRY.getMandate(round.mandateId);
        if (msg.sender != mandate.owner && msg.sender != admin) revert Unauthorized();

        if (round.status == RoundStatus.Selected) {
            Proposal storage proposal = _proposals[round.selectedProposalId];
            proposal.status = ProposalStatus.Cancelled;
            _releaseBond(round, proposal.keeper);
        }

        round.status = RoundStatus.Cancelled;
        delete _activeRoundOfMandate[round.mandateId];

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
        if (proposal.proposalId == 0) revert ProposalNotFound(proposalId);
        if (proposal.roundId != roundId) revert ProposalNotFound(proposalId);
        return proposal;
    }

    function getScoreBreakdown(uint256 roundId, uint256 proposalId) external view returns (ScoreBreakdown memory) {
        Proposal memory proposal = _proposals[proposalId];
        if (proposal.proposalId == 0 || proposal.roundId != roundId) revert ProposalNotFound(proposalId);

        return ScoreBreakdown({
            widthPenalty: proposal.widthPenalty,
            centerPenalty: proposal.centerPenalty,
            rewardPenalty: proposal.rewardPenalty,
            widthWeight: proposal.widthWeight,
            centerWeight: proposal.centerWeight,
            rewardWeight: proposal.rewardWeight,
            weightScale: WEIGHT_SCALE,
            score: proposal.score
        });
    }

    function getRoundProposals(uint256 roundId) external view returns (uint256[] memory) {
        return _roundProposals[roundId];
    }

    function activeRoundOf(bytes32 mandateId) external view returns (uint256) {
        return _activeRoundOfMandate[mandateId];
    }

    function maxProposalsPerRound() external pure returns (uint32) {
        return MAX_PROPOSALS_PER_ROUND;
    }

    // ------------------------------------------------------------------ internals

    function _submissionFault(Round storage round, IMandateRegistry.Mandate memory mandate, ProposalData calldata data)
        private
        view
        returns (bytes32)
    {
        if (uint256(mandate.status) != uint256(IMandateRegistry.MandateStatus.Active)) return REASON_INACTIVE;
        if (mandate.version != round.mandateVersion) return REASON_VERSION;
        if (data.deadline <= block.timestamp || data.deadline > round.proposalDeadline + executionWindow) {
            return REASON_DEADLINE;
        }
        if (data.requestedReward > mandate.maxKeeperReward) return REASON_REWARD;
        if (data.maxTickDrift > mandate.maxTickDrift) return REASON_DRIFT;

        if (data.tickLower >= data.tickUpper) return REASON_TICKS;
        if (data.tickLower < TickMath.MIN_TICK || data.tickUpper > TickMath.MAX_TICK) return REASON_TICKS;
        int24 spacing = mandate.tickSpacing;
        if (data.tickLower % spacing != 0 || data.tickUpper % spacing != 0) return REASON_SPACING;

        int256 width = int256(data.tickUpper) - int256(data.tickLower);
        if (width < int256(uint256(mandate.minWidth)) || width > int256(uint256(mandate.maxWidth))) {
            return REASON_WIDTH;
        }

        if (!MANDATE_REGISTRY.isRangeAllowed(round.mandateId, round.referenceTick, data.tickLower, data.tickUpper)) {
            return REASON_CENTER;
        }

        if (mandate.requireTickContainment) {
            int24 currentTick = _currentTick(round.poolId);
            if (currentTick < data.tickLower || currentTick > data.tickUpper) return REASON_CONTAINMENT;
        }

        return bytes32(0);
    }

    function _recheckExecution(Round storage round, Proposal storage proposal, IMandateRegistry.Mandate memory mandate)
        private
        view
    {
        if (uint256(mandate.status) != uint256(IMandateRegistry.MandateStatus.Active)) {
            revert MandateInactive(round.mandateId);
        }
        if (
            mandate.version != proposal.mandateVersion
                || !MANDATE_REGISTRY.isVersionCurrent(round.mandateId, proposal.mandateVersion)
        ) {
            revert MandateVersionMismatch(round.mandateId, proposal.mandateVersion);
        }
        if (IPositionVault(round.vault).coordinator() != address(this)) revert Unauthorized();
        if (!MANDATE_REGISTRY.isRangeAllowed(
                round.mandateId, round.referenceTick, proposal.tickLower, proposal.tickUpper
            )) {
            revert RangeOutsideMandate();
        }
        if (proposal.requestedReward > mandate.maxKeeperReward) {
            revert RewardLimitExceeded(proposal.requestedReward, mandate.maxKeeperReward);
        }

        int24 currentTick = _currentTick(round.poolId);
        int256 drift = int256(currentTick) - int256(round.referenceTick);
        if (drift < 0) drift = -drift;
        if (drift > int256(uint256(proposal.maxTickDrift))) {
            revert TickDriftExceeded(currentTick, round.referenceTick, proposal.maxTickDrift);
        }
        if (mandate.requireTickContainment && (currentTick < proposal.tickLower || currentTick > proposal.tickUpper)) {
            revert RangeOutsideMandate();
        }
    }

    function _buildRequest(Round storage round, Proposal storage proposal, IMandateRegistry.Mandate memory mandate)
        private
        view
        returns (IPositionVault.RebalanceRequest memory request)
    {
        IPositionVault vault = IPositionVault(round.vault);
        uint128 liquidity = vault.positionLiquidity();

        (uint256 expected0, uint256 expected1) =
            _decreaseProceeds(round.poolId, vault.currentTickLower(), vault.currentTickUpper(), liquidity);
        uint256 keeper = 10_000 - uint256(mandate.maxSlippageBps);

        request = IPositionVault.RebalanceRequest({
            tickLower: proposal.tickLower,
            tickUpper: proposal.tickUpper,
            liquidity: liquidity,
            amount0Max: mandate.maxAmount0,
            amount1Max: mandate.maxAmount1,
            amount0Min: uint128((expected0 * keeper) / 10_000),
            amount1Min: uint128((expected1 * keeper) / 10_000)
        });
    }

    /// @dev Token amounts returned by removing `liquidity` from [tickLower, tickUpper] at the current
    ///      price. Used only to derive LP-configured minimum amounts out.
    function _decreaseProceeds(bytes32 poolId, int24 tickLower, int24 tickUpper, uint128 liquidity)
        private
        view
        returns (uint256 amount0, uint256 amount1)
    {
        (uint160 sqrtPriceX96,,,) = POOL_MANAGER.getSlot0(PoolId.wrap(poolId));
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(tickUpper);
        return _amountsForLiquidity(sqrtPriceX96, sqrtLower, sqrtUpper, liquidity);
    }

    function _amountsForLiquidity(uint160 sqrtPriceX96, uint160 sqrtLower, uint160 sqrtUpper, uint128 liquidity)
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

    function _selectBest(Round storage round) private returns (uint256 bestId) {
        uint256[] storage ids = _roundProposals[round.roundId];

        while (true) {
            bestId = 0;
            for (uint256 i; i < ids.length; i++) {
                Proposal storage candidate = _proposals[ids[i]];
                if (candidate.status != ProposalStatus.Submitted) continue;
                if (!MANDATE_REGISTRY.isVersionCurrent(round.mandateId, candidate.mandateVersion)) {
                    candidate.status = ProposalStatus.Rejected;
                    emit ProposalRejected(round.roundId, candidate.proposalId, REASON_VERSION);
                    continue;
                }
                if (!KEEPER_REGISTRY.isEligible(candidate.keeper)) {
                    candidate.status = ProposalStatus.Rejected;
                    emit ProposalRejected(round.roundId, candidate.proposalId, keccak256("KEEPER_INELIGIBLE"));
                    continue;
                }
                if (bestId == 0 || _isBetter(candidate, _proposals[bestId])) bestId = candidate.proposalId;
            }

            if (bestId == 0 || selectionBond == 0) return bestId;

            if (_lockBond(_proposals[bestId].keeper)) {
                round.bondLocked = selectionBond;
                return bestId;
            }

            // Keeper cannot cover the selection bond any more; reject it and pick the next best.
            _proposals[bestId].status = ProposalStatus.Rejected;
            emit ProposalRejected(round.roundId, bestId, keccak256("BOND_UNAVAILABLE"));
        }
    }

    /// @dev Tie-breakers, in order: lower score, lower reward, earlier submission, keeper address,
    ///      then proposal id. The last two make the ordering total even for one keeper submitting in
    ///      the same block, so the winner never depends on array iteration order.
    function _isBetter(Proposal storage candidate, Proposal storage incumbent) private view returns (bool) {
        if (candidate.score != incumbent.score) return candidate.score < incumbent.score;
        if (candidate.requestedReward != incumbent.requestedReward) {
            return candidate.requestedReward < incumbent.requestedReward;
        }
        if (candidate.submittedAt != incumbent.submittedAt) return candidate.submittedAt < incumbent.submittedAt;
        if (candidate.keeper != incumbent.keeper) return candidate.keeper < incumbent.keeper;
        return candidate.proposalId < incumbent.proposalId;
    }

    function _lockBond(address keeper) private returns (bool) {
        try KEEPER_REGISTRY.lockBond(keeper, selectionBond) {
            return true;
        } catch {
            return false;
        }
    }

    function _releaseBond(Round storage round, address keeper) private {
        uint256 amount = round.bondLocked;
        if (amount == 0) return;
        round.bondLocked = 0;
        KEEPER_REGISTRY.releaseBond(keeper, amount);
    }

    function _score(
        IMandateRegistry.Mandate memory mandate,
        int24 referenceTick,
        int24 tickLower,
        int24 tickUpper,
        uint256 requestedReward
    ) private pure returns (uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint256 score) {
        widthPenalty = _widthPenalty(mandate, tickLower, tickUpper);
        centerPenalty = _centerPenalty(mandate, referenceTick, tickLower, tickUpper);
        rewardPenalty = _rewardPenalty(requestedReward, mandate.maxKeeperReward);
        score = _weightedScore(widthPenalty, centerPenalty, rewardPenalty, mandate);
    }

    /// @dev |proposedWidth − targetWidth| * SCORE_SCALE / maxWidth, in [0, SCORE_SCALE].
    function _widthPenalty(IMandateRegistry.Mandate memory mandate, int24 tickLower, int24 tickUpper)
        private
        pure
        returns (uint256)
    {
        int256 delta = (int256(tickUpper) - int256(tickLower)) - int256(uint256(mandate.targetWidth));
        if (delta < 0) delta = -delta;
        // |width − target| ≤ maxWidth ≤ 1.8e6 ticks, so the product is far below 2^256.
        return (uint256(delta) * SCORE_SCALE) / uint256(mandate.maxWidth);
    }

    /// @dev |proposedCentre − referenceTick| * SCORE_SCALE / maxCenterDeviation, in [0, SCORE_SCALE].
    function _centerPenalty(
        IMandateRegistry.Mandate memory mandate,
        int24 referenceTick,
        int24 tickLower,
        int24 tickUpper
    ) private pure returns (uint256) {
        if (mandate.maxCenterDeviation == 0) return 0;
        int256 deviation = (int256(tickLower) + int256(tickUpper)) / 2 - int256(referenceTick);
        if (deviation < 0) deviation = -deviation;
        // deviation ≤ maxCenterDeviation ≤ 5e5, so the product is far below 2^256.
        return (uint256(deviation) * SCORE_SCALE) / uint256(mandate.maxCenterDeviation);
    }

    /// @dev requestedReward * SCORE_SCALE / maxKeeperReward, in [0, SCORE_SCALE].
    function _rewardPenalty(uint256 requestedReward, uint256 maxKeeperReward) private pure returns (uint256) {
        return maxKeeperReward == 0 ? 0 : FullMath.mulDiv(requestedReward, SCORE_SCALE, maxKeeperReward);
    }

    function _weightedScore(
        uint256 widthPenalty,
        uint256 centerPenalty,
        uint256 rewardPenalty,
        IMandateRegistry.Mandate memory mandate
    ) private pure returns (uint256) {
        return computeScore(
            widthPenalty, centerPenalty, rewardPenalty, mandate.widthWeight, mandate.centerWeight, mandate.rewardWeight
        );
    }

    /// @notice Weighted integer score of normalised penalty components. Lower is better.
    /// @dev Pure and caller-independent: the same components and weights always yield the same
    ///      score. Penalties are bounded to SCORE_SCALE and weights to MAX_WEIGHT with a fixed sum,
    ///      so the score is bounded by SCORE_SCALE and the arithmetic cannot overflow.
    function computeScore(
        uint256 widthPenalty,
        uint256 centerPenalty,
        uint256 rewardPenalty,
        uint32 widthWeight,
        uint32 centerWeight,
        uint32 rewardWeight
    ) public pure returns (uint256) {
        _validateWeights(widthWeight, centerWeight, rewardWeight);
        if (widthPenalty > SCORE_SCALE || centerPenalty > SCORE_SCALE || rewardPenalty > SCORE_SCALE) {
            revert InvalidScoreComponent();
        }

        // Every penalty is at most 1e18 and every weight at most 8e5, so each product is at most
        // 8e23 and the sum at most 2.4e24: checked arithmetic cannot overflow here.
        uint256 weighted = widthPenalty * widthWeight + centerPenalty * centerWeight + rewardPenalty * rewardWeight;
        return weighted / WEIGHT_SCALE;
    }

    function _validateWeights(uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight) private pure {
        if (widthWeight > MAX_WEIGHT || centerWeight > MAX_WEIGHT || rewardWeight > MAX_WEIGHT) {
            revert InvalidScoringWeights();
        }
        if (uint256(widthWeight) + centerWeight + rewardWeight != uint256(WEIGHT_SCALE)) {
            revert InvalidScoringWeights();
        }
    }

    function _triggerMet(IPositionVault vault, uint24 buffer, int24 currentTick) private view returns (bool) {
        int24 lower = vault.currentTickLower();
        int24 upper = vault.currentTickUpper();
        if (currentTick < lower || currentTick > upper) return true;

        return currentTick <= lower + int24(uint24(buffer)) || currentTick >= upper - int24(uint24(buffer));
    }

    function _currentTick(bytes32 poolId) private view returns (int24 tick) {
        (uint160 sqrtPriceX96, int24 currentTick,,) = POOL_MANAGER.getSlot0(PoolId.wrap(poolId));
        if (sqrtPriceX96 == 0) revert InvalidConfiguration();
        return currentTick;
    }

    // ------------------------------------------------------------------ administration

    function setExecutionWindow(uint32 seconds_) external onlyAdmin {
        if (seconds_ == 0 || seconds_ > MAX_EXECUTION_WINDOW) revert InvalidConfiguration();
        executionWindow = seconds_;
        emit ExecutionWindowUpdated(seconds_);
    }

    function setSelectionBond(uint256 amount) external onlyAdmin {
        selectionBond = amount;
        emit SelectionBondUpdated(amount);
    }

    function setAdmin(address admin_) external onlyAdmin {
        if (admin_ == address(0)) revert InvalidConfiguration();
        admin = admin_;
        emit AdminUpdated(admin_);
    }
}
