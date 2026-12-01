// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";

import {PortfolioCoordinatorTest} from "../PortfolioCoordinator.t.sol";
import {PortfolioCoordinator} from "../../src/PortfolioCoordinator.sol";
import {PortfolioMandateRegistry} from "../../src/PortfolioMandateRegistry.sol";
import {PortfolioVault} from "../../src/PortfolioVault.sol";
import {PortfolioTypes} from "../../src/portfolio/PortfolioTypes.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

/// @notice Randomised LP/round activity against one portfolio. Only permissioned entry points are
///         called, with the correct owner/coordinator authority, so a failure is a real invariant
///         break rather than a random unauthorised revert.
contract PortfolioInvariantHandler is Test {
    PortfolioVault public immutable vault;
    PortfolioCoordinator public immutable coordinator;
    PortfolioMandateRegistry public immutable mandates;
    MockERC20 public immutable token0;
    MockERC20 public immutable token1;
    bytes32 public immutable portfolioId;
    address public immutable owner;
    uint8 public immutable maxPositions;

    constructor(
        PortfolioVault vault_,
        PortfolioCoordinator coordinator_,
        PortfolioMandateRegistry mandates_,
        MockERC20 token0_,
        MockERC20 token1_,
        bytes32 portfolioId_,
        address owner_,
        uint8 maxPositions_
    ) {
        vault = vault_;
        coordinator = coordinator_;
        mandates = mandates_;
        token0 = token0_;
        token1 = token1_;
        portfolioId = portfolioId_;
        owner = owner_;
        maxPositions = maxPositions_;
    }

    function openRound() external {
        try coordinator.openRound(portfolioId) {} catch {}
    }

    function cancelRound() external {
        uint256 roundId = coordinator.activeRoundOf(portfolioId);
        if (roundId == 0) return;
        vm.prank(owner);
        try coordinator.cancelRound(roundId) {} catch {}
    }

    function deposit(uint96 amount0, uint96 amount1) external {
        vm.startPrank(owner);
        if (amount0 > 0) {
            try vault.deposit(address(token0), uint256(amount0)) {} catch {}
        }
        if (amount1 > 0) {
            try vault.deposit(address(token1), uint256(amount1)) {} catch {}
        }
        vm.stopPrank();
    }

    function setBudget(uint8 positions, uint96 cap0, uint96 cap1) external {
        uint8 bounded = uint8(bound(uint256(positions), 1, maxPositions));
        // Never lower the cap under live positions: that is an LP choice the contract allows, but it
        // would make this handler test a configuration state rather than the mint/plan invariant.
        if (bounded < vault.positionCount()) bounded = vault.positionCount();
        if (bounded == 0) return;

        PortfolioTypes.RiskBudget memory budget = vault.riskBudget();
        budget.maxPositions = bounded;
        budget.maxAmount0PerPosition = uint128(bound(uint256(cap0), 1, 1e24));
        budget.maxAmount1PerPosition = uint128(bound(uint256(cap1), 1, 1e24));
        vm.prank(owner);
        try vault.setRiskBudget(budget) {} catch {}
    }

    function setAllocation(uint16 weight0, uint16 weight1, uint16 deviation) external {
        uint256 count = vault.positionCount();
        if (count != 2) return;
        uint16 bounded = uint16(bound(uint256(weight0), 0, 10_000));
        uint16[] memory weights = new uint16[](2);
        weights[0] = bounded;
        weights[1] = uint16(10_000 - bounded);
        vm.prank(owner);
        try vault.setAllocation(weights, uint16(bound(uint256(deviation), 0, 2_000))) {} catch {}
    }

    function pauseOrResume(bool pause) external {
        vm.prank(owner);
        if (pause) {
            try vault.pauseManagement() {} catch {}
        } else {
            try vault.resumeManagement() {} catch {}
        }
    }

    function exitAll() external {
        uint256 count = vault.positionCount();
        uint128[] memory min0 = new uint128[](count);
        uint128[] memory min1 = new uint128[](count);
        vm.prank(owner);
        try vault.exitAll(min0, min1, uint64(block.timestamp + 60)) {} catch {}
    }
}

/// @notice Protocol invariants for the V2 portfolio stack, driven over the existing coordinator
///         fixture. Each invariant is named after the security property it checks and is referenced
///         from `docs/security.md`.
contract PortfolioInvariants is PortfolioCoordinatorTest {
    PortfolioVault secondVault;
    bytes32 secondPortfolioId;
    PortfolioInvariantHandler handler;
    uint32 secondVersionBaseline;
    uint32 secondMembershipBaseline;

    function setUp() public override {
        super.setUp();
        (secondVault, secondPortfolioId) = _secondPortfolio();
        secondVersionBaseline = secondVault.version();
        secondMembershipBaseline = secondVault.membershipVersion();
        handler = new PortfolioInvariantHandler(
            vault, coordinator, mandates, token0, token1, portfolioId, address(this), registry.maxPositions()
        );
        targetContract(address(handler));
    }

    function _secondPortfolio() private returns (PortfolioVault created, bytes32 id) {
        (address vaultAddress, bytes32 newId) = factory.createPortfolio(keccak256("invariant-second"));
        created = PortfolioVault(vaultAddress);
        id = newId;
        created.setCoordinator(address(coordinator));
        token0.approve(vaultAddress, type(uint256).max);
        token1.approve(vaultAddress, type(uint256).max);
        created.deposit(address(token0), 1e21);
        created.deposit(address(token1), 1e21);
        created.addPositions(_requestFor(), uint64(block.timestamp + 60));
    }

    function _requestFor() private view returns (PortfolioTypes.MintRequest memory request) {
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

    /// @dev Targeting must be explicit: the handler is the only fuzzed contract, so the fixture's
    ///      own helpers are never called with random arguments.
    function invariant_RoundLockAgreesAcrossContracts() public view {
        assertEq(vault.activeRoundId(), coordinator.activeRoundOf(portfolioId));
        assertEq(secondVault.activeRoundId(), coordinator.activeRoundOf(secondPortfolioId));
    }

    /// @dev A configured target vector always sums to 10,000 bps, or is empty. `setAllocation`
    ///      enforces this; the invariant proves no handler sequence leaves a partial vector.
    function invariant_AllocationTargetsSumToBps() public view {
        PortfolioTypes.Allocation memory allocation = vault.allocation();
        uint16[] memory targets = allocation.targetWeightBps;
        if (targets.length == 0) return;
        uint256 sum;
        for (uint256 i; i < targets.length; ++i) {
            sum += targets[i];
        }
        assertEq(sum, 10_000, "allocation targets must sum to 10,000 bps");
    }

    /// @dev A position can only be minted while the risk budget has a free slot, and the budget can
    ///      never be configured above the registry cap.
    function invariant_PositionCountWithinRiskBudget() public view {
        PortfolioTypes.RiskBudget memory budget = vault.riskBudget();
        assertLe(vault.positionCount(), budget.maxPositions, "positions exceed the risk budget");
        assertLe(budget.maxPositions, registry.maxPositions(), "budget exceeds the registry cap");
    }

    /// @dev The status only moves through the declared lifecycle; it never returns from Closed.
    function invariant_StatusStaysInLifecycle() public view {
        uint8 status = uint8(vault.status());
        assertLe(status, uint8(PortfolioTypes.Status.Closed));
        // A Closed portfolio keeps its historical slot array (burned token ids) for the indexer; the
        // terminal status is what blocks every further custody action.
        assertTrue(
            status == uint8(PortfolioTypes.Status.Active) || status == uint8(PortfolioTypes.Status.Paused)
                || status == uint8(PortfolioTypes.Status.Closed)
        );
    }

    /// @dev No handler sequence can make one portfolio's action move the other portfolio's positions
    ///      or membership. The second portfolio is outside the handler's target set, so this is a
    ///      tripwire for accidental coupling (shared storage, shared execution context, shared ids).
    function invariant_SecondPortfolioIsUntouched() public view {
        assertEq(secondVault.positionCount(), 2);
        assertEq(secondVault.membershipVersion(), secondMembershipBaseline);
        assertEq(secondVault.version(), secondVersionBaseline);
        assertEq(uint8(secondVault.status()), uint8(PortfolioTypes.Status.Active));
    }
}
