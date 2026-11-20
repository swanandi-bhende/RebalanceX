// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {BalanceDelta} from "v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "v4-core/src/types/PoolOperation.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "v4-core/src/libraries/SqrtPriceMath.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";

import {RebalanceXVaultHarness} from "./PositionVault.t.sol";
import {PositionVault} from "../src/PositionVault.sol";
import {KeeperRegistry} from "../src/KeeperRegistry.sol";
import {RebalanceCoordinator} from "../src/RebalanceCoordinator.sol";
import {RewardEscrow} from "../src/RewardEscrow.sol";
import {ScoringLib} from "../src/libraries/ScoringLib.sol";
import {IMandateRegistry} from "../src/interfaces/IMandateRegistry.sol";
import {IKeeperRegistry} from "../src/interfaces/IKeeperRegistry.sol";
import {IPositionVault} from "../src/interfaces/IPositionVault.sol";
import {LiquidityAction} from "../src/interfaces/IRebalanceXAuthorization.sol";

interface IERC20Move {
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @dev Minimal swap executor so tests can move the pool tick without a router.
contract PriceMover {
    IPoolManager private immutable manager;

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    function move(PoolKey calldata key, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96) external {
        manager.unlock(abi.encode(key, zeroForOne, amountSpecified, sqrtPriceLimitX96));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(manager), "only pool manager");
        (PoolKey memory key, bool zeroForOne, int256 amountSpecified, uint160 limit) =
            abi.decode(data, (PoolKey, bool, int256, uint160));

        BalanceDelta delta = manager.swap(
            key, SwapParams({zeroForOne: zeroForOne, amountSpecified: amountSpecified, sqrtPriceLimitX96: limit}), ""
        );

        _settle(key.currency0, delta.amount0());
        _settle(key.currency1, delta.amount1());
        return "";
    }

    function _settle(Currency currency, int128 delta) private {
        if (delta < 0) {
            uint256 amount = uint256(uint128(-delta));
            manager.sync(currency);
            IERC20Move(Currency.unwrap(currency)).transfer(address(manager), amount);
            manager.settle();
        } else if (delta > 0) {
            manager.take(currency, address(this), uint256(uint128(delta)));
        }
    }
}

contract RebalanceCoordinatorTest is RebalanceXVaultHarness {
    uint256 constant MIN_STAKE = 1_000e18;
    bytes32 constant REASON_WIDTH = keccak256("RANGE_WIDTH");
    bytes32 constant REASON_CENTER = keccak256("CENTER_DEVIATION");
    bytes32 constant REASON_SPACING = keccak256("TICK_SPACING");
    bytes32 constant REASON_TICKS = keccak256("INVALID_TICK_RANGE");
    bytes32 constant REASON_REWARD = keccak256("REWARD_LIMIT");
    bytes32 constant REASON_DEADLINE = keccak256("PROPOSAL_DEADLINE");
    bytes32 constant REASON_DRIFT = keccak256("TICK_DRIFT");
    bytes32 constant REASON_CONTAINMENT = keccak256("TICK_CONTAINMENT");

    event ProposalSelected(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score);
    bytes32 constant COORDINATOR_EXECUTED_SIG =
        keccak256("RebalanceExecuted(bytes32,uint256,address,uint256,uint256,int24,int24)");
    bytes32 constant KEEPER_PAID_SIG = keccak256("KeeperRewardPaid(address,bytes32,uint256)");
    event KeeperRewardPaid(address indexed keeper, bytes32 indexed mandateId, uint256 amount);
    event RewardEscrowRefunded(bytes32 indexed mandateId, address indexed lp, uint256 amount);

    MockERC20 stakeToken;
    MockERC20 rewardToken;
    KeeperRegistry keeperRegistry;
    RewardEscrow escrow;
    RebalanceCoordinator market;
    PriceMover mover;

    PositionVault managedVault;
    bytes32 activeMandate;

    address keeper1 = address(0x1111);
    address keeper2 = address(0x2222);
    address keeper3 = address(0x3333);

    function setUp() public override {
        super.setUp();

        stakeToken = new MockERC20("Stake Token", "STK", 18);
        rewardToken = new MockERC20("Reward Token", "RWD", 18);
        keeperRegistry = new KeeperRegistry(address(stakeToken), MIN_STAKE, 1 days, 1_000, address(this));
        escrow = new RewardEscrow(address(rewardToken), address(mandateRegistry));
        market = new RebalanceCoordinator(
            address(mandateRegistry), address(keeperRegistry), address(escrow), address(manager)
        );
        keeperRegistry.setOperator(address(market), true);
        rewardToken.mint(lp, 100e18);
        mover = new PriceMover(IPoolManager(address(manager)));

        token0.mint(address(mover), 1e21);
        token1.mint(address(mover), 1e21);

        _registerKeeper(keeper1);
        _registerKeeper(keeper2);
        _registerKeeper(keeper3);

        (managedVault, activeMandate) = _setupManagedVault("coordinator-mandate", _defaultParams(), 600, 1800);
    }

    // ------------------------------------------------------------------ setup helpers

    function _registerKeeper(address who) internal {
        stakeToken.mint(who, MIN_STAKE);
        vm.startPrank(who);
        stakeToken.approve(address(keeperRegistry), type(uint256).max);
        keeperRegistry.register(MIN_STAKE);
        vm.stopPrank();
    }

    function _defaultParams() internal pure returns (IMandateRegistry.MandateParams memory) {
        return IMandateRegistry.MandateParams({
            requireTickContainment: false,
            targetWidth: 1200,
            minWidth: 600,
            maxWidth: 2400,
            maxCenterDeviation: 300,
            triggerBufferTicks: 120,
            maxTickDrift: 60,
            maxSlippageBps: 100,
            maxAmount0: uint128(DEPOSIT),
            maxAmount1: uint128(DEPOSIT),
            maxKeeperReward: 1e18,
            cooldownSeconds: 300,
            proposalWindowSeconds: 600,
            widthWeight: 250_000,
            centerWeight: 250_000,
            rewardWeight: 500_000
        });
    }

    /// @dev New vault (coordinator = this coordinator) with an open position and its mandate, but no
    ///      reward escrow funding.
    function _createManagedVault(
        string memory seed,
        IMandateRegistry.MandateParams memory params,
        int24 tickLower,
        int24 tickUpper
    ) internal returns (PositionVault created, bytes32 mandateId) {
        created = _createVault(lp, keccak256(bytes(seed)), address(market));

        vm.startPrank(lp);
        // The mandate must exist before the first range is minted, so the vault can validate it.
        mandateId = mandateRegistry.createMandate(address(created), params);
        token0.approve(address(created), type(uint256).max);
        token1.approve(address(created), type(uint256).max);
        created.deposit(DEPOSIT, DEPOSIT);
        created.initializePosition(tickLower, tickUpper, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
        vm.stopPrank();
    }

    /// @dev Managed vault whose escrow is funded for the mandate's full reward cap, ready for orders.
    function _setupManagedVault(
        string memory seed,
        IMandateRegistry.MandateParams memory params,
        int24 tickLower,
        int24 tickUpper
    ) internal returns (PositionVault created, bytes32 mandateId) {
        (created, mandateId) = _createManagedVault(seed, params, tickLower, tickUpper);

        if (params.maxKeeperReward != 0) {
            vm.startPrank(lp);
            rewardToken.approve(address(escrow), type(uint256).max);
            escrow.deposit(mandateId, params.maxKeeperReward);
            vm.stopPrank();
        }
    }

    function _openRound() internal returns (uint256 roundId) {
        vm.prank(keeper1);
        roundId = market.openRound(activeMandate, 0);
    }

    function _propose(uint256 roundId, address who, int24 lower, int24 upper, uint256 reward)
        internal
        returns (uint256 proposalId, bool accepted)
    {
        return _proposeWithDrift(roundId, who, lower, upper, reward, 0);
    }

    function _proposeWithDrift(uint256 roundId, address who, int24 lower, int24 upper, uint256 reward, uint24 drift)
        internal
        returns (uint256 proposalId, bool accepted)
    {
        RebalanceCoordinator.ProposalData memory data = RebalanceCoordinator.ProposalData({
            tickLower: lower,
            tickUpper: upper,
            maxTickDrift: drift,
            requestedReward: reward,
            deadline: uint64(block.timestamp + 900)
        });
        vm.prank(who);
        (proposalId, accepted) = market.submitProposal(roundId, data);
    }

    function _closeProposalWindow(uint256 roundId) internal {
        vm.warp(market.getRound(roundId).proposalDeadline + 1);
    }

    function _rejectReason(uint256 roundId) internal returns (bytes32 reason) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = keccak256("ProposalRejected(uint256,uint256,bytes32)");
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == topic && uint256(logs[i].topics[1]) == roundId) {
                return abi.decode(logs[i].data, (bytes32));
            }
        }
        revert("no rejection");
    }

    // ------------------------------------------------------------------ round opening

    function test_OpenRoundRecordsMandateSnapshot() public {
        uint256 roundId = _openRound();
        RebalanceCoordinator.Round memory round = market.getRound(roundId);

        assertEq(round.roundId, roundId, "roundId");
        assertEq(round.mandateId, activeMandate, "mandate");
        assertEq(round.vault, address(managedVault), "vault");
        assertEq(round.poolId, keccak256(abi.encode(key)), "pool id");
        assertEq(uint256(int256(round.referenceTick)), 0, "reference tick");
        assertEq(uint256(int256(round.currentTickAtOpen)), 0, "tick at open");
        assertEq(uint256(round.mandateVersion), 1, "version");
        assertEq(round.proposalDeadline, uint64(block.timestamp + 600), "proposal deadline");
        assertEq(uint256(round.status), uint256(RebalanceCoordinator.RoundStatus.Open), "status");
        assertEq(market.activeRoundOf(activeMandate), roundId, "active round");
    }

    function test_OpenRoundIsPermissionless() public {
        vm.prank(keeper3);
        uint256 roundId = market.openRound(activeMandate, 0);
        assertEq(uint256(market.getRound(roundId).status), uint256(RebalanceCoordinator.RoundStatus.Open));
    }

    function test_OpenRoundRejectsStaleReferenceTick() public {
        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.TriggerNotMet.selector, int24(0)));
        market.openRound(activeMandate, 5);
    }

    function test_OpenRoundRejectsWhenTriggerNotMet() public {
        (PositionVault calmVault, bytes32 calmMandate) = _setupManagedVault("calm", _defaultParams(), -600, 600);

        // Tick 0 sits mid-range, outside the 120-tick buffer.
        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.TriggerNotMet.selector, int24(0)));
        market.openRound(calmMandate, 0);
        assertEq(uint256(calmVault.status()), uint256(IPositionVault.Status.Active));
    }

    function test_OpenRoundRejectsSecondOpenRound() public {
        uint256 roundId = _openRound();
        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.RoundAlreadyOpen.selector, activeMandate, roundId));
        market.openRound(activeMandate, 0);
    }

    function test_OpenRoundRejectsPausedMandate() public {
        vm.prank(lp);
        mandateRegistry.pauseMandate(activeMandate);

        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.MandateInactive.selector, activeMandate));
        market.openRound(activeMandate, 0);
    }

    function test_OpenRoundRejectsCooldown() public {
        vm.prank(address(market));
        mandateRegistry.recordExecution(activeMandate);

        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.CooldownActive.selector, activeMandate));
        market.openRound(activeMandate, 0);
    }

    function test_OpenRoundRejectsForeignVault() public {
        // The harness vault's coordinator is 0xC00D, not this market; its mandate already exists.
        bytes32 id = mandateRegistry.mandateForVault(address(vault));
        assertEq(id, vault.mandateId());

        vm.prank(keeper1);
        vm.expectRevert(RebalanceCoordinator.Unauthorized.selector);
        market.openRound(id, 0);
    }

    function test_OpenRoundRejectsVaultWithoutPosition() public {
        PositionVault empty = _createVault(lp, keccak256("empty-vault"), address(market));
        vm.prank(lp);
        bytes32 id = mandateRegistry.createMandate(address(empty), _defaultParams());

        vm.prank(keeper1);
        vm.expectRevert(RebalanceCoordinator.RangeOutsideMandate.selector);
        market.openRound(id, 0);
    }

    // ------------------------------------------------------------------ submissions

    function test_SubmitProposalRecordsScoredProposal() public {
        uint256 roundId = _openRound();
        (uint256 proposalId, bool accepted) = _propose(roundId, keeper1, -600, 600, 0);
        assertTrue(accepted, "accepted");

        RebalanceCoordinator.Proposal memory proposal = market.getProposal(roundId, proposalId);
        assertEq(proposal.proposalId, proposalId, "id");
        assertEq(proposal.roundId, roundId, "round");
        assertEq(proposal.keeper, keeper1, "keeper");
        assertEq(uint256(int256(proposal.tickLower)), uint256(int256(-600)), "lower");
        assertEq(uint256(int256(proposal.tickUpper)), uint256(int256(600)), "upper");
        assertEq(uint256(int256(proposal.referenceTick)), 0, "reference");
        assertEq(proposal.requestedReward, 0, "reward");
        assertEq(uint256(proposal.mandateVersion), 1, "version");
        assertEq(uint256(proposal.status), uint256(RebalanceCoordinator.ProposalStatus.Submitted), "status");
        assertEq(proposal.score, 0, "perfect score");

        assertEq(market.getRound(roundId).proposalCount, 1, "count");
        assertEq(market.getRoundProposals(roundId).length, 1, "index");
    }

    function test_SubmitProposalRejectsIneligibleKeeper() public {
        uint256 roundId = _openRound();

        address stranger = address(0x9999);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.KeeperNotEligible.selector, stranger));
        market.submitProposal(roundId, _proposalData(-600, 600, 0));

        keeperRegistry.setJailed(keeper2, true);
        vm.prank(keeper2);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.KeeperNotEligible.selector, keeper2));
        market.submitProposal(roundId, _proposalData(-600, 600, 0));
    }

    function test_SubmitProposalRejectsClosedWindow() public {
        uint256 roundId = _openRound();
        _closeProposalWindow(roundId);

        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.ProposalWindowClosed.selector, roundId));
        market.submitProposal(roundId, _proposalData(-600, 600, 0));
    }

    function test_SubmitProposalRejectsWhenRoundNotOpen() public {
        uint256 roundId = _openRound();
        _propose(roundId, keeper1, -600, 600, 0);
        _closeProposalWindow(roundId);
        market.finalizeRound(roundId);

        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.InvalidRoundState.selector, roundId));
        market.submitProposal(roundId, _proposalData(-600, 600, 0));
    }

    function test_ProposalCountIsBounded() public {
        uint256 roundId = _openRound();
        uint32 max = market.maxProposalsPerRound();

        for (uint32 i; i < max; i++) {
            _propose(roundId, keeper1, -600, 600, 0);
        }

        vm.prank(keeper2);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.TooManyProposals.selector, roundId));
        market.submitProposal(roundId, _proposalData(-600, 600, 0));
    }

    function _proposalData(int24 lower, int24 upper, uint256 reward)
        internal
        view
        returns (RebalanceCoordinator.ProposalData memory)
    {
        return RebalanceCoordinator.ProposalData({
            tickLower: lower,
            tickUpper: upper,
            maxTickDrift: 0,
            requestedReward: reward,
            deadline: uint64(block.timestamp + 900)
        });
    }

    function test_InvalidProposalsAreRecordedWithReasons() public {
        uint256 roundId = _openRound();

        vm.recordLogs();
        (, bool ok1) = _propose(roundId, keeper1, -600, 2400, 0); // width 3000 > maxWidth
        assertFalse(ok1, "width rejected");
        assertEq(_rejectReason(roundId), REASON_WIDTH, "width reason");

        vm.recordLogs();
        (, bool ok2) = _propose(roundId, keeper1, -601, 601, 0); // misaligned
        assertFalse(ok2, "spacing rejected");
        assertEq(_rejectReason(roundId), REASON_SPACING, "spacing reason");

        vm.recordLogs();
        (, bool ok3) = _propose(roundId, keeper1, 600, -600, 0); // inverted
        assertFalse(ok3, "ticks rejected");
        assertEq(_rejectReason(roundId), REASON_TICKS, "ticks reason");

        vm.recordLogs();
        (, bool ok4) = _propose(roundId, keeper1, -600, 600, 2e18); // reward cap 1e18
        assertFalse(ok4, "reward rejected");
        assertEq(_rejectReason(roundId), REASON_REWARD, "reward reason");

        vm.recordLogs();
        (, bool ok5) = _proposeWithDrift(roundId, keeper1, -600, 600, 0, 61); // mandate drift cap 60
        assertFalse(ok5, "drift rejected");
        assertEq(_rejectReason(roundId), REASON_DRIFT, "drift reason");

        // A range that satisfies width but misses the centre-deviation bound.
        vm.recordLogs();
        (, bool ok6) = _propose(roundId, keeper1, 300, 2100, 0); // centre 1200, deviation 1200 > 300
        assertFalse(ok6, "center rejected");
        assertEq(_rejectReason(roundId), REASON_CENTER, "center reason");

        // Rejected proposals never score and are not selectable.
        RebalanceCoordinator.Proposal memory last = market.getProposal(roundId, 6);
        assertEq(uint256(last.status), uint256(RebalanceCoordinator.ProposalStatus.Rejected));
        assertEq(last.score, 0, "unscored");
        assertEq(market.getRound(roundId).proposalCount, 6, "counted against the bound");
    }

    function test_ProposalDeadlineMustFitExecutionWindow() public {
        uint256 roundId = _openRound();

        // Deadline already in the past.
        vm.prank(keeper1);
        vm.recordLogs();
        (, bool ok) = market.submitProposal(
            roundId,
            RebalanceCoordinator.ProposalData({
                tickLower: -600,
                tickUpper: 600,
                maxTickDrift: 0,
                requestedReward: 0,
                deadline: uint64(block.timestamp - 1)
            })
        );
        assertFalse(ok);
        assertEq(_rejectReason(roundId), REASON_DEADLINE);

        // Deadline beyond the execution window.
        vm.prank(keeper1);
        vm.recordLogs();
        (, bool ok2) = market.submitProposal(
            roundId,
            RebalanceCoordinator.ProposalData({
                tickLower: -600,
                tickUpper: 600,
                maxTickDrift: 0,
                requestedReward: 0,
                deadline: uint64(block.timestamp + 600 + 1800 + 1)
            })
        );
        assertFalse(ok2);
        assertEq(_rejectReason(roundId), REASON_DEADLINE);
    }

    function test_TickContainmentEnforcedWhenConfigured() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.requireTickContainment = true;
        params.maxCenterDeviation = 1000;

        (, bytes32 containmentMandate) = _setupManagedVault("containment", params, 600, 1800);

        vm.prank(keeper1);
        uint256 roundId = market.openRound(containmentMandate, 0);

        // Centre 900 is within the wider deviation bound, but the range excludes tick 0.
        vm.prank(keeper1);
        vm.recordLogs();
        (, bool ok) = market.submitProposal(roundId, _proposalData(600, 1200, 0));
        assertFalse(ok, "containment rejected");
        assertEq(_rejectReason(roundId), REASON_CONTAINMENT);

        // A range that contains the tick is accepted.
        (, bool ok2) = _propose(roundId, keeper1, -600, 600, 0);
        assertTrue(ok2, "containing range accepted");
    }

    // ------------------------------------------------------------------ scoring

    function test_ScoreBreakdownComponents() public {
        uint256 roundId = _openRound();

        (uint256 exact,) = _propose(roundId, keeper1, -600, 600, 0);
        (uint256 offset,) = _propose(roundId, keeper2, -540, 540, 0); // width 1080, delta 120
        (uint256 reward,) = _propose(roundId, keeper3, -600, 600, 1e18); // max reward

        RebalanceCoordinator.ScoreBreakdown memory exactBreakdown = market.getScoreBreakdown(roundId, exact);
        assertEq(exactBreakdown.widthPenalty, 0, "exact width");
        assertEq(exactBreakdown.centerPenalty, 0, "exact center");
        assertEq(exactBreakdown.rewardPenalty, 0, "no reward");
        assertEq(exactBreakdown.score, 0, "best score");
        assertEq(exactBreakdown.widthWeight, 250_000, "width weight");
        assertEq(exactBreakdown.centerWeight, 250_000, "centre weight");
        assertEq(exactBreakdown.rewardWeight, 500_000, "reward weight");
        assertEq(exactBreakdown.weightScale, 1e6, "weights are ppm");

        RebalanceCoordinator.ScoreBreakdown memory offsetBreakdown = market.getScoreBreakdown(roundId, offset);
        assertEq(offsetBreakdown.widthPenalty, (120 * 1e18) / 2400, "width penalty");
        assertEq(offsetBreakdown.centerPenalty, 0, "offset centered at zero");
        assertEq(offsetBreakdown.score, 12_500_000_000_000_000, "width penalty at 25%");

        RebalanceCoordinator.ScoreBreakdown memory rewardBreakdown = market.getScoreBreakdown(roundId, reward);
        assertEq(rewardBreakdown.rewardPenalty, 1e18, "full reward penalty");
        assertEq(rewardBreakdown.score, 5e17, "reward penalty at 50%");
    }

    function test_ScoreUsesMandateWeights() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.widthWeight = 0;
        params.centerWeight = 200_000;
        params.rewardWeight = 800_000;
        (, bytes32 weightedMandate) = _setupManagedVault("weighted", params, 600, 1800);

        vm.prank(keeper1);
        uint256 roundId = market.openRound(weightedMandate, 0);

        (uint256 id, bool ok) = _propose(roundId, keeper1, -600, 600, 1e18);
        assertTrue(ok, "accepted");

        RebalanceCoordinator.ScoreBreakdown memory breakdown = market.getScoreBreakdown(roundId, id);
        assertEq(breakdown.widthPenalty, 0, "exact width");
        assertEq(breakdown.centerPenalty, 0, "exact centre");
        assertEq(breakdown.rewardPenalty, 1e18, "max reward");
        assertEq(breakdown.widthWeight, 0, "width ignored by LP");
        assertEq(breakdown.centerWeight, 200_000, "centre weight");
        assertEq(breakdown.rewardWeight, 800_000, "reward weight");
        assertEq(breakdown.score, 8e17, "reward applied at 80%");
    }

    function test_ComputeScoreValidatesWeightsAndComponents() public {
        assertEq(market.computeScore(0, 0, 0, 250_000, 250_000, 500_000), 0, "zero score");
        assertEq(market.computeScore(1e18, 0, 0, 250_000, 250_000, 500_000), 2.5e17, "width at 25%");
        assertEq(market.computeScore(0, 1e18, 0, 250_000, 250_000, 500_000), 2.5e17, "centre at 25%");
        assertEq(market.computeScore(0, 0, 1e18, 250_000, 250_000, 500_000), 5e17, "reward at 50%");

        // Weights must sum to exactly 1e6.
        vm.expectRevert(ScoringLib.InvalidScoringWeights.selector);
        market.computeScore(0, 0, 0, 500_000, 500_000, 500_000);

        // No single weight may exceed 80% even when the sum is correct.
        vm.expectRevert(ScoringLib.InvalidScoringWeights.selector);
        market.computeScore(0, 0, 0, 800_001, 199_999, 0);

        // Penalties are normalised to 1e18 and cannot exceed it.
        vm.expectRevert(ScoringLib.InvalidScoreComponent.selector);
        market.computeScore(1e18 + 1, 0, 0, 250_000, 250_000, 500_000);
    }

    function test_ScoreSnapshotIsImmutableAfterMandateUpdate() public {
        uint256 roundId = _openRound();
        (uint256 id,) = _propose(roundId, keeper1, -540, 540, 2e17);

        RebalanceCoordinator.ScoreBreakdown memory before = market.getScoreBreakdown(roundId, id);

        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.widthWeight = 0;
        params.centerWeight = 300_000;
        params.rewardWeight = 700_000;
        vm.prank(lp);
        mandateRegistry.updateMandate(activeMandate, params);

        RebalanceCoordinator.ScoreBreakdown memory afterUpdate = market.getScoreBreakdown(roundId, id);
        assertEq(afterUpdate.score, before.score, "score is fixed at submission");
        assertEq(afterUpdate.widthWeight, 250_000, "weights captured from the mandate");
        assertEq(afterUpdate.widthPenalty, before.widthPenalty, "component unchanged");
    }

    function test_ScoreIsDeterministicAcrossCallers() public {
        uint256 roundId = _openRound();
        (uint256 id,) = _propose(roundId, keeper1, -540, 660, 5e17);

        uint256 first = market.getProposal(roundId, id).score;
        vm.prank(address(0xBEEF));
        uint256 second = market.getProposal(roundId, id).score;
        assertEq(first, second, "same score for any caller");
    }

    // ------------------------------------------------------------------ finalisation

    function test_FinalizeRequiresClosedWindow() public {
        uint256 roundId = _openRound();
        _propose(roundId, keeper1, -600, 600, 0);

        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.ProposalWindowOpen.selector, roundId));
        market.finalizeRound(roundId);
    }

    function test_FinalizeSelectsLowestScore() public {
        uint256 roundId = _openRound();
        (uint256 best,) = _propose(roundId, keeper1, -600, 600, 0);
        _propose(roundId, keeper2, -540, 660, 0);
        _propose(roundId, keeper3, -600, 600, 1e18);
        _closeProposalWindow(roundId);

        vm.expectEmit(true, true, true, true);
        emit ProposalSelected(roundId, best, keeper1, 0);
        uint256 selected = market.finalizeRound(roundId);

        assertEq(selected, best, "selected");
        RebalanceCoordinator.Round memory round = market.getRound(roundId);
        assertEq(uint256(round.status), uint256(RebalanceCoordinator.RoundStatus.Selected), "status");
        assertEq(round.selectedProposalId, best, "round stores winner");
        assertEq(
            uint256(market.getProposal(roundId, best).status), uint256(RebalanceCoordinator.ProposalStatus.Selected)
        );
    }

    function test_FinalizeTieBreaksOnReward() public {
        uint256 roundId = _openRound();
        // Width delta 120 costs 5e16 * 25% = 1.25e16; an exact-width proposal pays reward * 50%, so
        // a 2.5e16 reward also scores 1.25e16.
        (uint256 cheaper,) = _propose(roundId, keeper2, -540, 540, 0);
        (uint256 equalScore,) = _propose(roundId, keeper1, -600, 600, 25_000_000_000_000_000);
        assertEq(market.getProposal(roundId, cheaper).score, market.getProposal(roundId, equalScore).score);

        _closeProposalWindow(roundId);
        uint256 selected = market.finalizeRound(roundId);
        assertEq(selected, cheaper, "lower reward wins the tie");
    }

    function test_FinalizeTieBreaksOnEarlierSubmission() public {
        uint256 roundId = _openRound();
        (uint256 first,) = _propose(roundId, keeper2, -600, 600, 0);
        vm.warp(block.timestamp + 10);
        (uint256 second,) = _propose(roundId, keeper1, -600, 600, 0);
        assertLt(first, second);

        _closeProposalWindow(roundId);
        assertEq(market.finalizeRound(roundId), first, "earlier submission wins");
    }

    function test_FinalizeTieBreaksOnAddressOrder() public {
        uint256 roundId = _openRound();
        // Same block: keeper2 (0x2222) submits before keeper1 (0x1111), but same range and reward.
        _propose(roundId, keeper2, -600, 600, 0);
        (uint256 second, bool ok) = _propose(roundId, keeper1, -600, 600, 0);
        assertTrue(ok, "accepted");

        _closeProposalWindow(roundId);
        uint256 selected = market.finalizeRound(roundId);
        assertEq(selected, second, "lower address wins the final tie");
    }

    function test_FinalizeTieBreaksOnProposalIdForSameKeeper() public {
        uint256 roundId = _openRound();
        (uint256 first,) = _propose(roundId, keeper1, -600, 600, 0);
        (uint256 second,) = _propose(roundId, keeper1, -600, 600, 0);
        assertEq(market.getProposal(roundId, first).submittedAt, market.getProposal(roundId, second).submittedAt);

        _closeProposalWindow(roundId);
        assertEq(market.finalizeRound(roundId), first, "earlier proposal id wins the total order");
    }

    function test_FinalizeExpiresWhenNothingEligible() public {
        uint256 roundId = _openRound();
        _propose(roundId, keeper1, -600, 2400, 0); // rejected
        _closeProposalWindow(roundId);

        assertEq(market.finalizeRound(roundId), 0, "no winner");
        assertEq(uint256(market.getRound(roundId).status), uint256(RebalanceCoordinator.RoundStatus.Expired));
        assertEq(market.activeRoundOf(activeMandate), 0, "round cleared");
    }

    function test_FinalizeRejectsProposalsAfterMandateUpdate() public {
        uint256 roundId = _openRound();
        (uint256 proposalId,) = _propose(roundId, keeper1, -600, 600, 0);

        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.cooldownSeconds = 301;
        vm.prank(lp);
        mandateRegistry.updateMandate(activeMandate, params);

        _closeProposalWindow(roundId);
        vm.recordLogs();
        assertEq(market.finalizeRound(roundId), 0, "stale proposal not selectable");
        assertEq(
            uint256(market.getProposal(roundId, proposalId).status),
            uint256(RebalanceCoordinator.ProposalStatus.Rejected)
        );
    }

    function test_FinalizeIsPermissionlessAndOneShot() public {
        uint256 roundId = _openRound();
        _propose(roundId, keeper1, -600, 600, 0);
        _closeProposalWindow(roundId);

        vm.prank(address(0xBEEF));
        market.finalizeRound(roundId);

        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.InvalidRoundState.selector, roundId));
        market.finalizeRound(roundId);
    }

    // ------------------------------------------------------------------ execution

    function _selectedRound() internal returns (uint256 roundId, uint256 proposalId) {
        roundId = _openRound();
        (proposalId,) = _propose(roundId, keeper1, -600, 600, 5e17);
        _closeProposalWindow(roundId);
        assertEq(market.finalizeRound(roundId), proposalId);
    }

    function test_ExecuteProposalMovesRangeThroughVault() public {
        (uint256 roundId, uint256 proposalId) = _selectedRound();
        uint256 oldTokenId = managedVault.positionTokenId();

        vm.prank(keeper1);
        uint256 newTokenId = market.executeProposal(roundId);

        assertTrue(newTokenId != oldTokenId, "new NFT");
        assertEq(managedVault.positionTokenId(), newTokenId, "vault token id");
        assertEq(posm.ownerOf(newTokenId), address(managedVault), "vault owns NFT");
        assertEq(uint256(int256(managedVault.currentTickLower())), uint256(int256(-600)), "new lower");
        assertEq(uint256(int256(managedVault.currentTickUpper())), uint256(int256(600)), "new upper");

        RebalanceCoordinator.Round memory round = market.getRound(roundId);
        assertEq(uint256(round.status), uint256(RebalanceCoordinator.RoundStatus.Executed), "round executed");
        assertEq(market.activeRoundOf(activeMandate), 0, "round cleared");
        assertEq(
            uint256(market.getProposal(roundId, proposalId).status),
            uint256(RebalanceCoordinator.ProposalStatus.Executed)
        );

        IKeeperRegistry.Keeper memory keeper = keeperRegistry.getKeeper(keeper1);
        assertEq(uint256(keeper.successfulExecutions), 1, "execution counted");
        assertEq(keeper.totalRewardsEarned, 5e17, "reward recorded");
        assertTrue(mandateRegistry.isCooldownActive(activeMandate), "cooldown started");

        assertEq(rewardToken.balanceOf(keeper1), 5e17, "keeper paid from escrow");
        assertEq(escrow.escrowOf(activeMandate), 5e17, "unused escrow stays with the LP");
    }

    /// @dev Finds the first log from `emitter` with the given topic0.
    function _findLog(Vm.Log[] memory logs, address emitter, bytes32 topic0)
        internal
        pure
        returns (Vm.Log memory found, bool ok)
    {
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == emitter && logs[i].topics[0] == topic0) return (logs[i], true);
        }
    }

    /// @dev Underlying token value of a range at the pool's 1:1 setup price, used to prove the
    ///      migration moved principal between the vault's cash and its position without losing any.
    function _positionValue(int24 tickLower, int24 tickUpper, uint128 liquidity)
        internal
        pure
        returns (uint256 amount0, uint256 amount1)
    {
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(tickUpper);
        if (SQRT_PRICE_1_1 <= sqrtLower) {
            amount0 = SqrtPriceMath.getAmount0Delta(sqrtLower, sqrtUpper, liquidity, false);
        } else if (SQRT_PRICE_1_1 >= sqrtUpper) {
            amount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtUpper, liquidity, false);
        } else {
            amount0 = SqrtPriceMath.getAmount0Delta(SQRT_PRICE_1_1, sqrtUpper, liquidity, false);
            amount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, SQRT_PRICE_1_1, liquidity, false);
        }
    }

    /// @dev Checks the vault-side migration event without inflating the test's stack frame.
    function _assertVaultExecutionEvent(Vm.Log[] memory logs, uint256 oldId, uint256 newId, uint128 liquidity)
        internal
        view
    {
        (Vm.Log memory entry, bool found) = _findLog(logs, address(managedVault), REBALANCE_EXECUTED_SIG);
        assertTrue(found, "vault RebalanceExecuted");
        assertEq(entry.topics[1], activeMandate, "vault event mandate");
        (uint256 evOld, uint256 evNew, int24 evLower, int24 evUpper, uint128 evLiquidity) =
            abi.decode(entry.data, (uint256, uint256, int24, int24, uint128));
        assertEq(evOld, oldId, "event old id");
        assertEq(evNew, newId, "event new id");
        assertEq(uint256(int256(evLower)), uint256(int256(-600)), "event lower");
        assertEq(uint256(int256(evUpper)), uint256(int256(600)), "event upper");
        assertEq(evLiquidity, liquidity, "event liquidity");
    }

    /// @dev Checks the coordinator-side migration event without inflating the test's stack frame.
    function _assertCoordinatorExecutionEvent(Vm.Log[] memory logs, uint256 roundId, uint256 oldId, uint256 newId)
        internal
        view
    {
        (Vm.Log memory entry, bool found) = _findLog(logs, address(market), COORDINATOR_EXECUTED_SIG);
        assertTrue(found, "coordinator RebalanceExecuted");
        assertEq(entry.topics[1], activeMandate, "coordinator event mandate");
        assertEq(uint256(entry.topics[2]), roundId, "coordinator event round");
        assertEq(address(uint160(uint256(entry.topics[3]))), keeper1, "coordinator event keeper");
        (uint256 mOld, uint256 mNew, int24 mLower, int24 mUpper) =
            abi.decode(entry.data, (uint256, uint256, int24, int24));
        assertEq(mOld, oldId, "coordinator event old id");
        assertEq(mNew, newId, "coordinator event new id");
        assertEq(uint256(int256(mLower)), uint256(int256(-600)), "coordinator event lower");
        assertEq(uint256(int256(mUpper)), uint256(int256(600)), "coordinator event upper");
    }

    /// @notice Full migration sequence, verified through the real PoolManager and PositionManager.
    function test_ExecuteIsAtomicMigrationThroughPositionManager() public {
        (uint256 roundId, uint256 proposalId) = _selectedRound();
        uint256 oldTokenId = managedVault.positionTokenId();
        uint128 liquidity = managedVault.positionLiquidity();
        uint256 vault0Before = token0.balanceOf(address(managedVault));
        uint256 vault1Before = token1.balanceOf(address(managedVault));
        assertEq(posm.ownerOf(oldTokenId), address(managedVault), "vault held the old NFT");

        vm.recordLogs();
        vm.prank(keeper1);
        uint256 newTokenId = market.executeProposal(roundId);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        // 9-13. One batched PositionManager call: remove old range, add new range, both authorized by
        // the hook with a single execution context.
        HookCall[] memory calls = _hookCallsFrom(logs, address(managedVault));
        assertEq(calls.length, 2, "remove + add legs");
        assertEq(calls[0].action, uint8(LiquidityAction.Rebalance), "remove action");
        assertEq(uint256(int256(calls[0].tickLower)), uint256(int256(600)), "old lower");
        assertEq(uint256(int256(calls[0].tickUpper)), uint256(int256(1800)), "old upper");
        assertEq(calls[0].liquidityDelta, -int256(uint256(liquidity)), "old liquidity removed");
        assertEq(calls[1].action, uint8(LiquidityAction.Rebalance), "add action");
        assertEq(uint256(int256(calls[1].tickLower)), uint256(int256(-600)), "new lower");
        assertEq(uint256(int256(calls[1].tickUpper)), uint256(int256(600)), "new upper");
        assertEq(calls[1].liquidityDelta, int256(uint256(liquidity)), "liquidity re-minted");
        assertEq(calls[0].executionId, calls[1].executionId, "one execution id");
        assertEq(calls[0].poolId, bytes32(keccak256(abi.encode(key))), "same pool");

        // 14. Old NFT burned, replacement minted to and recorded by the vault.
        assertTrue(newTokenId != oldTokenId, "new token id");
        vm.expectRevert();
        posm.ownerOf(oldTokenId);
        assertEq(posm.ownerOf(newTokenId), address(managedVault), "vault owns replacement");
        assertEq(managedVault.positionTokenId(), newTokenId, "token id recorded");
        assertEq(uint256(int256(managedVault.currentTickLower())), uint256(int256(-600)), "lower recorded");
        assertEq(uint256(int256(managedVault.currentTickUpper())), uint256(int256(600)), "upper recorded");
        assertEq(managedVault.activeExecutionId(), bytes32(0), "context closed");

        // 15-17. Round executed, keeper credited and paid, cooldown started.
        assertEq(uint256(market.getRound(roundId).status), uint256(RebalanceCoordinator.RoundStatus.Executed));
        assertEq(
            uint256(market.getProposal(roundId, proposalId).status),
            uint256(RebalanceCoordinator.ProposalStatus.Executed)
        );
        IKeeperRegistry.Keeper memory keeper = keeperRegistry.getKeeper(keeper1);
        assertEq(uint256(keeper.successfulExecutions), 1, "reputation counted");
        assertEq(keeper.totalRewardsEarned, 5e17, "reward recorded");
        assertEq(rewardToken.balanceOf(keeper1), 5e17, "keeper paid from escrow");
        assertTrue(mandateRegistry.isCooldownActive(activeMandate), "cooldown started");

        // 18. Both events, with the same ids.
        _assertVaultExecutionEvent(logs, oldTokenId, newTokenId, liquidity);
        _assertCoordinatorExecutionEvent(logs, roundId, oldTokenId, newTokenId);
        (, bool foundPaid) = _findLog(logs, address(escrow), KEEPER_PAID_SIG);
        assertTrue(foundPaid, "KeeperRewardPaid");

        // LP principal stays in vault custody: cash plus the new position is worth what the vault
        // held before the migration (rounding favours the pool by at most a couple of wei).
        (uint256 old0, uint256 old1) = _positionValue(600, 1800, liquidity);
        (uint256 new0, uint256 new1) = _positionValue(-600, 600, liquidity);
        assertApproxEqAbs(token0.balanceOf(address(managedVault)) + new0, vault0Before + old0, 2, "token0 conserved");
        assertApproxEqAbs(token1.balanceOf(address(managedVault)) + new1, vault1Before + old1, 2, "token1 conserved");
        assertEq(token0.balanceOf(keeper1), 0, "keeper never receives tokens");

        vm.prank(lp);
        managedVault.exitPosition(0, 0, _deadline());
        assertEq(uint256(managedVault.status()), uint256(IPositionVault.Status.Closed), "LP exit after migration");
    }

    function test_ExecuteRejectsCooldownRecordedAfterRoundOpened() public {
        (uint256 roundId,) = _selectedRound();

        // Another execution lands while the round is waiting: the cooldown must stop this one.
        vm.prank(address(market));
        mandateRegistry.recordExecution(activeMandate);

        uint256 tokenIdBefore = managedVault.positionTokenId();
        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.CooldownActive.selector, activeMandate));
        market.executeProposal(roundId);

        assertEq(managedVault.positionTokenId(), tokenIdBefore, "position untouched");
        assertEq(rewardToken.balanceOf(keeper1), 0, "no reward");
    }

    function test_ExecuteRejectsTriggerNoLongerMet() public {
        // The round must survive a 600-tick move back to the middle of the range (601 ticks from the
        // reference tick once rounding is accounted for), so the drift budget covers it.
        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxTickDrift = 1200;
        (PositionVault calmVault, bytes32 calmMandate) = _setupManagedVault("calm-exec", params, -600, 600);

        // Open the round while the price sits at the range edge, so the trigger is met.
        mover.move(key, false, -1e20, TickMath.getSqrtPriceAtTick(600));
        (, int24 openTick,,) = StateLibrary.getSlot0(IPoolManager(address(manager)), key.toId());
        vm.prank(keeper1);
        uint256 roundId = market.openRound(calmMandate, openTick);
        int24 lower = (openTick / 60) * 60 - 300;
        _proposeWithDrift(roundId, keeper1, lower, lower + 600, 5e17, 1200);
        _closeProposalWindow(roundId);
        market.finalizeRound(roundId);

        // Price returns to the middle of the range: the trigger is gone at execution time.
        mover.move(key, true, -1e20, TickMath.getSqrtPriceAtTick(0));
        (, int24 executionTick,,) = StateLibrary.getSlot0(IPoolManager(address(manager)), key.toId());

        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.TriggerNotMet.selector, executionTick));
        market.executeProposal(roundId);
        assertEq(uint256(calmVault.status()), uint256(IPositionVault.Status.Active), "position untouched");
    }

    function test_ExecuteOnlyBySelectedKeeper() public {
        (uint256 roundId,) = _selectedRound();

        vm.prank(keeper2);
        vm.expectRevert(RebalanceCoordinator.Unauthorized.selector);
        market.executeProposal(roundId);

        vm.prank(lp);
        vm.expectRevert(RebalanceCoordinator.Unauthorized.selector);
        market.executeProposal(roundId);
    }

    function test_ExecuteRejectsUnselectedRound() public {
        uint256 roundId = _openRound();
        _propose(roundId, keeper1, -600, 600, 0);

        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.RoundNotSelected.selector, roundId));
        market.executeProposal(roundId);
    }

    function test_ExecuteRejectsAfterProposalDeadline() public {
        (uint256 roundId, uint256 proposalId) = _selectedRound();
        RebalanceCoordinator.Proposal memory proposal = market.getProposal(roundId, proposalId);

        vm.warp(proposal.deadline + 1);
        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.ProposalPastDeadline.selector, proposalId));
        market.executeProposal(roundId);
    }

    function test_ExecuteRejectsStaleMandateVersion() public {
        (uint256 roundId,) = _selectedRound();

        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.cooldownSeconds = 301;
        vm.prank(lp);
        mandateRegistry.updateMandate(activeMandate, params);

        vm.prank(keeper1);
        vm.expectRevert(
            abi.encodeWithSelector(RebalanceCoordinator.MandateVersionMismatch.selector, activeMandate, uint32(1))
        );
        market.executeProposal(roundId);
    }

    function test_ExecuteRejectsTickDrift() public {
        (uint256 roundId,) = _selectedRound();

        // Move the pool to tick 100, beyond the proposal's zero drift budget.
        mover.move(key, false, -1e18, TickMath.getSqrtPriceAtTick(100));

        vm.prank(keeper1);
        vm.expectRevert();
        market.executeProposal(roundId);
    }

    function test_ExecuteRecordsFailureWithoutMovingFunds() public {
        market.setSelectionBond(1e18);

        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxAmount0 = 1; // mint of the new range will exceed this cap
        (PositionVault tightVault, bytes32 tightMandate) = _setupManagedVault("tight", params, 600, 1800);

        vm.prank(keeper1);
        uint256 roundId = market.openRound(tightMandate, 0);
        (uint256 proposalId,) = _propose(roundId, keeper1, -600, 600, 5e17);
        _closeProposalWindow(roundId);
        market.finalizeRound(roundId);

        uint256 tokenIdBefore = tightVault.positionTokenId();
        uint256 balance0Before = token0.balanceOf(address(tightVault));
        uint256 balance1Before = token1.balanceOf(address(tightVault));
        vm.prank(keeper1);
        uint256 returned = market.executeProposal(roundId);

        assertEq(returned, 0, "no token id on failure");
        assertEq(uint256(market.getRound(roundId).status), uint256(RebalanceCoordinator.RoundStatus.Failed));
        assertEq(
            uint256(market.getProposal(roundId, proposalId).status), uint256(RebalanceCoordinator.ProposalStatus.Failed)
        );
        // The batched PositionManager call reverted as a whole: old position and balances intact.
        assertEq(tightVault.positionTokenId(), tokenIdBefore, "position unchanged");
        assertEq(posm.ownerOf(tokenIdBefore), address(tightVault), "old NFT still held");
        assertEq(posm.getPositionLiquidity(tokenIdBefore), LIQUIDITY, "old liquidity intact");
        assertEq(uint256(int256(tightVault.currentTickLower())), uint256(int256(600)), "old lower intact");
        assertEq(token0.balanceOf(address(tightVault)), balance0Before, "token0 unchanged");
        assertEq(token1.balanceOf(address(tightVault)), balance1Before, "token1 unchanged");
        assertEq(uint256(keeperRegistry.getKeeper(keeper1).successfulExecutions), 0, "no credit");

        // Requirement: a reverted execution pays nothing and is not slashed.
        assertEq(rewardToken.balanceOf(keeper1), 0, "no reward on failure");
        assertEq(escrow.escrowOf(tightMandate), 1e18, "escrow untouched");
        assertEq(market.totalRewardsPaid(), 0, "nothing paid");
        assertEq(keeperRegistry.getKeeper(keeper1).lockedStake, 0, "bond released");
        assertEq(keeperRegistry.getKeeper(keeper1).availableStake, MIN_STAKE, "no penalty for a revert");
    }

    function test_ExpireSelectedProposalPenalisesKeeper() public {
        market.setSelectionBond(1e18);

        (uint256 roundId, uint256 proposalId) = _selectedRound();
        assertEq(market.getRound(roundId).bondLocked, 1e18, "bond locked");
        assertEq(keeperRegistry.getKeeper(keeper1).lockedStake, 1e18, "locked in registry");

        RebalanceCoordinator.Proposal memory proposal = market.getProposal(roundId, proposalId);
        vm.warp(proposal.deadline + 1);
        market.expireSelectedProposal(roundId);

        RebalanceCoordinator.Round memory round = market.getRound(roundId);
        assertEq(uint256(round.status), uint256(RebalanceCoordinator.RoundStatus.Expired), "expired");
        assertEq(round.bondLocked, 0, "bond cleared");
        assertEq(uint256(keeperRegistry.getKeeper(keeper1).expiredCommitments), 1, "expiry counted");

        // 10% penalty on the locked bond, the remainder returned to available stake.
        IKeeperRegistry.Keeper memory keeper = keeperRegistry.getKeeper(keeper1);
        assertEq(keeper.lockedStake, 0, "nothing left locked");
        assertEq(keeper.availableStake, MIN_STAKE - 0.1e18, "penalty applied");
        assertEq(stakeToken.balanceOf(address(this)), 0.1e18, "penalty recipient");

        // Expiry is a missed-commitment penalty only: no reward leaves the escrow.
        assertEq(escrow.escrowOf(activeMandate), 1e18, "escrow intact");
        assertEq(rewardToken.balanceOf(keeper1), 0, "expired keeper earns nothing");
    }

    function test_ExpireBeforeDeadlineReverts() public {
        (uint256 roundId, uint256 proposalId) = _selectedRound();
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.ExecutionWindowOpen.selector, proposalId));
        market.expireSelectedProposal(roundId);
    }

    function test_ExecuteReleasesSelectionBond() public {
        market.setSelectionBond(1e18);
        (uint256 roundId,) = _selectedRound();
        assertEq(keeperRegistry.getKeeper(keeper1).lockedStake, 1e18);

        vm.prank(keeper1);
        market.executeProposal(roundId);

        IKeeperRegistry.Keeper memory keeper = keeperRegistry.getKeeper(keeper1);
        assertEq(keeper.lockedStake, 0, "bond released");
        assertEq(keeper.availableStake, MIN_STAKE, "stake restored");
        assertEq(market.getRound(roundId).bondLocked, 0, "round cleared");
    }

    function test_CancelRoundFreesBondForOwner() public {
        market.setSelectionBond(1e18);
        (uint256 roundId,) = _selectedRound();

        vm.prank(keeper2);
        vm.expectRevert(RebalanceCoordinator.Unauthorized.selector);
        market.cancelRound(roundId);

        vm.prank(lp);
        market.cancelRound(roundId);
        assertEq(uint256(market.getRound(roundId).status), uint256(RebalanceCoordinator.RoundStatus.Cancelled));
        assertEq(keeperRegistry.getKeeper(keeper1).lockedStake, 0, "bond released");
        assertEq(market.activeRoundOf(activeMandate), 0, "round cleared");
    }

    function test_CancelOpenRound() public {
        uint256 roundId = _openRound();
        market.cancelRound(roundId); // admin
        assertEq(uint256(market.getRound(roundId).status), uint256(RebalanceCoordinator.RoundStatus.Cancelled));

        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.InvalidRoundState.selector, roundId));
        market.submitProposal(roundId, _proposalData(-600, 600, 0));
    }

    function test_DuplicateProposalCannotExecuteTwice() public {
        uint256 roundId = _openRound();
        RebalanceCoordinator.ProposalData memory data = RebalanceCoordinator.ProposalData({
            tickLower: -600,
            tickUpper: 600,
            maxTickDrift: 0,
            requestedReward: 5e17,
            deadline: uint64(block.timestamp + 900)
        });

        vm.prank(keeper1);
        (uint256 first,) = market.submitProposal(roundId, data);
        vm.prank(keeper1);
        (uint256 second,) = market.submitProposal(roundId, data);
        assertTrue(second > first, "duplicate stored separately");

        _closeProposalWindow(roundId);
        assertEq(market.finalizeRound(roundId), first, "earlier duplicate wins the tie");

        vm.prank(keeper1);
        market.executeProposal(roundId);
        assertEq(rewardToken.balanceOf(keeper1), 5e17, "paid once");
        assertEq(escrow.escrowOf(activeMandate), 5e17, "escrow debited once");

        // The executed round cannot be executed again, and the duplicate is never selected.
        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.RoundNotSelected.selector, roundId));
        market.executeProposal(roundId);
        assertEq(
            uint256(market.getProposal(roundId, second).status),
            uint256(RebalanceCoordinator.ProposalStatus.Submitted),
            "duplicate left unselected"
        );
        assertEq(uint256(keeperRegistry.getKeeper(keeper1).successfulExecutions), 1, "one credit");
    }

    function test_PausedVaultFailsExecutionWithoutPayingKeeper() public {
        (uint256 roundId,) = _selectedRound();
        uint256 tokenIdBefore = managedVault.positionTokenId();

        vm.prank(lp);
        managedVault.pauseManagement();

        vm.prank(keeper1);
        uint256 returned = market.executeProposal(roundId);

        assertEq(returned, 0, "no token id on failure");
        assertEq(uint256(market.getRound(roundId).status), uint256(RebalanceCoordinator.RoundStatus.Failed));
        assertEq(managedVault.positionTokenId(), tokenIdBefore, "position unchanged");
        assertEq(rewardToken.balanceOf(keeper1), 0, "no reward");
        assertEq(escrow.escrowOf(activeMandate), 1e18, "escrow intact");
        assertEq(uint256(keeperRegistry.getKeeper(keeper1).successfulExecutions), 0, "no credit");
        assertEq(keeperRegistry.getKeeper(keeper1).lockedStake, 0, "bond released");

        // The LP's independent exit still works while management is paused.
        vm.prank(lp);
        managedVault.exitPosition(0, 0, _deadline());
        assertEq(uint256(managedVault.status()), uint256(IPositionVault.Status.Closed), "LP exit");
    }

    function test_ExpiredSelectionCannotExecuteOrPay() public {
        (uint256 roundId, uint256 proposalId) = _selectedRound();
        RebalanceCoordinator.Proposal memory proposal = market.getProposal(roundId, proposalId);

        vm.warp(proposal.deadline + 1);
        market.expireSelectedProposal(roundId);

        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.RoundNotSelected.selector, roundId));
        market.executeProposal(roundId);

        assertEq(rewardToken.balanceOf(keeper1), 0, "expired keeper earns nothing");
        assertEq(escrow.escrowOf(activeMandate), 1e18, "escrow intact");
        assertEq(uint256(market.getRound(roundId).status), uint256(RebalanceCoordinator.RoundStatus.Expired));
    }

    // ------------------------------------------------------------------ reward escrow

    function test_ExecutePaysKeeperFromEscrow() public {
        (uint256 roundId,) = _selectedRound();

        vm.expectEmit(true, true, false, true);
        emit KeeperRewardPaid(keeper1, activeMandate, 5e17);

        vm.prank(keeper1);
        market.executeProposal(roundId);

        assertEq(rewardToken.balanceOf(keeper1), 5e17, "keeper paid");
        assertEq(rewardToken.balanceOf(address(escrow)), 5e17, "escrow debited");
        assertEq(escrow.escrowOf(activeMandate), 5e17, "mandate escrow balance");
        assertEq(escrow.totalRewardsPaid(), 5e17, "escrow total rewards");
        assertEq(market.totalRewardsPaid(), 5e17, "coordinator total rewards");
        assertEq(keeperRegistry.getKeeper(keeper1).totalRewardsEarned, 5e17, "keeper total rewards");

        RewardEscrow.Account memory account = escrow.accountOf(activeMandate);
        assertEq(account.totalDeposited, 1e18, "LP funded the cap");
        assertEq(account.totalPaid, 5e17, "paid once");
        assertEq(account.totalRefunded, 0, "nothing refunded yet");
    }

    function test_OpenRoundRequiresFundedEscrow() public {
        (, bytes32 unfunded) = _createManagedVault("unfunded", _defaultParams(), 600, 1800);
        assertEq(escrow.escrowOf(unfunded), 0, "no funding");

        vm.prank(keeper1);
        vm.expectRevert(RebalanceCoordinator.RewardEscrowUnderfunded.selector);
        market.openRound(unfunded, 0);

        // Funding less than the mandate cap is still not enough.
        vm.startPrank(lp);
        rewardToken.approve(address(escrow), type(uint256).max);
        escrow.deposit(unfunded, 5e17);
        vm.stopPrank();

        vm.prank(keeper1);
        vm.expectRevert(RebalanceCoordinator.RewardEscrowUnderfunded.selector);
        market.openRound(unfunded, 0);

        // Topping up to the cap unblocks the round.
        vm.prank(lp);
        escrow.deposit(unfunded, 5e17);
        vm.prank(keeper1);
        market.openRound(unfunded, 0);
        assertEq(market.activeRoundOf(unfunded) != 0, true, "round opened once funded");
    }

    function test_EscrowRejectsPayoutAboveBalance() public {
        (, bytes32 unfunded) = _createManagedVault("unfunded-payout", _defaultParams(), 600, 1800);

        vm.prank(address(market));
        vm.expectRevert(abi.encodeWithSelector(RewardEscrow.InsufficientEscrow.selector, 0, 1e18));
        escrow.payKeeper(unfunded, 1, keeper1, 1e18);

        // Only the mandate's coordinator may pay at all.
        vm.prank(keeper1);
        vm.expectRevert(RewardEscrow.Unauthorized.selector);
        escrow.payKeeper(activeMandate, 1, keeper1, 1);
    }

    function test_RewardCannotBePaidTwice() public {
        (uint256 roundId,) = _selectedRound();

        vm.prank(keeper1);
        market.executeProposal(roundId);
        assertEq(rewardToken.balanceOf(keeper1), 5e17, "paid");

        // The escrow refuses a second claim for the same round even from the coordinator.
        vm.prank(address(market));
        vm.expectRevert(abi.encodeWithSelector(RewardEscrow.RewardAlreadyPaid.selector, roundId));
        escrow.payKeeper(activeMandate, roundId, keeper1, 5e17);

        // And the coordinator refuses to execute the round again.
        vm.prank(keeper1);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.RoundNotSelected.selector, roundId));
        market.executeProposal(roundId);

        assertEq(rewardToken.balanceOf(keeper1), 5e17, "still paid once");
        assertTrue(escrow.rewardPaid(roundId), "round marked paid");
    }

    function test_CloseMandateRefundsEscrowToLp() public {
        (uint256 roundId,) = _selectedRound();
        vm.prank(keeper1);
        market.executeProposal(roundId);

        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(RewardEscrow.MandateNotClosed.selector, activeMandate));
        escrow.refund(activeMandate);

        vm.prank(lp);
        mandateRegistry.closeMandate(activeMandate);

        vm.prank(keeper2);
        vm.expectRevert(RewardEscrow.Unauthorized.selector);
        escrow.refund(activeMandate);

        uint256 lpBefore = rewardToken.balanceOf(lp);
        vm.expectEmit(true, true, false, true);
        emit RewardEscrowRefunded(activeMandate, lp, 5e17);

        vm.prank(lp);
        uint256 refunded = escrow.refund(activeMandate);

        assertEq(refunded, 5e17, "unused escrow refunded");
        assertEq(rewardToken.balanceOf(lp), lpBefore + 5e17, "LP receives the remainder");
        assertEq(escrow.escrowOf(activeMandate), 0, "escrow drained");
        assertEq(escrow.totalRewardsPaid(), 5e17, "paid rewards unaffected");
        assertEq(escrow.accountOf(activeMandate).totalRefunded, 5e17, "refund accounted");

        vm.prank(lp);
        vm.expectRevert(RewardEscrow.ZeroAmount.selector);
        escrow.refund(activeMandate);
    }

    // ------------------------------------------------------------------ views and admin

    function test_GetRejectsUnknownIds() public {
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.InvalidRoundState.selector, 99));
        market.getRound(99);

        uint256 roundId = _openRound();
        _propose(roundId, keeper1, -600, 600, 0);
        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.ProposalNotFound.selector, 99));
        market.getProposal(roundId, 99);

        vm.expectRevert(abi.encodeWithSelector(RebalanceCoordinator.ProposalNotFound.selector, 1));
        market.getScoreBreakdown(roundId + 1, 1);
    }

    function test_AdminConfigurationIsGuarded() public {
        vm.startPrank(keeper1);
        vm.expectRevert(RebalanceCoordinator.Unauthorized.selector);
        market.setExecutionWindow(60);
        vm.expectRevert(RebalanceCoordinator.Unauthorized.selector);
        market.setSelectionBond(1);
        vm.expectRevert(RebalanceCoordinator.Unauthorized.selector);
        market.setAdmin(address(0xBEEF));
        vm.stopPrank();

        vm.expectRevert(RebalanceCoordinator.InvalidConfiguration.selector);
        market.setExecutionWindow(0);
        vm.expectRevert(RebalanceCoordinator.InvalidConfiguration.selector);
        market.setExecutionWindow(3_601);

        market.setExecutionWindow(600);
        assertEq(market.executionWindow(), 600);
    }
}
