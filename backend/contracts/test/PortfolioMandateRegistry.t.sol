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

import {PortfolioAuthorizationRegistry} from "../src/PortfolioAuthorizationRegistry.sol";
import {PortfolioFactory} from "../src/PortfolioFactory.sol";
import {PortfolioMandateRegistry} from "../src/PortfolioMandateRegistry.sol";
import {PortfolioVault} from "../src/PortfolioVault.sol";
import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {IPortfolioMandate} from "../src/interfaces/IPortfolioMandate.sol";
import {PortfolioPlanReasons} from "../src/portfolio/PortfolioPlanReasons.sol";
import {PortfolioAllocationLib} from "../src/portfolio/PortfolioAllocationLib.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";
import {MockChildVaultFactory} from "./mocks/MockChildVaults.sol";

/// @notice Portfolio mandate and risk budget: lifecycle, parameter bounds, plan validation,
///         version staleness and portfolio isolation.
contract PortfolioMandateRegistryTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint160 constant PERMISSION_FLAGS = uint160(Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG);
    int24 constant TICK_LOWER = -600;
    int24 constant TICK_UPPER = 600;
    uint128 constant LIQUIDITY = 1e18;

    bytes32 constant MANDATE_ID = keccak256("mandate-portfolio");

    PoolManager manager;
    IAllowanceTransfer permit2;
    PositionManager posm;
    PortfolioAuthorizationRegistry registry;
    PortfolioMandateRegistry mandates;
    RebalanceXHook hook;
    PortfolioVault vault;
    bytes32 portfolioId;

    MockERC20 token0;
    MockERC20 token1;
    PoolKey poolA;
    PoolKey poolB;

    address coordinator = address(0xC0DE);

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

        MockERC20 tokenA = new MockERC20("Token A", "RXA", 18);
        MockERC20 tokenB = new MockERC20("Token B", "RXB", 18);
        (token0, token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);

        poolA = PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 500, 10, IHooks(address(hook)));
        poolB = PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 3000, 60, IHooks(address(hook)));
        manager.initialize(poolA, SQRT_PRICE_1_1);
        manager.initialize(poolB, SQRT_PRICE_1_1);
        registry.registerPool(poolA);
        registry.registerPool(poolB);

        PortfolioFactory factory = new PortfolioFactory(address(registry), address(new MockChildVaultFactory()));
        registry.setFactory(address(factory));
        (address vaultAddress, bytes32 id) = factory.createPortfolio(MANDATE_ID);
        vault = PortfolioVault(vaultAddress);
        portfolioId = id;
        vault.setCoordinator(coordinator);

        mandates = new PortfolioMandateRegistry(address(registry));

        token0.mint(address(this), 1e24);
        token1.mint(address(this), 1e24);
        token0.approve(address(vault), type(uint256).max);
        token1.approve(address(vault), type(uint256).max);
        vault.deposit(address(token0), 1e21);
        vault.deposit(address(token1), 1e21);
    }

    // ------------------------------------------------------------------ create

    function test_CreateMandateStoresLimitsAndVersion() public {
        PortfolioTypes.MandateParams memory params = _params();
        mandates.createMandate(portfolioId, params);

        PortfolioTypes.PortfolioMandate memory m = mandates.mandateOf(portfolioId);
        assertEq(m.portfolioId, portfolioId);
        assertEq(m.owner, address(this));
        assertEq(m.vault, address(vault));
        assertEq(uint8(m.status), uint8(PortfolioTypes.Status.Active));
        assertEq(m.version, 1);
        assertEq(m.maxActivePositions, 2);
        assertEq(m.maxAmount0PerPosition, 100e18);
        assertEq(m.maxAmount1PerPosition, 100e18);
        assertEq(m.maxPortfolioAmount0, 150e18);
        assertEq(m.maxPortfolioAmount1, 150e18);
        assertEq(m.maxWeightDeviationBps, 1_000);
        assertEq(m.maxKeeperReward, 1e18);
        assertEq(m.proposalWindowSeconds, 300);
        assertEq(m.executionWindowSeconds, 600);
        assertEq(m.cooldownSeconds, 60);
        assertEq(m.targetWeightBps.length, 2);
        assertEq(m.targetWeightBps[0], 6_000);
        assertEq(m.poolLimits.length, 2);
        assertEq(m.poolLimits[0].poolId, PoolId.unwrap(poolA.toId()));
        assertEq(m.poolLimits[0].maxAmount0, 100e18);
        assertEq(m.createdAt, block.timestamp);
        assertEq(m.lastExecutedAt, 0);

        assertTrue(mandates.isVersionCurrent(portfolioId, 1));
        assertEq(uint256(mandates.mandateVersionOf(portfolioId)), 1);
    }

    function test_PoolPermittedReads() public {
        mandates.createMandate(portfolioId, _params());

        assertTrue(mandates.isPoolPermitted(portfolioId, PoolId.unwrap(poolA.toId())));
        assertTrue(mandates.isPoolPermitted(portfolioId, PoolId.unwrap(poolB.toId())));
        assertFalse(mandates.isPoolPermitted(portfolioId, keccak256("unknown-pool")));

        PortfolioTypes.PoolLimit memory limit = mandates.poolLimitOf(portfolioId, PoolId.unwrap(poolA.toId()));
        assertEq(limit.maxAmount0, 100e18);
        assertEq(limit.maxAmount1, 100e18);
        PortfolioTypes.PoolLimit memory none = mandates.poolLimitOf(portfolioId, keccak256("unknown-pool"));
        assertEq(none.poolId, bytes32(0));
    }

    function test_CreateMandateRejectsNonOwner() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert(IPortfolioMandate.Unauthorized.selector);
        mandates.createMandate(portfolioId, _params());
    }

    function test_CreateMandateRejectsUnknownPortfolio() public {
        bytes32 unknown = keccak256("unknown-portfolio");
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.PortfolioNotRegistered.selector, unknown));
        mandates.createMandate(unknown, _params());
    }

    function test_CreateMandateRejectsDuplicate() public {
        mandates.createMandate(portfolioId, _params());
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.MandateAlreadyExists.selector, portfolioId));
        mandates.createMandate(portfolioId, _params());
    }

    function test_CreateMandateRejectsInvalidPositionCaps() public {
        PortfolioTypes.MandateParams memory params = _params();
        params.maxActivePositions = 0;
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.InvalidMaxPositions.selector, 0));
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.maxActivePositions = 5;
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.InvalidMaxPositions.selector, 5));
        mandates.createMandate(portfolioId, params);
    }

    function test_CreateMandateRejectsInvertedOrZeroBudgets() public {
        PortfolioTypes.MandateParams memory params = _params();
        params.maxPortfolioAmount0 = 50e18; // below the per-position cap
        vm.expectRevert(IPortfolioMandate.InvalidBudget.selector);
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.maxAmount1PerPosition = 0;
        vm.expectRevert(IPortfolioMandate.InvalidBudget.selector);
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.maxPortfolioAmount1 = 0;
        vm.expectRevert(IPortfolioMandate.InvalidBudget.selector);
        mandates.createMandate(portfolioId, params);
    }

    function test_CreateMandateRejectsInvalidWeights() public {
        PortfolioTypes.MandateParams memory params = _params();
        params.targetWeightBps[0] = 6_001; // sum is 10,001
        vm.expectRevert(IPortfolioMandate.InvalidWeights.selector);
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.targetWeightBps = new uint16[](1); // targets must cover every slot
        params.targetWeightBps[0] = 10_000;
        vm.expectRevert(IPortfolioMandate.InvalidWeights.selector);
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.maxWeightDeviationBps = 10_001;
        vm.expectRevert(IPortfolioMandate.InvalidWeights.selector);
        mandates.createMandate(portfolioId, params);
    }

    function test_CreateMandateRejectsInvalidWindows() public {
        PortfolioTypes.MandateParams memory params = _params();
        params.proposalWindowSeconds = 0;
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.InvalidWindow.selector, 0));
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.executionWindowSeconds = 31 days;
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.InvalidWindow.selector, 31 days));
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.cooldownSeconds = 31 days;
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.InvalidWindow.selector, 31 days));
        mandates.createMandate(portfolioId, params);
    }

    function test_CreateMandateRejectsUnknownOrDuplicatePools() public {
        PortfolioTypes.MandateParams memory params = _params();
        params.permittedPools[0] = keccak256("unregistered");
        vm.expectRevert(IPortfolioMandate.InvalidPoolSet.selector);
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.permittedPools[1] = params.permittedPools[0];
        vm.expectRevert(IPortfolioMandate.InvalidPoolSet.selector);
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.permittedPools = new bytes32[](0);
        params.poolMaxAmount0 = new uint128[](0);
        params.poolMaxAmount1 = new uint128[](0);
        vm.expectRevert(IPortfolioMandate.InvalidPoolSet.selector);
        mandates.createMandate(portfolioId, params);
    }

    function test_CreateMandateRejectsInvalidPoolCaps() public {
        PortfolioTypes.MandateParams memory params = _params();
        params.poolMaxAmount0 = new uint128[](1);
        vm.expectRevert(IPortfolioMandate.InvalidPoolLimit.selector);
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.poolMaxAmount1[0] = 0;
        vm.expectRevert(IPortfolioMandate.InvalidPoolLimit.selector);
        mandates.createMandate(portfolioId, params);

        params = _params();
        params.poolMaxAmount0[0] = 151e18; // above the portfolio cap
        vm.expectRevert(IPortfolioMandate.InvalidPoolLimit.selector);
        mandates.createMandate(portfolioId, params);
    }

    // ------------------------------------------------------------------ update and lifecycle

    function test_UpdateMandateBumpsVersionAndChangesLimits() public {
        mandates.createMandate(portfolioId, _params());

        PortfolioTypes.MandateParams memory params = _params();
        params.maxPortfolioAmount0 = 200e18;
        params.maxPortfolioAmount1 = 200e18;
        params.poolMaxAmount0[0] = 120e18;
        params.poolMaxAmount1[1] = 80e18;
        mandates.updateMandate(portfolioId, params);

        PortfolioTypes.PortfolioMandate memory m = mandates.mandateOf(portfolioId);
        assertEq(m.version, 2);
        assertEq(m.maxPortfolioAmount0, 200e18);
        assertEq(m.poolLimits[0].maxAmount0, 120e18);
        assertEq(m.poolLimits[1].maxAmount1, 80e18);
        assertTrue(mandates.isVersionCurrent(portfolioId, 2));
        assertFalse(mandates.isVersionCurrent(portfolioId, 1));
    }

    function test_UpdateMandateIsOwnerOnly() public {
        mandates.createMandate(portfolioId, _params());
        vm.prank(address(0xBEEF));
        vm.expectRevert(IPortfolioMandate.Unauthorized.selector);
        mandates.updateMandate(portfolioId, _params());
    }

    function test_UpdateMandateRejectsInvalidParams() public {
        mandates.createMandate(portfolioId, _params());
        PortfolioTypes.MandateParams memory params = _params();
        params.maxPortfolioAmount0 = 1;
        vm.expectRevert(IPortfolioMandate.InvalidBudget.selector);
        mandates.updateMandate(portfolioId, params);
    }

    function test_PauseAndResumeLifecycle() public {
        mandates.createMandate(portfolioId, _params());

        mandates.pauseMandate(portfolioId);
        assertEq(uint8(mandates.mandateOf(portfolioId).status), uint8(PortfolioTypes.Status.Paused));
        assertFalse(mandates.isVersionCurrent(portfolioId, 1));

        vm.expectRevert(IPortfolioMandate.InvalidStatus.selector);
        mandates.pauseMandate(portfolioId);

        mandates.resumeMandate(portfolioId);
        assertEq(uint8(mandates.mandateOf(portfolioId).status), uint8(PortfolioTypes.Status.Active));
        assertTrue(mandates.isVersionCurrent(portfolioId, 1));
    }

    function test_LifecycleIsOwnerOnly() public {
        mandates.createMandate(portfolioId, _params());

        vm.startPrank(address(0xBEEF));
        vm.expectRevert(IPortfolioMandate.Unauthorized.selector);
        mandates.pauseMandate(portfolioId);
        vm.expectRevert(IPortfolioMandate.Unauthorized.selector);
        mandates.resumeMandate(portfolioId);
        vm.expectRevert(IPortfolioMandate.Unauthorized.selector);
        mandates.closeMandate(portfolioId);
        vm.stopPrank();
    }

    function test_CloseIsTerminal() public {
        mandates.createMandate(portfolioId, _params());
        mandates.closeMandate(portfolioId);

        assertEq(uint8(mandates.mandateOf(portfolioId).status), uint8(PortfolioTypes.Status.Closed));
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.MandateAlreadyClosed.selector, portfolioId));
        mandates.closeMandate(portfolioId);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.MandateAlreadyClosed.selector, portfolioId));
        mandates.updateMandate(portfolioId, _params());
        vm.expectRevert(IPortfolioMandate.InvalidStatus.selector);
        mandates.resumeMandate(portfolioId);
    }

    function test_MissingMandateIsRejected() public {
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.MandateNotFound.selector, portfolioId));
        mandates.pauseMandate(portfolioId);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.MandateNotFound.selector, portfolioId));
        mandates.recordExecution(portfolioId);
    }

    function test_RecordExecutionOnlyCoordinator() public {
        mandates.createMandate(portfolioId, _params());

        vm.prank(address(0xBEEF));
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMandate.NotPortfolioCoordinator.selector, address(0xBEEF)));
        mandates.recordExecution(portfolioId);

        vm.warp(block.timestamp + 120);
        vm.prank(coordinator);
        mandates.recordExecution(portfolioId);
        assertEq(mandates.mandateOf(portfolioId).lastExecutedAt, block.timestamp);
    }

    // ------------------------------------------------------------------ plan validation

    function test_ValidatePlanAcceptsWithinBudget() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        (bool ok, bytes4 reason) = mandates.validatePlan(portfolioId, _plan());
        assertTrue(ok, "plan should be valid");
        assertEq(reason, PortfolioPlanReasons.NONE);
    }

    function test_ValidatePlanRejectsStaleMandateVersion() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());
        PortfolioTypes.PortfolioPlan memory plan = _plan();

        PortfolioTypes.MandateParams memory params = _params();
        params.maxKeeperReward = 2e18;
        mandates.updateMandate(portfolioId, params);

        assertEq(_reason(plan), PortfolioPlanReasons.STALE_MANDATE);
    }

    function test_ValidatePlanRejectsStalePortfolioVersion() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());
        PortfolioTypes.PortfolioPlan memory plan = _plan();

        PortfolioTypes.RiskBudget memory budget = vault.riskBudget();
        budget.maxPortfolioAmount0 = 5e20;
        vault.setRiskBudget(budget);

        assertEq(_reason(plan), PortfolioPlanReasons.STALE_PORTFOLIO);
    }

    function test_ValidatePlanRejectsStaleMembership() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());
        PortfolioTypes.PortfolioPlan memory plan = _plan();

        vault.addPositions(_singlePoolRequest(), _deadline());
        assertEq(vault.positionCount(), 3);

        assertEq(_reason(plan), PortfolioPlanReasons.STALE_MEMBERSHIP);
    }

    function test_ValidatePlanRejectsTooManyPositions() public {
        _mintTwo();

        PortfolioTypes.MandateParams memory params = _params();
        params.maxActivePositions = 1;
        params.targetWeightBps = new uint16[](0);
        mandates.createMandate(portfolioId, params);

        assertEq(_reason(_plan(1)), PortfolioPlanReasons.POSITION_COUNT);
    }

    function test_ValidatePlanRejectsPoolNotPermitted() public {
        _mintTwo();

        PortfolioTypes.MandateParams memory params = _params();
        params.permittedPools = new bytes32[](1);
        params.permittedPools[0] = PoolId.unwrap(poolA.toId());
        params.poolMaxAmount0 = new uint128[](1);
        params.poolMaxAmount1 = new uint128[](1);
        params.poolMaxAmount0[0] = 100e18;
        params.poolMaxAmount1[0] = 100e18;
        params.targetWeightBps = new uint16[](0);
        mandates.createMandate(portfolioId, params);

        assertEq(_reason(_plan()), PortfolioPlanReasons.POOL_NOT_PERMITTED);
    }

    function test_ValidatePlanRejectsPositionAboveCap() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        PortfolioTypes.PortfolioPlan memory plan = _plan();
        plan.positions[0].amount0 = 101e18;

        assertEq(_reason(plan), PortfolioPlanReasons.POSITION_ABOVE_CAP);
    }

    function test_ValidatePlanRejectsPoolBudgetExceeded() public {
        _mintTwo();

        PortfolioTypes.MandateParams memory params = _params();
        params.poolMaxAmount0[0] = 50e18;
        mandates.createMandate(portfolioId, params);

        assertEq(_reason(_plan()), PortfolioPlanReasons.POOL_BUDGET_EXCEEDED);
    }

    function test_ValidatePlanRejectsPortfolioBudgetExceeded() public {
        _mintTwo();

        PortfolioTypes.MandateParams memory params = _params();
        params.maxPortfolioAmount0 = 140e18;
        mandates.createMandate(portfolioId, params);

        assertEq(_reason(_plan()), PortfolioPlanReasons.PORTFOLIO_BUDGET_EXCEEDED);
    }

    // ------------------------------------------------------------------ declared amounts

    function test_ValidatePlanAcceptsAmountsAtTheCapitalBound() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        (uint256 bound0, uint256 bound1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);
        assertGt(bound0, 0);
        assertGt(bound1, 0);

        PortfolioTypes.PortfolioPlan memory plan = _plan();
        plan.positions[0].amount0 = uint128(bound0);
        plan.positions[0].amount1 = uint128(bound1);
        plan.positions[1].amount0 = uint128(bound0);
        plan.positions[1].amount1 = uint128(bound1);
        assertEq(_reason(plan), PortfolioPlanReasons.NONE);
    }

    function test_ValidatePlanRejectsAmountOneWeiBelowBound() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        (uint256 bound0,) = PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);
        PortfolioTypes.PortfolioPlan memory plan = _plan();
        plan.positions[0].amount0 = uint128(bound0 - 1);
        assertEq(_reason(plan), PortfolioPlanReasons.UNDER_DECLARED_AMOUNT);
    }

    /// @dev A pool cap set exactly to the capital bound is inclusive: the same declared amounts pass
    ///      at the byte-for-byte bound and fail one wei below the cap.
    function test_PoolBudgetBoundaryAtTheCapitalBound() public {
        _mintTwo();

        (uint256 bound0, uint256 bound1) =
            PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, TICK_LOWER, TICK_UPPER);
        PortfolioTypes.MandateParams memory params = _params();
        params.poolMaxAmount0[0] = uint128(bound0);
        params.poolMaxAmount1[0] = uint128(bound1);
        params.poolMaxAmount0[1] = uint128(bound0);
        params.poolMaxAmount1[1] = uint128(bound1);
        mandates.createMandate(portfolioId, params);

        PortfolioTypes.PortfolioPlan memory plan = _plan();
        for (uint256 i; i < 2; ++i) {
            plan.positions[i].amount0 = uint128(bound0);
            plan.positions[i].amount1 = uint128(bound1);
        }
        assertEq(_reason(plan), PortfolioPlanReasons.NONE);

        params.poolMaxAmount0[1] = uint128(bound0 - 1);
        mandates.updateMandate(portfolioId, params);
        plan.mandateVersion = mandates.mandateVersionOf(portfolioId);
        assertEq(_reason(plan), PortfolioPlanReasons.POOL_BUDGET_EXCEEDED);
    }

    /// @dev The plan's declared amounts fit every budget, but the position's real liquidity does
    ///      not. Without the capital bound this plan would be accepted and could move ~20 tokens
    ///      through a 10-token pool budget.
    function test_ValidatePlanRejectsUnderDeclaredOverAllocation() public {
        PortfolioTypes.MintRequest memory request = _singlePoolRequest();
        request.tickLower[0] = -60_000;
        request.tickUpper[0] = 60_000;
        vault.addPositions(request, _deadline());
        assertEq(vault.positionCount(), 1);

        PortfolioTypes.MandateParams memory params = _params();
        params.maxActivePositions = 1;
        params.targetWeightBps = new uint16[](0);
        params.poolMaxAmount0[0] = 10e18;
        params.poolMaxAmount1[0] = 10e18;
        mandates.createMandate(portfolioId, params);

        (uint256 bound0, uint256 bound1) = PortfolioAllocationLib.positionAmountBounds(LIQUIDITY, -60_000, 60_000);
        assertGt(bound0, 10e18, "real capital exceeds the pool budget");
        assertGt(bound1, 10e18, "real capital exceeds the pool budget");

        PortfolioTypes.PortfolioPlan memory plan = _plan(1);
        plan.positions[0].tickLower = -60_000;
        plan.positions[0].tickUpper = 60_000;
        plan.positions[0].amount0 = 1;
        plan.positions[0].amount1 = 1;

        assertEq(_reason(plan), PortfolioPlanReasons.UNDER_DECLARED_AMOUNT);
    }

    function test_ValidatePlanRejectsRewardAboveCap() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        PortfolioTypes.PortfolioPlan memory plan = _plan();
        plan.requestedReward = 1e18 + 1;

        assertEq(_reason(plan), PortfolioPlanReasons.REWARD_ABOVE_CAP);
    }

    function test_ValidatePlanRejectsInvalidDeadline() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        PortfolioTypes.PortfolioPlan memory plan = _plan();
        plan.deadline = uint64(block.timestamp + 601);
        assertEq(_reason(plan), PortfolioPlanReasons.DEADLINE_INVALID);

        plan.deadline = uint64(block.timestamp - 1);
        assertEq(_reason(plan), PortfolioPlanReasons.DEADLINE_INVALID);
    }

    function test_ValidatePlanRejectsWeightOutOfBand() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        PortfolioTypes.PortfolioPlan memory plan = _plan();
        plan.positions[0].targetWeightBps = 3_000;
        plan.positions[1].targetWeightBps = 7_000;
        assertEq(_reason(plan), PortfolioPlanReasons.WEIGHT_OUT_OF_BOUNDS);
    }

    function test_ValidatePlanRejectsWeightSum() public {
        _mintTwo();

        PortfolioTypes.MandateParams memory params = _params();
        params.targetWeightBps = new uint16[](2);
        params.targetWeightBps[0] = 5_000;
        params.targetWeightBps[1] = 5_000;
        params.maxWeightDeviationBps = 10_000;
        mandates.createMandate(portfolioId, params);

        PortfolioTypes.PortfolioPlan memory plan = _plan();
        plan.positions[0].targetWeightBps = 5_000;
        plan.positions[1].targetWeightBps = 4_000;
        assertEq(_reason(plan), PortfolioPlanReasons.WEIGHT_OUT_OF_BOUNDS);
    }

    function test_ValidatePlanRejectsBadSlotsAndRanges() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        PortfolioTypes.PortfolioPlan memory plan = _plan();
        plan.positions[0].slot = 2;
        assertEq(_reason(plan), PortfolioPlanReasons.SLOT_OUT_OF_RANGE);

        plan = _plan();
        plan.positions[0].slot = 1;
        assertEq(_reason(plan), PortfolioPlanReasons.DUPLICATE_SLOT);

        plan = _plan();
        plan.positions[0].tickLower = TICK_UPPER;
        assertEq(_reason(plan), PortfolioPlanReasons.RANGE_INVALID);
    }

    function test_ValidatePlanRejectsPausedMandate() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());
        mandates.pauseMandate(portfolioId);

        assertEq(_reason(_plan()), PortfolioPlanReasons.PORTFOLIO_INACTIVE);
    }

    function test_ValidatePlanRejectsClosedMandate() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());
        mandates.closeMandate(portfolioId);

        assertEq(_reason(_plan()), PortfolioPlanReasons.PORTFOLIO_INACTIVE);
    }

    // ------------------------------------------------------------------ portfolio isolation

    function test_PortfolioIsolationBetweenOwners() public {
        PortfolioFactory factory = PortfolioFactory(registry.factory());
        address other = address(0xBEEF);
        vm.prank(other);
        (address otherVault, bytes32 otherId) = factory.createPortfolio(keccak256("other-mandate"));

        mandates.createMandate(portfolioId, _params());
        vm.prank(other);
        mandates.createMandate(otherId, _params());

        // The two mandates are distinct records.
        assertEq(mandates.mandateOf(portfolioId).vault, address(vault));
        assertEq(mandates.mandateOf(otherId).vault, otherVault);
        assertEq(mandates.mandateOf(otherId).owner, other);

        // Neither LP can drive the other's mandate.
        vm.prank(other);
        vm.expectRevert(IPortfolioMandate.Unauthorized.selector);
        mandates.updateMandate(portfolioId, _params());
        vm.expectRevert(IPortfolioMandate.Unauthorized.selector);
        mandates.pauseMandate(otherId);
        vm.prank(address(0xCAFE));
        vm.expectRevert(IPortfolioMandate.Unauthorized.selector);
        mandates.createMandate(otherId, _params());

        // Version namespaces do not overlap: other's version 1 is current only for other.
        assertTrue(mandates.isVersionCurrent(otherId, 1));
        assertTrue(mandates.isVersionCurrent(portfolioId, 1));
        mandates.updateMandate(portfolioId, _params());
        assertFalse(mandates.isVersionCurrent(portfolioId, 1));
        assertTrue(mandates.isVersionCurrent(otherId, 1));
    }

    function test_PortfolioIsolationBetweenPlans() public {
        _mintTwo();
        mandates.createMandate(portfolioId, _params());

        PortfolioFactory factory = PortfolioFactory(registry.factory());
        vm.prank(address(0xBEEF));
        (address otherVault, bytes32 otherId) = factory.createPortfolio(keccak256("other-mandate"));
        vm.prank(address(0xBEEF));
        mandates.createMandate(otherId, _params());

        // A plan stamped with this portfolio's membership is meaningless for the empty portfolio.
        // The two mandates share version 1, so the membership hash is the differing binding.
        PortfolioTypes.PortfolioPlan memory plan = _plan();
        (bool ok, bytes4 reason) = mandates.validatePlan(otherId, plan);
        assertFalse(ok);
        assertEq(reason, PortfolioPlanReasons.STALE_MEMBERSHIP);
        assertEq(PortfolioVault(otherVault).positionCount(), 0);
    }

    // ------------------------------------------------------------------ helpers

    function _reason(PortfolioTypes.PortfolioPlan memory plan) private view returns (bytes4) {
        (bool ok, bytes4 reason) = mandates.validatePlan(portfolioId, plan);
        return ok ? bytes4(0) : reason;
    }

    function _mintTwo() private {
        vault.addPositions(_twoPoolRequest(), _deadline());
        assertEq(vault.positionCount(), 2);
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
        p.cooldownSeconds = 60;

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

    function _plan() private view returns (PortfolioTypes.PortfolioPlan memory plan) {
        return _plan(2);
    }

    /// @dev Builds a complete plan for the first `count` slots with weights 60/40 and amounts that
    ///      fit the default mandate (90 + 60 = 150 token units per currency).
    function _plan(uint256 count) private view returns (PortfolioTypes.PortfolioPlan memory plan) {
        plan.mandateVersion = mandates.mandateVersionOf(portfolioId);
        plan.portfolioVersion = vault.version();
        plan.membershipVersion = vault.membershipVersion();
        plan.membershipHash = vault.membershipHash();
        plan.requestedReward = 1e17;
        plan.deadline = _deadline();
        plan.positions = new PortfolioTypes.PositionPlan[](count);
        for (uint256 i; i < count; ++i) {
            plan.positions[i] = PortfolioTypes.PositionPlan({
                slot: uint8(i),
                tickLower: TICK_LOWER,
                tickUpper: TICK_UPPER,
                maxTickDrift: 0,
                targetWeightBps: i == 0 ? 6_000 : 4_000,
                amount0: i == 0 ? 90e18 : 60e18,
                amount1: i == 0 ? 90e18 : 60e18
            });
        }
    }

    function _deadline() private view returns (uint64) {
        return uint64(block.timestamp + 60);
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
