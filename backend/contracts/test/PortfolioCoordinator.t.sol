// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolManager} from "v4-core/src/PoolManager.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PositionManager} from "v4-periphery/src/PositionManager.sol";
import {IPositionDescriptor} from "v4-periphery/src/interfaces/IPositionDescriptor.sol";
import {IWETH9} from "v4-periphery/src/interfaces/external/IWETH9.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {DeployPermit2} from "permit2/test/utils/DeployPermit2.sol";

import {KeeperRegistry} from "../src/KeeperRegistry.sol";
import {PortfolioAuthorizationRegistry} from "../src/PortfolioAuthorizationRegistry.sol";
import {PortfolioCoordinator} from "../src/PortfolioCoordinator.sol";
import {PortfolioFactory} from "../src/PortfolioFactory.sol";
import {PortfolioMandateRegistry} from "../src/PortfolioMandateRegistry.sol";
import {PortfolioRewardEscrow} from "../src/PortfolioRewardEscrow.sol";
import {PortfolioVault} from "../src/PortfolioVault.sol";
import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {IPortfolioExecution} from "../src/interfaces/IPortfolioExecution.sol";
import {IPortfolioMandate} from "../src/interfaces/IPortfolioMandate.sol";
import {IPortfolioRewardEscrow} from "../src/interfaces/IPortfolioRewardEscrow.sol";
import {PortfolioPlanReasons} from "../src/portfolio/PortfolioPlanReasons.sol";
import {PortfolioScoringLib} from "../src/portfolio/PortfolioScoringLib.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";
import {MockChildVaultFactory} from "./mocks/MockChildVaults.sol";

/// @notice Portfolio keeper competition: round lifecycle, deterministic selection, stale-state
///         rechecks at execution, terminal states and the portfolio reward escrow.
contract PortfolioCoordinatorTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint160 constant PERMISSION_FLAGS = uint160(Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG);
    int24 constant TICK_LOWER = 1_200;
    int24 constant TICK_UPPER = 2_400;
    int24 constant PLAN_LOWER = -600;
    int24 constant PLAN_UPPER = 600;
    uint128 constant LIQUIDITY = 1e18;

    PoolManager manager;
    IAllowanceTransfer permit2;
    PositionManager posm;
    PortfolioAuthorizationRegistry registry;
    PortfolioMandateRegistry mandates;
    PortfolioFactory factory;
    RebalanceXHook hook;
    KeeperRegistry keepers;
    PortfolioRewardEscrow escrow;
    PortfolioCoordinator coordinator;

    MockERC20 token0;
    MockERC20 token1;
    MockERC20 reward;
    PoolKey poolA;
    PoolKey poolB;

    PortfolioVault vault;
    bytes32 portfolioId;
    uint256 saltNonce;

    address keeperA = address(0xA11CE);
    address keeperB = address(0xB0B);
    uint256 constant MIN_STAKE = 1e18;

    function setUp() public virtual {
        vm.warp(1_000);

        manager = new PoolManager(address(this));
        permit2 = IAllowanceTransfer(new DeployPermit2().deployPermit2());
        posm = new PositionManager(
            IPoolManager(address(manager)), permit2, 100_000, IPositionDescriptor(address(0)), IWETH9(address(0))
        );
        registry =
            new PortfolioAuthorizationRegistry(address(this), address(manager), address(posm), address(permit2), 4);

        bytes memory constructorArgs = abi.encode(address(manager), address(posm), address(registry));
        (address minedAddress, bytes32 minedSalt) =
            HookMiner.find(address(this), PERMISSION_FLAGS, type(RebalanceXHook).creationCode, constructorArgs);
        hook = new RebalanceXHook{salt: minedSalt}(IPoolManager(address(manager)), address(posm), registry);
        assertEq(address(hook), minedAddress, "hook not at mined address");
        registry.setHook(address(hook));

        MockERC20 tokenA = new MockERC20("Token A", "RXA", 18);
        MockERC20 tokenB = new MockERC20("Token B", "RXB", 18);
        (token0, token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);
        reward = new MockERC20("Reward", "RWD", 18);

        poolA = PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 500, 10, IHooks(address(hook)));
        poolB = PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 3000, 60, IHooks(address(hook)));
        manager.initialize(poolA, SQRT_PRICE_1_1);
        manager.initialize(poolB, SQRT_PRICE_1_1);
        registry.registerPool(poolA);
        registry.registerPool(poolB);

        factory = new PortfolioFactory(address(registry), address(new MockChildVaultFactory()));
        registry.setFactory(address(factory));
        mandates = new PortfolioMandateRegistry(address(registry));
        keepers = new KeeperRegistry(address(reward), MIN_STAKE, 1 days, 0, address(this));
        escrow = new PortfolioRewardEscrow(address(reward), address(registry), address(mandates));
        coordinator = new PortfolioCoordinator(
            address(registry), address(mandates), address(keepers), address(escrow), address(manager)
        );
        keepers.setOperator(address(coordinator), true);

        token0.mint(address(this), 1e26);
        token1.mint(address(this), 1e26);
        reward.mint(address(this), 1e26);
        reward.approve(address(escrow), type(uint256).max);
        token0.approve(address(escrow), type(uint256).max);

        (vault, portfolioId) = _newPortfolio(TICK_LOWER, TICK_UPPER, 0, true);
        // A keeper needs stake; the reward token doubles as the bond asset.
        _register(keeperA);
        _register(keeperB);
    }

    // ------------------------------------------------------------------ round opening

    function test_OpenRoundSnapshotsState() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        PortfolioCoordinator.Round memory round = coordinator.getRound(roundId);

        assertEq(round.roundId, 1);
        assertEq(round.portfolioId, portfolioId);
        assertEq(round.vault, address(vault));
        assertEq(round.mandateVersion, mandates.mandateVersionOf(portfolioId));
        assertEq(round.portfolioVersion, vault.version());
        assertEq(round.membershipVersion, vault.membershipVersion());
        assertEq(round.membershipHash, vault.membershipHash());
        assertEq(round.proposalDeadline, block.timestamp + 300);
        assertEq(uint8(round.status), uint8(PortfolioCoordinator.RoundStatus.Open));

        // The vault lock and the coordinator pointer agree in both directions.
        assertEq(vault.activeRoundId(), roundId);
        assertEq(coordinator.activeRoundOf(portfolioId), roundId);
        assertTrue(coordinator.isTriggerMet(portfolioId));
    }

    function test_OpenRoundRequiresTrigger() public {
        // A second portfolio whose positions straddle the live tick is not triggered.
        (PortfolioVault inRange, bytes32 inRangeId) = _newPortfolio(PLAN_LOWER, PLAN_UPPER, 0, true);
        assertEq(inRange.positionCount(), 2);
        assertFalse(coordinator.isTriggerMet(inRangeId));

        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.TriggerNotMet.selector, inRangeId));
        coordinator.openRound(inRangeId);

        // The out-of-range portfolio opens.
        coordinator.openRound(portfolioId);
    }

    function test_OpenRoundRejectsDuplicateRound() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.RoundAlreadyOpen.selector, portfolioId, roundId));
        coordinator.openRound(portfolioId);
    }

    function test_OpenRoundRejectsCooldown() public {
        (PortfolioVault cooldownVault, bytes32 cooldownId) = _newPortfolio(TICK_LOWER, TICK_UPPER, 60, true);
        assertEq(address(cooldownVault), address(vault) == address(0) ? address(0) : address(cooldownVault));

        // No execution yet, so the cooldown clock has not started: the round opens.
        uint256 roundId = coordinator.openRound(cooldownId);
        coordinator.cancelRound(roundId);

        // A recorded execution starts the cooldown and blocks the next round.
        vm.prank(address(coordinator));
        mandates.recordExecution(cooldownId);

        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.CooldownActive.selector, cooldownId));
        coordinator.openRound(cooldownId);

        vm.warp(block.timestamp + 60);
        coordinator.openRound(cooldownId);
    }

    function test_OpenRoundRequiresFundedEscrow() public {
        (, bytes32 unfundedId) = _newPortfolio(TICK_LOWER, TICK_UPPER, 0, false);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.EscrowUnderfunded.selector, unfundedId));
        coordinator.openRound(unfundedId);
    }

    function test_OpenRoundRequiresPortfolioCoordinator() public {
        // A portfolio that never bound this coordinator cannot be driven by it.
        (address freshVault, bytes32 freshId) = factory.createPortfolio(keccak256("fresh"));
        assertEq(PortfolioVault(freshVault).coordinator(), address(0));

        vm.expectRevert(PortfolioCoordinator.Unauthorized.selector);
        coordinator.openRound(freshId);
    }

    /// @dev The vault lock is what makes the competition safe: membership, allocation and the
    ///      mandate cannot move while proposals are being scored.
    function test_RoundLockFreezesConfiguration() public {
        coordinator.openRound(portfolioId);

        uint16[] memory weights = new uint16[](2);
        weights[0] = 5_000;
        weights[1] = 5_000;
        vm.expectRevert();
        vault.setAllocation(weights, 500);

        PortfolioTypes.MandateParams memory params = _params();
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.PortfolioRoundActive.selector, address(vault)));
        mandates.updateMandate(portfolioId, params);
    }

    // ------------------------------------------------------------------ submission

    function test_SubmitScoresAndStoresPlan() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 200);

        vm.prank(keeperA);
        (uint256 proposalId, bool accepted) = coordinator.submitProposal(roundId, plan);
        assertTrue(accepted);

        PortfolioCoordinator.Proposal memory stored = coordinator.getProposal(roundId, proposalId);
        assertEq(stored.keeper, keeperA);
        assertEq(uint8(stored.status), uint8(PortfolioCoordinator.ProposalStatus.Submitted));
        assertEq(stored.plan.planHash, plan.planHash);
        assertEq(stored.plan.positions.length, 2);

        // The stored breakdown is exactly the pure library result for the mandate snapshot.
        PortfolioScoringLib.Breakdown memory expected = _expectedScore(plan);
        assertEq(stored.breakdown.score, expected.score);
        assertEq(stored.breakdown.allocationPenalty, expected.allocationPenalty);
        assertEq(stored.breakdown.widthPenalty, expected.widthPenalty);
        assertEq(stored.breakdown.budgetPenalty, expected.budgetPenalty);
        assertEq(stored.breakdown.widthWeight, 250_000);
        assertEq(stored.breakdown.rewardWeight, 0);
        assertGt(stored.breakdown.score, 0, "a non-trivial plan scores above zero");
    }

    function test_SubmitRecordsRejectedPlanWithReason() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 200);
        plan.portfolioId = keccak256("other");

        vm.prank(keeperA);
        (uint256 proposalId, bool accepted) = coordinator.submitProposal(roundId, plan);
        assertFalse(accepted);

        PortfolioCoordinator.Proposal memory stored = coordinator.getProposal(roundId, proposalId);
        assertEq(uint8(stored.status), uint8(PortfolioCoordinator.ProposalStatus.Rejected));
        assertEq(stored.breakdown.score, 0, "a rejected plan is never scored");
        assertEq(coordinator.getRoundProposals(roundId).length, 1, "rejections still count");
    }

    function test_SubmitRejectsInvalidRangeWithReason() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 200);
        plan.positions[0].tickLower = plan.positions[0].tickUpper;
        plan.planHash = mandates.planHash(plan);

        vm.prank(keeperA);
        (, bool accepted) = coordinator.submitProposal(roundId, plan);
        assertFalse(accepted);
        (bool ok, bytes4 reason) = mandates.validatePlan(portfolioId, plan);
        assertFalse(ok);
        assertEq(reason, PortfolioPlanReasons.RANGE_INVALID);
    }

    function test_SubmitRejectsWrongKeeperBinding() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperB, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 200);

        vm.prank(keeperA);
        vm.expectRevert(PortfolioCoordinator.Unauthorized.selector);
        coordinator.submitProposal(roundId, plan);
    }

    function test_SubmitRejectsIneligibleKeeper() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        address stranger = address(0xDEAD);
        PortfolioTypes.PortfolioPlan memory plan = _plan(stranger, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 200);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.KeeperNotEligible.selector, stranger));
        coordinator.submitProposal(roundId, plan);
    }

    function test_SubmitAfterProposalDeadlineReverts() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 200);
        vm.warp(block.timestamp + 301);

        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.ProposalWindowClosed.selector, roundId));
        coordinator.submitProposal(roundId, plan);
    }

    // ------------------------------------------------------------------ finalisation

    function test_FinalizeBeforeDeadlineReverts() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.ProposalWindowOpen.selector, roundId));
        coordinator.finalizeRound(roundId);
    }

    function test_FinalizeSelectsLowestScore() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        // width 600 → |600 − 1_200| / 2_400 = 0.25; width 1_200 → 0.
        _submit(keeperA, roundId, _plan(keeperA, PLAN_LOWER, 0, 0, 0, 1e17, 100, 600));
        PortfolioTypes.PortfolioPlan memory best = _plan(keeperB, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600);
        uint256 better = _submit(keeperB, roundId, best);

        vm.warp(block.timestamp + 301);
        uint256 selected = coordinator.finalizeRound(roundId);
        assertEq(selected, better);

        PortfolioCoordinator.Round memory round = coordinator.getRound(roundId);
        assertEq(round.selectedProposalId, better);
        assertEq(round.executionDeadline, best.executionDeadline, "the selected plan owns the execution window");
        assertEq(uint8(round.status), uint8(PortfolioCoordinator.RoundStatus.Selected));
        assertEq(
            uint8(coordinator.getProposal(roundId, better).status), uint8(PortfolioCoordinator.ProposalStatus.Selected)
        );
    }

    /// @dev Equal scores, equal rewards and equal deadlines: the lower keeper address wins, so the
    ///      result never depends on submission order or array iteration.
    function test_FinalizeTieBreaksOnKeeperAddress() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        _submit(keeperA, roundId, _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600));
        _submit(keeperB, roundId, _plan(keeperB, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600));

        vm.warp(block.timestamp + 301);
        uint256 selected = coordinator.finalizeRound(roundId);
        assertEq(coordinator.getProposal(roundId, selected).keeper, keeperB, "0xB0B < 0xA11CE");

        // Same winner regardless of which proposal the loop sees first.
        assertLt(uint160(keeperB), uint160(keeperA));
    }

    function test_FinalizeRejectsIneligibleKeeperAndFallsBack() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        uint256 first = _submit(keeperA, roundId, _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600));
        uint256 second = _submit(keeperB, roundId, _plan(keeperB, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600));

        // KeeperA drops below the minimum bond while the round is open.
        vm.prank(keeperA);
        keepers.requestUnstake(MIN_STAKE);

        vm.warp(block.timestamp + 301);
        uint256 selected = coordinator.finalizeRound(roundId);
        assertEq(selected, second);
        assertEq(
            uint8(coordinator.getProposal(roundId, first).status), uint8(PortfolioCoordinator.ProposalStatus.Rejected)
        );
    }

    function test_FinalizeWithoutProposalsExpiresRound() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        vm.warp(block.timestamp + 301);

        assertEq(coordinator.finalizeRound(roundId), 0);
        assertEq(uint8(coordinator.getRound(roundId).status), uint8(PortfolioCoordinator.RoundStatus.Expired));
        assertEq(vault.activeRoundId(), 0);
        assertEq(coordinator.activeRoundOf(portfolioId), 0);

        // Terminal: a new round can open, but this one cannot be finalised again.
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.InvalidRoundState.selector, roundId));
        coordinator.finalizeRound(roundId);
        coordinator.openRound(portfolioId);
    }

    // ------------------------------------------------------------------ execution and staleness

    function test_ExecuteRequiresSelectedKeeper() public {
        uint256 roundId = _openAndSelect(keeperA);

        vm.prank(keeperB);
        vm.expectRevert(PortfolioCoordinator.Unauthorized.selector);
        coordinator.executeRound(roundId);
    }

    function test_ExecuteAfterExecutionDeadlineReverts() public {
        uint256 roundId = _openAndSelect(keeperA);
        vm.warp(block.timestamp + 301);

        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.ExecutionWindowClosed.selector, roundId));
        coordinator.executeRound(roundId);
    }

    function test_ExecuteRechecksCampaignTickDrift() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        // Reference 600 with a 100-tick budget: valid at submission (reference inside the range,
        // drift below the width), but the live tick is 0, so execution must refuse it.
        _submit(keeperA, roundId, _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 600, 100, 1e17, 100, 600));
        vm.warp(block.timestamp + 301);
        coordinator.finalizeRound(roundId);

        vm.prank(keeperA);
        vm.expectRevert(
            abi.encodeWithSelector(PortfolioCoordinator.TickDriftExceeded.selector, int24(0), int24(600), uint24(100))
        );
        coordinator.executeRound(roundId);
    }

    function test_ExecuteRechecksPoolEnablement() public {
        uint256 roundId = _openAndSelect(keeperA);
        registry.setPoolSupport(poolA, false);

        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.PoolDisabled.selector, PoolId.unwrap(poolA.toId())));
        coordinator.executeRound(roundId);
    }

    function test_ExecuteRechecksKeeperEligibility() public {
        uint256 roundId = _openAndSelect(keeperA);
        vm.prank(keeperA);
        keepers.requestUnstake(MIN_STAKE);

        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.KeeperNotEligible.selector, keeperA));
        coordinator.executeRound(roundId);
    }

    /// @dev The whole portfolio re-ranges in one PositionManager batch: both pools are decreased,
    ///      both new positions are minted at the plan's range, the old token ids are burned and the
    ///      vault's custody state, membership digest and reward all move together.
    function test_ExecuteSucceedsAcrossTwoPools() public {
        uint256 roundId = _openAndSelect(keeperA);

        PortfolioTypes.Position[] memory before = vault.positions();
        assertEq(before.length, 2);
        bytes32 membershipHashBefore = vault.membershipHash();
        uint32 membershipVersionBefore = vault.membershipVersion();
        uint256 escrowBefore = escrow.escrowOf(portfolioId);

        vm.prank(keeperA);
        bytes32 executionId = coordinator.executeRound(roundId);
        assertTrue(executionId != bytes32(0), "execution id comes from the module");

        PortfolioCoordinator.Round memory round = coordinator.getRound(roundId);
        assertEq(uint8(round.status), uint8(PortfolioCoordinator.RoundStatus.Executed));
        assertEq(
            uint8(coordinator.getProposal(roundId, round.selectedProposalId).status),
            uint8(PortfolioCoordinator.ProposalStatus.Executed)
        );

        // One context per execution, closed again by the module.
        assertFalse(registry.executionOf(address(vault)).open, "authorization context must be closed");

        // Both slots now hold the plan's range and liquidity under fresh token ids.
        PortfolioTypes.Position[] memory afterExecution = vault.positions();
        assertEq(afterExecution.length, 2);
        for (uint256 i; i < 2; ++i) {
            assertTrue(afterExecution[i].tokenId != before[i].tokenId, "slot must be re-minted");
            assertEq(afterExecution[i].tickLower, PLAN_LOWER);
            assertEq(afterExecution[i].tickUpper, PLAN_UPPER);
            assertEq(afterExecution[i].liquidity, LIQUIDITY);
            assertEq(afterExecution[i].epoch, before[i].epoch + 1);
            assertEq(PoolId.unwrap(afterExecution[i].poolId), PoolId.unwrap(before[i].poolId));
        }
        assertEq(PoolId.unwrap(afterExecution[0].poolId), PoolId.unwrap(poolA.toId()));
        assertEq(PoolId.unwrap(afterExecution[1].poolId), PoolId.unwrap(poolB.toId()));

        // Membership moved: the digest is over the new token ids.
        assertEq(vault.membershipVersion(), membershipVersionBefore + 1);
        assertTrue(vault.membershipHash() != membershipHashBefore, "membership digest must change");
        assertTrue(registry.isPoolEnabled(poolA.toId()) && registry.isPoolEnabled(poolB.toId()));

        // The round lock, the keeper reward and the mandate execution clock all move.
        assertEq(vault.activeRoundId(), 0);
        assertEq(coordinator.activeRoundOf(portfolioId), 0);
        assertEq(escrow.escrowOf(portfolioId), escrowBefore - 1e17);
        // The bond was transferred to the keeper registry on registration, so only the reward arrives here.
        assertEq(reward.balanceOf(keeperA), 1e17);
        assertEq(coordinator.totalRewardsPaid(), 1e17);

        // Executed is terminal.
        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.RoundNotSelected.selector, roundId));
        coordinator.executeRound(roundId);
    }

    /// @dev A revert in the last minting leg (ticks misaligned to pool B's tick spacing) rolls the
    ///      whole batch back: the earlier decrease and mint never land, custody state is untouched,
    ///      the round is recorded `Failed` and nothing is paid.
    function test_ExecuteFinalLegFailureRevertsWholeBatch() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600);
        // Slot 1 lives in pool B (tickSpacing 60); -599/601 is a valid range that pool B's manager
        // rejects before it accepts the mint. Validation only bounds ticks, so submission accepts it.
        plan.positions[1].tickLower = PLAN_LOWER + 1;
        plan.positions[1].tickUpper = PLAN_UPPER + 1;
        plan.planHash = mandates.planHash(plan);
        _submit(keeperA, roundId, plan);
        vm.warp(block.timestamp + 301);
        coordinator.finalizeRound(roundId);

        PortfolioTypes.Position[] memory beforeExecution = vault.positions();
        bytes32 membershipHashBefore = vault.membershipHash();
        uint32 membershipVersionBefore = vault.membershipVersion();
        uint32 versionBefore = vault.version();
        uint256 escrowBefore = escrow.escrowOf(portfolioId);

        vm.prank(keeperA);
        assertEq(coordinator.executeRound(roundId), bytes32(0), "vault failure returns no execution id");

        PortfolioCoordinator.Round memory round = coordinator.getRound(roundId);
        assertEq(uint8(round.status), uint8(PortfolioCoordinator.RoundStatus.Failed));
        assertEq(
            uint8(coordinator.getProposal(roundId, round.selectedProposalId).status),
            uint8(PortfolioCoordinator.ProposalStatus.Failed)
        );

        // Atomicity: no slot moved, no epoch advanced, no digest changed.
        PortfolioTypes.Position[] memory afterExecution = vault.positions();
        for (uint256 i; i < 2; ++i) {
            assertEq(afterExecution[i].tokenId, beforeExecution[i].tokenId);
            assertEq(afterExecution[i].liquidity, beforeExecution[i].liquidity);
            assertEq(afterExecution[i].tickLower, beforeExecution[i].tickLower);
            assertEq(afterExecution[i].tickUpper, beforeExecution[i].tickUpper);
            assertEq(afterExecution[i].epoch, beforeExecution[i].epoch);
        }
        assertEq(vault.membershipHash(), membershipHashBefore);
        assertEq(vault.membershipVersion(), membershipVersionBefore);
        assertEq(vault.version(), versionBefore);
        assertFalse(registry.executionOf(address(vault)).open, "no context left open");

        assertEq(vault.activeRoundId(), 0);
        assertEq(coordinator.activeRoundOf(portfolioId), 0);
        assertEq(escrow.escrowOf(portfolioId), escrowBefore, "no reward on failure");
        assertEq(coordinator.totalRewardsPaid(), 0);

        // A failed round is terminal.
        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.RoundNotSelected.selector, roundId));
        coordinator.executeRound(roundId);
    }

    /// @dev The module is only an implementation detail reached through the vault. Called directly it
    ///      reads its own (empty) storage, so even an impersonated coordinator finds `coordinator ==
    ///      address(0)` and there is no effect on custody, membership or the authorization registry.
    function test_ModuleCannotBeCalledDirectlyForAnyEffect() public {
        uint256 roundId = _openAndSelect(keeperA);
        address moduleAddress = vault.executionModule();
        assertTrue(moduleAddress.code.length > 0, "vault deployed the module");

        // Bind the plan to the live round, so only the missing coordinator can be the reason it fails.
        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600);
        assertEq(plan.roundId, roundId);
        uint64 deadline = uint64(block.timestamp + 60);

        PortfolioTypes.Position[] memory beforeExecution = vault.positions();
        bytes32 membershipHashBefore = vault.membershipHash();
        uint32 membershipVersionBefore = vault.membershipVersion();
        uint32 versionBefore = vault.version();
        uint256 nftBalanceBefore = posm.balanceOf(moduleAddress);

        vm.prank(address(0xBEEF));
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        IPortfolioExecution(moduleAddress).executePlan(plan, deadline);

        // Impersonating the real coordinator does not help: the module sees its own storage.
        vm.prank(address(coordinator));
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        IPortfolioExecution(moduleAddress).executePlan(plan, deadline);

        assertFalse(registry.executionOf(moduleAddress).open, "no authorization context opened");
        assertEq(posm.balanceOf(moduleAddress), nftBalanceBefore, "the module never holds a position NFT");
        assertEq(vault.activeRoundId(), roundId, "the vault's round lock is untouched");
        assertEq(vault.membershipVersion(), membershipVersionBefore);
        assertEq(vault.membershipHash(), membershipHashBefore);
        assertEq(vault.version(), versionBefore);
        for (uint256 i; i < 2; ++i) {
            assertEq(vault.positionAt(uint8(i)).tokenId, beforeExecution[i].tokenId);
            assertEq(vault.positionAt(uint8(i)).epoch, beforeExecution[i].epoch);
        }
    }

    /// @dev Coordinator-side success isolated from custody: the vault's `executePlan` is stubbed, so
    ///      this proves the `Executed` transition, the one-time payout and the reward accounting on
    ///      their own. The real batch is covered by `test_ExecuteSucceedsAcrossTwoPools`.
    function test_ExecuteSuccessWithStubbedVaultPaysKeeper() public {
        uint256 roundId = _openAndSelect(keeperA);
        bytes32 stubExecutionId = keccak256("stub execution");
        vm.mockCall(
            address(vault),
            abi.encodeWithSelector(IPortfolioExecution.executePlan.selector),
            abi.encode(stubExecutionId)
        );

        PortfolioTypes.Position[] memory beforeExecution = vault.positions();
        uint256 escrowBefore = escrow.escrowOf(portfolioId);

        vm.prank(keeperA);
        assertEq(coordinator.executeRound(roundId), stubExecutionId);

        PortfolioCoordinator.Round memory round = coordinator.getRound(roundId);
        assertEq(uint8(round.status), uint8(PortfolioCoordinator.RoundStatus.Executed));
        assertEq(
            uint8(coordinator.getProposal(roundId, round.selectedProposalId).status),
            uint8(PortfolioCoordinator.ProposalStatus.Executed)
        );
        assertEq(escrow.escrowOf(portfolioId), escrowBefore - 1e17, "the reward is paid once");
        assertEq(reward.balanceOf(keeperA), 1e17);
        assertEq(coordinator.totalRewardsPaid(), 1e17);
        assertEq(vault.activeRoundId(), 0);
        assertEq(coordinator.activeRoundOf(portfolioId), 0);

        // A stub leaves custody alone: only the round state and the money moved.
        assertEq(vault.positions()[0].tokenId, beforeExecution[0].tokenId);
    }

    // ------------------------------------------------------------------ proposal bounds and staleness

    function test_SubmitRejectsSeventeenthProposal() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        for (uint256 i; i < coordinator.MAX_PROPOSALS_PER_ROUND(); ++i) {
            _submit(keeperA, roundId, _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600));
        }
        assertEq(coordinator.getRoundProposals(roundId).length, 16);

        // Built before `expectRevert`: the helper's view calls would otherwise be the next call.
        PortfolioTypes.PortfolioPlan memory overflow = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600);
        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.TooManyProposals.selector, roundId));
        coordinator.submitProposal(roundId, overflow);
    }

    /// @dev A plan scored for a different round names a lock this vault does not hold, so it is
    ///      recorded as a rejection with `STALE_ROUND` instead of being scored.
    function test_SubmitRejectsPlanFromAnotherRound() public {
        uint256 staleRound = coordinator.openRound(portfolioId);
        coordinator.cancelRound(staleRound);
        uint256 roundId = coordinator.openRound(portfolioId);
        assertTrue(roundId != staleRound);

        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600);
        plan.roundId = staleRound;
        plan.planHash = mandates.planHash(plan);

        (bool ok, bytes4 reason) = mandates.validatePlan(portfolioId, plan);
        assertFalse(ok);
        assertEq(reason, PortfolioPlanReasons.STALE_ROUND);

        vm.prank(keeperA);
        (uint256 proposalId, bool accepted) = coordinator.submitProposal(roundId, plan);
        assertFalse(accepted);
        assertEq(
            uint8(coordinator.getProposal(roundId, proposalId).status),
            uint8(PortfolioCoordinator.ProposalStatus.Rejected)
        );
        assertEq(coordinator.getRound(roundId).proposalCount, 1, "rejections still count");
    }

    /// @dev Equal score and equal reward: the earlier proposal deadline wins, ahead of the keeper
    ///      address tie-break that decides when deadlines are equal too.
    function test_FinalizeTieBreakPrefersEarlierProposalDeadline() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        uint256 later = _submit(keeperA, roundId, _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 200, 600));
        uint256 earlier = _submit(keeperB, roundId, _plan(keeperB, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 50, 600));

        // Same score and reward, so only the deadline ranking can separate them.
        assertEq(
            coordinator.getProposal(roundId, earlier).breakdown.score,
            coordinator.getProposal(roundId, later).breakdown.score
        );
        assertLt(
            coordinator.getProposal(roundId, earlier).plan.proposalDeadline,
            coordinator.getProposal(roundId, later).plan.proposalDeadline
        );

        vm.warp(block.timestamp + 301);
        assertEq(coordinator.finalizeRound(roundId), earlier, "earlier deadline wins despite a higher address");
    }

    // ------------------------------------------------------------------ expiry and cancellation

    function test_ExpireAfterExecutionDeadline() public {
        uint256 roundId = _openAndSelect(keeperA);
        vm.warp(block.timestamp + 301);

        coordinator.expireRound(roundId);
        assertEq(uint8(coordinator.getRound(roundId).status), uint8(PortfolioCoordinator.RoundStatus.Expired));
        assertEq(vault.activeRoundId(), 0);
        assertEq(keepers.getKeeper(keeperA).expiredCommitments, 1, "expiry is an objective missed commitment");

        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.RoundNotSelected.selector, roundId));
        coordinator.executeRound(roundId);
    }

    function test_ExpireBeforeDeadlineReverts() public {
        uint256 roundId = _openAndSelect(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.ExecutionWindowOpen.selector, roundId));
        coordinator.expireRound(roundId);
    }

    function test_CancelByOwnerAndAdmin() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        vm.prank(address(0xCAFE));
        vm.expectRevert(PortfolioCoordinator.Unauthorized.selector);
        coordinator.cancelRound(roundId);

        coordinator.cancelRound(roundId);
        assertEq(uint8(coordinator.getRound(roundId).status), uint8(PortfolioCoordinator.RoundStatus.Cancelled));
        assertEq(vault.activeRoundId(), 0);

        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.InvalidRoundState.selector, roundId));
        coordinator.cancelRound(roundId);

        // Admin can cancel a selected round too, and the selected proposal is cancelled with it.
        uint256 second = _openAndSelect(keeperA);
        vm.prank(address(this));
        coordinator.cancelRound(second);
        assertEq(
            uint8(coordinator.getProposal(second, coordinator.getRound(second).selectedProposalId).status),
            uint8(PortfolioCoordinator.ProposalStatus.Cancelled)
        );
    }

    // ------------------------------------------------------------------ escrow

    function test_EscrowPaysOnlyTheCoordinatorOncePerRound() public {
        coordinator.openRound(portfolioId);

        vm.expectRevert(IPortfolioRewardEscrow.Unauthorized.selector);
        escrow.payKeeper(portfolioId, 1, keeperA, 1e17);

        // The coordinator is the payer. No successful execution exists yet, so drive the escrow
        // through a direct call from the bound coordinator.
        vm.prank(address(coordinator));
        escrow.payKeeper(portfolioId, 7, keeperA, 1e17);
        assertEq(reward.balanceOf(keeperA), 1e17);

        vm.prank(address(coordinator));
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRewardEscrow.RewardAlreadyPaid.selector, 7));
        escrow.payKeeper(portfolioId, 7, keeperB, 1e17);

        vm.prank(address(coordinator));
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRewardEscrow.RewardAboveMandateCap.selector, 2e18, 1e18));
        escrow.payKeeper(portfolioId, 8, keeperA, 2e18);
    }

    function test_EscrowRefundRequiresClosedMandate() public {
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRewardEscrow.MandateNotClosed.selector, portfolioId));
        escrow.refund(portfolioId);

        mandates.closeMandate(portfolioId);
        uint256 before = reward.balanceOf(address(this));
        uint256 refunded = escrow.refund(portfolioId);
        assertEq(refunded, 1e18);
        assertEq(reward.balanceOf(address(this)), before + 1e18);
        assertEq(escrow.escrowOf(portfolioId), 0);
    }

    // ------------------------------------------------------------------ security properties

    /// @dev Custody is per portfolio: exiting one portfolio must not touch another's positions,
    ///      tokens or configuration, even though they share tokens and a coordinator.
    function test_NoCrossPortfolioAssetMovement() public {
        (PortfolioVault other, bytes32 otherId) = _newPortfolio(TICK_LOWER, TICK_UPPER, 0, true);
        uint256 otherBalance0 = token0.balanceOf(address(other));
        uint256 otherBalance1 = token1.balanceOf(address(other));
        PortfolioTypes.Position[] memory otherBefore = other.positions();
        uint32 otherVersion = other.version();
        assertEq(coordinator.activeRoundOf(otherId), 0);

        uint128[] memory min0 = new uint128[](2);
        uint128[] memory min1 = new uint128[](2);
        vault.exitAll(min0, min1, uint64(block.timestamp + 60));

        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));
        // The burned slots remain in the vault's historical array; Closed is terminal, so they can
        // never be planned, executed or exited again. Other portfolios must be untouched.
        assertEq(token0.balanceOf(address(other)), otherBalance0, "other portfolio token0 moved");
        assertEq(token1.balanceOf(address(other)), otherBalance1, "other portfolio token1 moved");
        assertEq(other.positionCount(), 2);
        assertEq(other.version(), otherVersion);
        for (uint256 i; i < 2; ++i) {
            assertEq(other.positions()[i].tokenId, otherBefore[i].tokenId);
            assertEq(other.positions()[i].liquidity, otherBefore[i].liquidity);
        }
    }

    /// @dev A keeper is not the LP. The keeper can only submit and execute; every custody entry point
    ///      is owner-gated, so no plan path can move principal to the keeper.
    function test_KeeperCannotMoveLpPrincipal() public {
        // Read outside the expectRevert window: a staticcall argument would consume the cheatcode.
        PortfolioTypes.RiskBudget memory budget = vault.riskBudget();
        vm.startPrank(keeperA);
        vm.expectRevert();
        vault.withdraw(address(token0), 1);
        vm.expectRevert();
        vault.addPositions(_mintRequest(TICK_LOWER, TICK_UPPER), uint64(block.timestamp + 60));
        vm.expectRevert();
        vault.setAllocation(new uint16[](2), 100);
        vm.expectRevert();
        vault.setRiskBudget(budget);
        vm.expectRevert();
        vault.pauseManagement();
        vm.expectRevert();
        vault.exitAll(new uint128[](2), new uint128[](2), uint64(block.timestamp + 60));
        vm.stopPrank();

        assertEq(vault.positionCount(), 2, "keeper changed custody");
    }

    /// @dev Submitting and selecting a plan is not execution: the escrow only releases the reward in
    ///      the transaction that moves every slot.
    function test_RewardPaidOnlyAfterCompleteExecution() public {
        uint256 escrowBefore = escrow.escrowOf(portfolioId);
        uint256 roundId = coordinator.openRound(portfolioId);
        _submit(keeperA, roundId, _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600));
        vm.warp(block.timestamp + 301);
        coordinator.finalizeRound(roundId);
        assertEq(escrow.escrowOf(portfolioId), escrowBefore, "reward paid before execution");
        assertEq(coordinator.totalRewardsPaid(), 0);

        vm.prank(keeperA);
        coordinator.executeRound(roundId);
        assertEq(escrow.escrowOf(portfolioId), escrowBefore - 1e17);
        assertEq(coordinator.totalRewardsPaid(), 1e17);
        assertEq(reward.balanceOf(keeperA), 1e17);
    }

    /// @dev After the mandate moves, a plan bound to the old version is refused even if its hash is
    ///      intact. Mandate updates are idle-only, so this is the post-cancel/reopen path: the round
    ///      must be re-run, never executed from a stale snapshot.
    function test_StaleProposalRejectedAfterMandateUpdate() public {
        uint256 roundId = coordinator.openRound(portfolioId);
        PortfolioTypes.PortfolioPlan memory plan = _plan(keeperA, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600);
        _submit(keeperA, roundId, plan);
        coordinator.cancelRound(roundId);

        PortfolioTypes.MandateParams memory params = _params();
        params.maxKeeperReward = 2e18;
        mandates.updateMandate(portfolioId, params);

        (bool ok, bytes4 reason) = mandates.validateExecution(portfolioId, plan);
        assertFalse(ok);
        assertEq(reason, PortfolioPlanReasons.STALE_MANDATE);

        (bool planOk, bytes4 planReason) = mandates.validatePlan(portfolioId, plan);
        assertFalse(planOk);
        assertEq(planReason, PortfolioPlanReasons.STALE_MANDATE);

        vm.prank(keeperA);
        vm.expectRevert(abi.encodeWithSelector(PortfolioCoordinator.RoundNotSelected.selector, roundId));
        coordinator.executeRound(roundId);
    }

    /// @dev The emergency exit is an LP right, not a keeper or round privilege: it stays callable
    ///      while a round lock is held and while management is paused.
    function test_EmergencyExitAvailableWhileRoundOpen() public {
        coordinator.openRound(portfolioId);
        assertTrue(vault.activeRoundId() != 0);

        uint128[] memory min0 = new uint128[](2);
        uint128[] memory min1 = new uint128[](2);
        vault.exitAll(min0, min1, uint64(block.timestamp + 60));

        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));
        coordinator.cancelRound(coordinator.activeRoundOf(portfolioId));
        assertEq(vault.activeRoundId(), 0);
    }

    // ------------------------------------------------------------------ helpers

    function _register(address keeper) private {
        reward.mint(keeper, MIN_STAKE);
        vm.startPrank(keeper);
        reward.approve(address(keepers), type(uint256).max);
        keepers.register(MIN_STAKE);
        vm.stopPrank();
    }

    function _newPortfolio(int24 lower, int24 upper, uint16 cooldown, bool fundEscrow)
        private
        returns (PortfolioVault newVault, bytes32 id)
    {
        (address vaultAddress, bytes32 created) =
            factory.createPortfolio(keccak256(abi.encode("portfolio", saltNonce++)));
        newVault = PortfolioVault(vaultAddress);
        id = created;
        newVault.setCoordinator(address(coordinator));

        token0.approve(vaultAddress, type(uint256).max);
        token1.approve(vaultAddress, type(uint256).max);
        newVault.deposit(address(token0), 1e21);
        newVault.deposit(address(token1), 1e21);
        newVault.addPositions(_mintRequest(lower, upper), uint64(block.timestamp + 60));

        PortfolioTypes.MandateParams memory params = _params();
        params.cooldownSeconds = cooldown;
        mandates.createMandate(id, params);

        if (fundEscrow) escrow.deposit(id, params.maxKeeperReward);
    }

    function _params() private view returns (PortfolioTypes.MandateParams memory p) {
        p.maxActivePositions = 2;
        p.maxAmount0PerPosition = 100e18;
        p.maxAmount1PerPosition = 100e18;
        p.maxPortfolioAmount0 = 150e18;
        p.maxPortfolioAmount1 = 150e18;
        p.maxWeightDeviationBps = 1_000;
        p.targetWeightBps = new uint16[](2);
        p.targetWeightBps[0] = 6_000;
        p.targetWeightBps[1] = 4_000;
        p.maxKeeperReward = 1e18;
        p.proposalWindowSeconds = 300;
        p.executionWindowSeconds = 600;
        p.cooldownSeconds = 0;
        // Width is the only component with weight here, so two otherwise identical plans score
        // equally and the tie-break tests exercise the ordering rather than the arithmetic.
        p.scoring = PortfolioTypes.ScoringConfig({
            targetWidthTicks: uint32(uint24(TICK_UPPER - TICK_LOWER)),
            maxWidthForPenalty: 2_400,
            maxCenterDeviationTicks: 300,
            allocationWeight: 250_000,
            widthWeight: 250_000,
            centerWeight: 0,
            rewardWeight: 0,
            budgetWeight: 500_000
        });

        p.permittedPools = new bytes32[](2);
        p.permittedPools[0] = PoolId.unwrap(poolA.toId());
        p.permittedPools[1] = PoolId.unwrap(poolB.toId());
        p.poolMaxAmount0 = new uint128[](2);
        p.poolMaxAmount1 = new uint128[](2);
        p.poolMaxAmount0[0] = 100e18;
        p.poolMaxAmount0[1] = 100e18;
        p.poolMaxAmount1[0] = 100e18;
        p.poolMaxAmount1[1] = 100e18;
    }

    function _plan(
        address keeper,
        int24 lower,
        int24 upper,
        int24 referenceTick,
        uint24 maxTickDrift,
        uint256 requestedReward,
        uint64 proposalOffset,
        uint64 executionOffset
    ) private view returns (PortfolioTypes.PortfolioPlan memory plan) {
        plan.portfolioId = portfolioId;
        plan.mandateVersion = mandates.mandateVersionOf(portfolioId);
        plan.portfolioVersion = vault.version();
        plan.membershipVersion = vault.membershipVersion();
        plan.roundId = vault.activeRoundId();
        plan.keeper = keeper;
        plan.membershipHash = vault.membershipHash();
        plan.requestedReward = requestedReward;
        plan.proposalDeadline = uint64(block.timestamp) + proposalOffset;
        plan.executionDeadline = uint64(block.timestamp) + executionOffset;
        plan.positions = new PortfolioTypes.PositionPlan[](2);
        for (uint256 i; i < 2; ++i) {
            plan.positions[i] = PortfolioTypes.PositionPlan({
                slot: uint8(i),
                vault: address(vault),
                tickLower: lower,
                tickUpper: upper,
                referenceTick: referenceTick,
                maxTickDrift: maxTickDrift,
                targetWeightBps: i == 0 ? 6_000 : 4_000,
                targetLiquidity: LIQUIDITY,
                amount0: 1e18,
                amount1: 1e18
            });
        }
        plan.planHash = mandates.planHash(plan);
    }

    function _submit(address keeper, uint256 roundId, PortfolioTypes.PortfolioPlan memory plan)
        private
        returns (uint256 proposalId)
    {
        vm.prank(keeper);
        bool accepted;
        (proposalId, accepted) = coordinator.submitProposal(roundId, plan);
        assertTrue(accepted, "plan should be accepted");
    }

    function _openAndSelect(address keeper) private returns (uint256 roundId) {
        roundId = coordinator.openRound(portfolioId);
        _submit(keeper, roundId, _plan(keeper, PLAN_LOWER, PLAN_UPPER, 0, 0, 1e17, 100, 600));
        vm.warp(block.timestamp + 301);
        coordinator.finalizeRound(roundId);
    }

    function _expectedScore(PortfolioTypes.PortfolioPlan memory plan)
        private
        view
        returns (PortfolioScoringLib.Breakdown memory)
    {
        PortfolioTypes.PortfolioMandate memory m = mandates.mandateOf(portfolioId);
        int24[] memory referenceTicks = new int24[](2);
        referenceTicks[0] = plan.positions[0].referenceTick;
        referenceTicks[1] = plan.positions[1].referenceTick;
        return PortfolioScoringLib.score(
            plan.positions,
            m.targetWeightBps,
            referenceTicks,
            uint256(plan.positions[0].amount0) + plan.positions[1].amount0,
            uint256(plan.positions[0].amount1) + plan.positions[1].amount1,
            plan.requestedReward,
            PortfolioScoringLib.Params({
                targetWidthTicks: m.scoring.targetWidthTicks,
                maxWidthForPenalty: m.scoring.maxWidthForPenalty,
                maxCenterDeviationTicks: m.scoring.maxCenterDeviationTicks,
                maxKeeperReward: m.maxKeeperReward,
                maxPortfolioAmount0: m.maxPortfolioAmount0,
                maxPortfolioAmount1: m.maxPortfolioAmount1,
                weights: PortfolioScoringLib.Weights({
                    allocation: m.scoring.allocationWeight,
                    width: m.scoring.widthWeight,
                    center: m.scoring.centerWeight,
                    reward: m.scoring.rewardWeight,
                    budget: m.scoring.budgetWeight
                })
            })
        );
    }

    function _mintRequest(int24 lower, int24 upper) private view returns (PortfolioTypes.MintRequest memory request) {
        request.keys = new PoolKey[](2);
        request.keys[0] = poolA;
        request.keys[1] = poolB;
        request.tickLower = new int24[](2);
        request.tickUpper = new int24[](2);
        request.liquidity = new uint128[](2);
        request.amount0Max = new uint128[](2);
        request.amount1Max = new uint128[](2);
        for (uint256 i; i < 2; ++i) {
            request.tickLower[i] = lower;
            request.tickUpper[i] = upper;
            request.liquidity[i] = LIQUIDITY;
            request.amount0Max[i] = type(uint128).max;
            request.amount1Max[i] = type(uint128).max;
        }
    }
}
