// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolManager} from "v4-core/src/PoolManager.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PositionManager} from "v4-periphery/src/PositionManager.sol";
import {IPositionDescriptor} from "v4-periphery/src/interfaces/IPositionDescriptor.sol";
import {IWETH9} from "v4-periphery/src/interfaces/external/IWETH9.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {DeployPermit2} from "permit2/test/utils/DeployPermit2.sol";

import {PortfolioAuthorizationRegistry} from "../src/PortfolioAuthorizationRegistry.sol";
import {PortfolioFactory} from "../src/PortfolioFactory.sol";
import {PortfolioVault} from "../src/PortfolioVault.sol";
import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {LiquidityAction, LiquidityOperation} from "../src/interfaces/IRebalanceXAuthorization.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";
import {IPortfolioMembership} from "../src/interfaces/IPortfolioMembership.sol";
import {IPortfolioAllocation} from "../src/interfaces/IPortfolioAllocation.sol";
import {IPortfolioRiskBudget} from "../src/interfaces/IPortfolioRiskBudget.sol";
import {IPortfolioExecution} from "../src/interfaces/IPortfolioExecution.sol";
import {IPortfolioVault} from "../src/interfaces/IPortfolioVault.sol";
import {MockChildVaultFactory} from "./mocks/MockChildVaults.sol";

/// @notice Phase 1 custody tests: N single-pool NFTs in one LP-owned vault, one atomic multi-pool
///         mint, exit to the vault, and withdrawal only to the owner.
contract PortfolioVaultTest is Test {
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint160 constant PERMISSION_FLAGS = uint160(Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG);
    int24 constant TICK_LOWER = -600;
    int24 constant TICK_UPPER = 600;
    uint128 constant LIQUIDITY = 1e18;

    bytes32 constant PORTFOLIO_ID = keccak256("portfolio-phase1");
    bytes32 constant MANDATE_ID = keccak256("mandate-phase1");

    PoolManager manager;
    IAllowanceTransfer permit2;
    PositionManager posm;
    PortfolioAuthorizationRegistry registry;
    RebalanceXHook hook;
    PortfolioVault vault;

    MockERC20 tokenA;
    MockERC20 tokenB;
    MockERC20 tokenC;
    MockERC20 token0;
    MockERC20 token1;

    PoolKey poolA;
    PoolKey poolB;

    address controller = address(0xC0DE);
    address foreignController = address(0xB0B);
    /// @dev Same hook and fee tier, different token pair: used to prove pair isolation.
    PoolKey poolOtherPair;

    function setUp() public {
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

        tokenA = new MockERC20("Token A", "RXA", 18);
        tokenB = new MockERC20("Token B", "RXB", 18);
        (token0, token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);

        poolA = PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 500, 10, IHooks(address(hook)));
        poolB = PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 3000, 60, IHooks(address(hook)));

        tokenC = new MockERC20("Token C", "RXC", 18);
        (MockERC20 other0, MockERC20 other1) = address(token0) < address(tokenC) ? (token0, tokenC) : (tokenC, token0);
        poolOtherPair =
            PoolKey(Currency.wrap(address(other0)), Currency.wrap(address(other1)), 500, 10, IHooks(address(hook)));

        manager.initialize(poolA, SQRT_PRICE_1_1);
        manager.initialize(poolB, SQRT_PRICE_1_1);
        manager.initialize(poolOtherPair, SQRT_PRICE_1_1);
        registry.registerPool(poolA);
        registry.registerPool(poolB);
        registry.registerPool(poolOtherPair);

        MockChildVaultFactory childFactory = new MockChildVaultFactory();
        PortfolioFactory factory = new PortfolioFactory(address(registry), address(childFactory));
        registry.setFactory(address(factory));
        (address vaultAddress,) = factory.createPortfolio(MANDATE_ID);
        vault = PortfolioVault(vaultAddress);
        vault.setCoordinator(controller);

        token0.mint(address(this), 1e24);
        token1.mint(address(this), 1e24);
        token0.approve(address(vault), type(uint256).max);
        token1.approve(address(vault), type(uint256).max);
        vault.deposit(address(token0), 1e21);
        vault.deposit(address(token1), 1e21);
    }

    // ------------------------------------------------------------------ identity and configuration

    function test_PortfolioIdentity() public view {
        assertTrue(vault.portfolioId() != bytes32(0));
        assertEq(registry.portfolioOf(address(vault)), vault.portfolioId());
        assertEq(vault.mandateId(), MANDATE_ID);
        assertEq(vault.owner(), address(this));
        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Active));
        assertEq(vault.version(), 1);
        assertEq(vault.membershipVersion(), 1);
        assertEq(vault.positionCount(), 0);
        assertEq(vault.authorizationRegistry(), address(registry));
        assertTrue(registry.isPortfolio(vault.portfolioId()));
        assertEq(registry.vaultOf(vault.portfolioId()), address(vault));
    }

    function test_AllocationRequiresMatchingPositionCount() public {
        uint16[] memory weights = new uint16[](1);
        weights[0] = 10_000;
        vm.expectRevert(abi.encodeWithSelector(IPortfolioAllocation.AllocationLengthMismatch.selector, 0, 1));
        vault.setAllocation(weights, 500);
    }

    function test_RiskBudgetCannotExceedMeasuredLimit() public {
        PortfolioTypes.RiskBudget memory budget = vault.riskBudget();
        budget.maxPositions = 5;
        vm.expectRevert(IPortfolioRiskBudget.InvalidRiskBudget.selector);
        vault.setRiskBudget(budget);
    }

    // ------------------------------------------------------------------ multi-position custody

    function test_MintsTwoPoolsIntoOneVault() public {
        uint256[] memory tokenIds = vault.addPositions(_twoPoolRequest(), _deadline());

        assertEq(tokenIds.length, 2);
        assertEq(posm.ownerOf(tokenIds[0]), address(vault));
        assertEq(posm.ownerOf(tokenIds[1]), address(vault));
        assertEq(vault.positionCount(), 2);
        assertEq(vault.membershipVersion(), 2);

        PortfolioTypes.Position memory first = vault.positionAt(0);
        assertEq(first.vault, address(vault));
        assertEq(first.mandateId, MANDATE_ID);
        assertEq(PoolId.unwrap(first.poolId), PoolId.unwrap(poolA.toId()));
        assertEq(first.tokenId, tokenIds[0]);
        assertEq(first.tickLower, TICK_LOWER);
        assertEq(first.tickUpper, TICK_UPPER);
        assertEq(first.liquidity, LIQUIDITY);

        PortfolioTypes.Position memory second = vault.positionAt(1);
        assertEq(PoolId.unwrap(second.poolId), PoolId.unwrap(poolB.toId()));
        assertEq(second.tokenId, tokenIds[1]);

        assertEq(vault.membershipHash(), vault.computeMembershipHash());
        assertTrue(vault.membershipHash() != bytes32(0));
    }

    function test_MultiPoolMintEmitsHookApprovalPerLeg() public {
        bytes32 expectedExecution;
        vm.recordLogs();
        vault.addPositions(_twoPoolRequest(), _deadline());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        uint256 approvals;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(hook)) continue;
            if (
                logs[i].topics[0]
                    != keccak256("LiquidityModificationAuthorized(address,bytes32,uint8,bytes32,int24,int24,int256)")
            ) {
                continue;
            }
            ++approvals;
            (uint8 action,,,) = abi.decode(logs[i].data, (uint8, bytes32, int24, int24));
            assertEq(action, uint8(LiquidityAction.InitialMint));
            expectedExecution |= logs[i].topics[2];
        }
        assertEq(approvals, 2, "expected two hook approvals");
        assertTrue(expectedExecution != bytes32(0));
    }

    // ------------------------------------------------------------------ token-pair invariant

    function test_MixedPairMintIsRejected() public {
        PortfolioTypes.MintRequest memory request = _twoPoolRequest();
        request.keys[1] = poolOtherPair;

        vm.expectRevert(abi.encodeWithSelector(IPortfolioVault.TokenPairMismatch.selector, 1));
        vault.addPositions(request, _deadline());
        assertEq(vault.positionCount(), 0, "rejected batch must not record positions");
    }

    function test_LaterMintCannotChangeTokenPair() public {
        vault.addPositions(_singlePoolRequest(), _deadline());

        PortfolioTypes.MintRequest memory request = _singlePoolRequest();
        request.keys[0] = poolOtherPair;
        vm.expectRevert(abi.encodeWithSelector(IPortfolioVault.TokenPairMismatch.selector, 0));
        vault.addPositions(request, _deadline());
        assertEq(vault.positionCount(), 1);
    }

    function test_UnorderedPoolKeyIsRejected() public {
        PortfolioTypes.MintRequest memory request = _singlePoolRequest();
        request.keys[0] = PoolKey(poolA.currency1, poolA.currency0, poolA.fee, poolA.tickSpacing, poolA.hooks);

        vm.expectRevert(abi.encodeWithSelector(IPortfolioVault.InvalidPoolKey.selector, 0));
        vault.addPositions(request, _deadline());
    }

    function test_DeactivatedPoolBlocksNewPositions() public {
        registry.setPoolSupport(poolA, false);

        vm.expectRevert(abi.encodeWithSelector(IPortfolioVault.PoolNotEnabled.selector, PoolId.unwrap(poolA.toId())));
        vault.addPositions(_singlePoolRequest(), _deadline());

        registry.setPoolSupport(poolA, true);
        vault.addPositions(_singlePoolRequest(), _deadline());
        assertEq(vault.positionCount(), 1, "reactivated pool must be usable");
    }

    // ------------------------------------------------------------------ capital allocation

    function test_ControllerAllocatesCapitalBetweenPositions() public {
        uint256[] memory tokenIds = vault.addPositions(_twoPoolRequest(), _deadline());
        uint256 balance0 = token0.balanceOf(address(vault));
        uint256 balance1 = token1.balanceOf(address(vault));
        uint128 moved = LIQUIDITY / 2;

        vm.recordLogs();
        vm.prank(controller);
        bytes32 executionId = vault.allocate(_allocation(0, 1, moved, moved), _deadline());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        PortfolioTypes.Position memory source = vault.positionAt(0);
        PortfolioTypes.Position memory destination = vault.positionAt(1);
        assertEq(source.liquidity, LIQUIDITY - moved, "source liquidity not reduced");
        assertEq(destination.liquidity, LIQUIDITY + moved, "destination liquidity not increased");
        assertEq(posm.ownerOf(tokenIds[0]), address(vault), "NFT custody changed");
        assertEq(posm.ownerOf(tokenIds[1]), address(vault), "NFT custody changed");
        assertApproxEqAbs(token0.balanceOf(address(vault)), balance0, 2, "token0 left custody");
        assertApproxEqAbs(token1.balanceOf(address(vault)), balance1, 2, "token1 left custody");

        uint256 approvals;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(hook)) continue;
            if (
                logs[i].topics[0]
                    != keccak256("LiquidityModificationAuthorized(address,bytes32,uint8,bytes32,int24,int24,int256)")
            ) continue;
            ++approvals;
            (uint8 action, bytes32 loggedId,,,) = abi.decode(logs[i].data, (uint8, bytes32, int24, int24, int256));
            assertEq(loggedId, executionId, "legs must share one execution id");
            assertEq(action, uint8(LiquidityAction.Rebalance));
        }
        assertEq(approvals, 2, "expected one hook approval per leg");
        assertEq(vault.positionCount(), 2, "allocation must not change membership");
    }

    function test_OnlyControllerCanAllocate() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        PortfolioTypes.AllocationRequest memory request = _allocation(0, 1, LIQUIDITY / 2, LIQUIDITY / 2);

        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        vault.allocate(request, _deadline());

        vm.prank(foreignController);
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        vault.allocate(request, _deadline());
    }

    function test_ForeignPortfolioControllerCannotAllocate() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        (address otherVault,) = _createPortfolioWithController(MANDATE_ID, foreignController);
        assertTrue(otherVault != address(vault));

        // The controller of another portfolio is still a stranger to this vault.
        vm.prank(foreignController);
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        vault.allocate(_allocation(0, 1, LIQUIDITY / 2, LIQUIDITY / 2), _deadline());
    }

    function test_AllocationRequiresActiveStatus() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        vault.pauseManagement();

        vm.prank(controller);
        vm.expectRevert(IPortfolioExecution.InvalidStatus.selector);
        vault.allocate(_allocation(0, 1, LIQUIDITY / 2, LIQUIDITY / 2), _deadline());
    }

    function test_AllocationRejectsInvalidSlots() public {
        vault.addPositions(_twoPoolRequest(), _deadline());

        vm.startPrank(controller);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.InvalidPosition.selector, 5));
        vault.allocate(_allocation(0, 5, LIQUIDITY / 2, LIQUIDITY / 2), _deadline());
        vm.expectRevert(IPortfolioExecution.AllocationSamePosition.selector);
        vault.allocate(_allocation(1, 1, LIQUIDITY / 2, LIQUIDITY / 2), _deadline());
        vm.stopPrank();
    }

    function test_AllocationIsBoundedBySourceLiquidity() public {
        vault.addPositions(_twoPoolRequest(), _deadline());

        vm.prank(controller);
        vm.expectRevert(
            abi.encodeWithSelector(IPortfolioExecution.AllocationExceedsPosition.selector, LIQUIDITY + 1, LIQUIDITY)
        );
        vault.allocate(_allocation(0, 1, LIQUIDITY + 1, LIQUIDITY / 2), _deadline());
    }

    function test_AllocationRespectsPortfolioBudget() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        PortfolioTypes.RiskBudget memory budget = vault.riskBudget();
        budget.maxAmount0PerPosition = 1e18;
        vault.setRiskBudget(budget);

        PortfolioTypes.AllocationRequest memory request = _allocation(0, 1, LIQUIDITY / 2, LIQUIDITY / 2);
        request.amount0Max = 1e18 + 1;

        vm.prank(controller);
        vm.expectRevert(IPortfolioExecution.AllocationExceedsBudget.selector);
        vault.allocate(request, _deadline());
    }

    function test_AllocationRejectsDisabledDestinationPool() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        registry.setPoolSupport(poolB, false);

        vm.prank(controller);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioVault.PoolNotEnabled.selector, PoolId.unwrap(poolB.toId())));
        vault.allocate(_allocation(0, 1, LIQUIDITY / 2, LIQUIDITY / 2), _deadline());
    }

    function test_AllocationRejectsLongDeadline() public {
        vault.addPositions(_twoPoolRequest(), _deadline());

        vm.prank(controller);
        vm.expectRevert(IPortfolioVault.DeadlineTooLong.selector);
        vault.allocate(_allocation(0, 1, LIQUIDITY / 2, LIQUIDITY / 2), uint64(block.timestamp + 31 minutes));
    }

    function test_AllocationExecutionCannotBeReplayed() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        uint128 moved = LIQUIDITY / 2;

        vm.prank(controller);
        bytes32 executionId = vault.allocate(_allocation(0, 1, moved, moved), _deadline());

        assertFalse(registry.executionOf(address(vault)).open, "context must be closed");

        LiquidityOperation memory replay = LiquidityOperation({
            vault: address(vault),
            poolId: poolA.toId(),
            action: LiquidityAction.Rebalance,
            executionId: executionId,
            tickLower: TICK_LOWER,
            tickUpper: TICK_UPPER,
            liquidityDelta: -int256(uint256(moved))
        });
        assertFalse(registry.isLiquidityOperationAuthorized(replay), "replay must not be authorized");
    }

    /// @dev Draining every unit would leave a zero-liquidity position, which v4-core cannot poke and
    ///      therefore cannot be burned by `exitAll`. Allocation must never zero the source; the LP
    ///      still exits normally afterwards.
    function test_AllocationCannotDrainPosition() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        uint128 available = vault.positionAt(0).liquidity;

        vm.prank(controller);
        vm.expectRevert(IPortfolioExecution.AllocationDrainsPosition.selector);
        vault.allocate(_allocation(0, 1, available, LIQUIDITY), _deadline());

        vm.prank(controller);
        vault.allocate(_allocation(0, 1, available - 1, LIQUIDITY), _deadline());
        assertEq(vault.positionAt(0).liquidity, 1);

        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());
        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));
    }

    function test_LpCanExitAfterAllocation() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        vm.prank(controller);
        vault.allocate(_allocation(0, 1, LIQUIDITY / 2, LIQUIDITY / 2), _deadline());

        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());
        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));

        uint256 amount = token0.balanceOf(address(vault));
        uint256 before = token0.balanceOf(address(this));
        vault.withdraw(address(token0), amount);
        assertEq(token0.balanceOf(address(this)), before + amount);
    }

    function test_ExitAllDuringOpenRound() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        vm.prank(controller);
        vault.openRound(7);
        assertEq(vault.activeRoundId(), 7);

        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());

        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));
        assertEq(vault.activeRoundId(), 7, "exit releases custody without clearing the coordinator lock");
        assertGt(token0.balanceOf(address(vault)), 0, "assets return to the vault");
    }

    function test_ExitAllWhilePausedDuringOpenRound() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        vm.prank(controller);
        vault.openRound(7);
        vault.pauseManagement();

        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());
        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));
    }

    function test_ExitWorksAfterPoolDeactivation() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        registry.setPoolSupport(poolA, false);

        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());
        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));
        assertGt(token0.balanceOf(address(vault)), 0, "assets must return to the LP's vault");
    }

    function test_AddPositionsBeyondLimitReverts() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        vault.addPositions(_twoPoolRequest(), _deadline());
        assertEq(vault.positionCount(), 4);

        PortfolioTypes.MintRequest memory request = _singlePoolRequest();
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.PositionLimitReached.selector, 4));
        vault.addPositions(request, _deadline());
    }

    function test_NonOwnerCannotMintOrDeposit() public {
        PortfolioTypes.MintRequest memory request = _twoPoolRequest();
        vm.startPrank(address(0xBEEF));
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        vault.addPositions(request, _deadline());
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        vault.deposit(address(token0), 1);
        vm.stopPrank();
    }

    function test_PausedPortfolioCannotMintOrConfigureButCanExit() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        vault.pauseManagement();
        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Paused));

        PortfolioTypes.MintRequest memory request = _twoPoolRequest();
        vm.expectRevert(IPortfolioExecution.InvalidStatus.selector);
        vault.addPositions(request, _deadline());

        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());
        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));
    }

    // ------------------------------------------------------------------ exit and withdrawal

    function test_ExitAllClosesPositionsAndReturnsAssetsToVault() public {
        uint256[] memory tokenIds = vault.addPositions(_twoPoolRequest(), _deadline());
        uint256 vaultBalance0 = token0.balanceOf(address(vault));
        uint256 vaultBalance1 = token1.balanceOf(address(vault));

        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());

        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));
        assertEq(vault.positionCount(), 2, "membership kept for audit");
        assertEq(posm.getPositionLiquidity(tokenIds[0]), 0);
        assertEq(posm.getPositionLiquidity(tokenIds[1]), 0);
        assertGt(token0.balanceOf(address(vault)), vaultBalance0, "token0 not returned");
        assertGt(token1.balanceOf(address(vault)), vaultBalance1, "token1 not returned");
        assertEq(vault.activeRoundId(), 0);
    }

    function test_WithdrawOnlyAfterCloseAndOnlyToOwner() public {
        vault.addPositions(_twoPoolRequest(), _deadline());

        vm.expectRevert(IPortfolioExecution.InvalidStatus.selector);
        vault.withdraw(address(token0), 1);

        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());

        uint256 amount = token0.balanceOf(address(vault));
        uint256 ownerBefore = token0.balanceOf(address(this));
        vault.withdraw(address(token0), amount);
        assertEq(token0.balanceOf(address(this)), ownerBefore + amount);
        assertEq(token0.balanceOf(address(vault)), 0);
        assertEq(token0.balanceOf(address(0xBEEF)), 0);
    }

    function test_ExitIsNotReplayable() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        uint128[] memory mins = new uint128[](2);
        vault.exitAll(mins, mins, _deadline());

        vm.expectRevert(IPortfolioExecution.InvalidStatus.selector);
        vault.exitAll(mins, mins, _deadline());
    }

    function test_AllocationAndBudgetUpdateVersionWhenIdle() public {
        vault.addPositions(_twoPoolRequest(), _deadline());
        uint16[] memory weights = new uint16[](2);
        weights[0] = 6_000;
        weights[1] = 4_000;
        vault.setAllocation(weights, 500);
        assertEq(vault.targetWeightBps(0), 6_000);
        assertEq(vault.allocation().maxWeightDeviationBps, 500);
        assertEq(vault.version(), 2);

        PortfolioTypes.RiskBudget memory budget = vault.riskBudget();
        budget.maxPortfolioAmount0 = 5e20;
        vault.setRiskBudget(budget);
        assertEq(vault.riskBudget().maxPortfolioAmount0, 5e20);
        assertEq(vault.version(), 3);
    }

    function test_ExecutePlanIsCoordinatorOnly() public {
        PortfolioTypes.PortfolioPlan memory plan;
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        vault.executePlan(plan, _deadline());
    }

    // ------------------------------------------------------------------ helpers

    function _deadline() private view returns (uint64) {
        return uint64(block.timestamp + 60);
    }

    function _allocation(uint8 sourceSlot, uint8 destinationSlot, uint128 sourceLiquidity, uint128 destinationLiquidity)
        private
        pure
        returns (PortfolioTypes.AllocationRequest memory request)
    {
        request.sourceSlot = sourceSlot;
        request.destinationSlot = destinationSlot;
        request.sourceLiquidity = sourceLiquidity;
        request.destinationLiquidity = destinationLiquidity;
        request.amount0Max = type(uint128).max;
        request.amount1Max = type(uint128).max;
    }

    function _createPortfolioWithController(bytes32 mandateId, address coordinator)
        private
        returns (address portfolio, bytes32 id)
    {
        PortfolioFactory portfolioFactory = PortfolioFactory(registry.factory());
        (portfolio, id) = portfolioFactory.createPortfolio(mandateId);
        PortfolioVault(portfolio).setCoordinator(coordinator);
    }

    function _singlePoolRequest() private view returns (PortfolioTypes.MintRequest memory request) {
        request.keys = new PoolKey[](1);
        request.keys[0] = poolA;
        request.tickLower = new int24[](1);
        request.tickUpper = new int24[](1);
        request.liquidity = new uint128[](1);
        request.amount0Max = new uint128[](1);
        request.amount1Max = new uint128[](1);
        request.tickLower[0] = TICK_LOWER;
        request.tickUpper[0] = TICK_UPPER;
        request.liquidity[0] = LIQUIDITY;
        request.amount0Max[0] = type(uint128).max;
        request.amount1Max[0] = type(uint128).max;
    }

    function _twoPoolRequest() private view returns (PortfolioTypes.MintRequest memory request) {
        request.keys = new PoolKey[](2);
        request.keys[0] = poolA;
        request.keys[1] = poolB;
        request.tickLower = new int24[](2);
        request.tickUpper = new int24[](2);
        request.liquidity = new uint128[](2);
        request.amount0Max = new uint128[](2);
        request.amount1Max = new uint128[](2);
        for (uint256 i; i < 2; ++i) {
            request.tickLower[i] = TICK_LOWER;
            request.tickUpper[i] = TICK_UPPER;
            request.liquidity[i] = LIQUIDITY;
            request.amount0Max[i] = type(uint128).max;
            request.amount1Max[i] = type(uint128).max;
        }
    }
}
