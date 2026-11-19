// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {KeeperRegistry} from "../src/KeeperRegistry.sol";
import {IKeeperRegistry} from "../src/interfaces/IKeeperRegistry.sol";

contract KeeperRegistryTest is Test {
    event KeeperRegistered(address indexed keeper, uint256 stake);
    event KeeperStakeChanged(address indexed keeper, uint256 newStake);
    event UnstakeRequested(address indexed keeper, uint256 amount, uint64 unlockAt);
    event StakeWithdrawn(address indexed keeper, uint256 amount);
    event BondLocked(address indexed keeper, uint256 amount, uint256 lockedStake);
    event BondReleased(address indexed keeper, uint256 amount, uint256 lockedStake);
    event KeeperExecutionRecorded(address indexed keeper, uint256 reward, uint32 successfulExecutions);
    event KeeperCommitmentExpired(address indexed keeper, uint256 indexed roundId, uint256 slashedAmount);

    uint256 constant MIN_STAKE = 1_000e18;
    uint32 constant COOLDOWN = 1 days;
    uint16 constant PENALTY_BPS = 1_000; // 10% of locked bond

    MockERC20 stakeToken;
    KeeperRegistry registry;

    address keeper = address(0xA11CE);
    address otherKeeper = address(0xB0B);
    address operator = address(0x0FE4A);
    address penaltyRecipient = address(0xD00D);
    address admin = address(this);

    function setUp() public {
        stakeToken = new MockERC20("Stake Token", "STK", 18);
        registry = new KeeperRegistry(address(stakeToken), MIN_STAKE, COOLDOWN, PENALTY_BPS, penaltyRecipient);
        registry.setOperator(operator, true);

        stakeToken.mint(keeper, 10_000e18);
        stakeToken.mint(otherKeeper, 10_000e18);
        vm.prank(keeper);
        stakeToken.approve(address(registry), type(uint256).max);
        vm.prank(otherKeeper);
        stakeToken.approve(address(registry), type(uint256).max);
    }

    // ------------------------------------------------------------------ helpers

    function _register(address who, uint256 amount) internal {
        vm.prank(who);
        registry.register(amount);
    }

    function _registerDefault(address who) internal {
        _register(who, MIN_STAKE);
    }

    function _lock(address who, uint256 amount) internal {
        vm.prank(operator);
        registry.lockBond(who, amount);
    }

    // ------------------------------------------------------------------ registration

    function test_RegisterStoresStakeAndEmitsEvents() public {
        vm.expectEmit(true, false, false, true);
        emit KeeperRegistered(keeper, MIN_STAKE);
        vm.expectEmit(true, false, false, true);
        emit KeeperStakeChanged(keeper, MIN_STAKE);
        _registerDefault(keeper);

        IKeeperRegistry.Keeper memory record = registry.getKeeper(keeper);
        assertEq(uint256(record.status), uint256(IKeeperRegistry.KeeperStatus.Active), "status");
        assertEq(record.availableStake, MIN_STAKE, "available");
        assertEq(record.lockedStake, 0, "locked");
        assertEq(record.pendingUnstake, 0, "pending");
        assertEq(record.registeredAt, uint64(block.timestamp), "registeredAt");
        assertEq(record.lastActivityAt, uint64(block.timestamp), "lastActivity");
        assertEq(uint256(record.successfulExecutions), 0, "executions");
        assertEq(uint256(record.expiredCommitments), 0, "expiries");
        assertEq(record.totalRewardsEarned, 0, "rewards");

        assertEq(stakeToken.balanceOf(keeper), 10_000e18 - MIN_STAKE, "keeper balance");
        assertEq(stakeToken.balanceOf(address(registry)), MIN_STAKE, "registry balance");
        assertEq(registry.totalStaked(), MIN_STAKE, "totalStaked");
        assertEq(registry.bondableStake(keeper), MIN_STAKE, "bondable");
        assertTrue(registry.isEligible(keeper), "eligible");
    }

    function test_RegisterBelowMinimumReverts() public {
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.InsufficientStake.selector);
        registry.register(MIN_STAKE - 1);
    }

    function test_RegisterTwiceReverts() public {
        _registerDefault(keeper);
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.AlreadyRegistered.selector);
        registry.register(MIN_STAKE);
    }

    function test_RegisterWithZeroReverts() public {
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.InsufficientStake.selector);
        registry.register(0);
    }

    function test_RegistrationIsPermissionless() public {
        address stranger = address(0xF00D);
        stakeToken.mint(stranger, MIN_STAKE);
        vm.startPrank(stranger);
        stakeToken.approve(address(registry), type(uint256).max);
        registry.register(MIN_STAKE);
        vm.stopPrank();

        assertTrue(registry.isEligible(stranger), "eligible");
        assertEq(stakeToken.balanceOf(address(registry)), MIN_STAKE);
    }

    // ------------------------------------------------------------------ staking

    function test_AddStakeIncreasesAvailableStake() public {
        _registerDefault(keeper);
        vm.expectEmit(true, false, false, true);
        emit KeeperStakeChanged(keeper, MIN_STAKE + 500e18);

        vm.prank(keeper);
        registry.addStake(500e18);

        assertEq(registry.getKeeper(keeper).availableStake, MIN_STAKE + 500e18, "available");
        assertEq(registry.totalStaked(), MIN_STAKE + 500e18, "totalStaked");
    }

    function test_AddStakeRequiresRegistration() public {
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.NotRegistered.selector);
        registry.addStake(1e18);
    }

    function test_AddStakeRejectsZero() public {
        _registerDefault(keeper);
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.ZeroAmount.selector);
        registry.addStake(0);
    }

    // ------------------------------------------------------------------ locking

    function test_LockMovesAvailableToLocked() public {
        _registerDefault(keeper);
        vm.expectEmit(true, false, false, true);
        emit BondLocked(keeper, 400e18, 400e18);

        _lock(keeper, 400e18);

        IKeeperRegistry.Keeper memory record = registry.getKeeper(keeper);
        assertEq(record.availableStake, 600e18, "available");
        assertEq(record.lockedStake, 400e18, "locked");
        assertEq(registry.bondableStake(keeper), MIN_STAKE, "bondable unchanged");
    }

    function test_LockRequiresOperator() public {
        _registerDefault(keeper);

        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.lockBond(keeper, 1);

        vm.prank(admin);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.lockBond(keeper, 1);
    }

    function test_LockAboveAvailableReverts() public {
        _registerDefault(keeper);
        vm.prank(operator);
        vm.expectRevert(KeeperRegistry.InsufficientAvailableStake.selector);
        registry.lockBond(keeper, MIN_STAKE + 1);
    }

    function test_LockUnregisteredKeeperReverts() public {
        vm.prank(operator);
        vm.expectRevert(KeeperRegistry.NotRegistered.selector);
        registry.lockBond(keeper, 1);
    }

    function test_ReleaseReturnsLockedToAvailable() public {
        _registerDefault(keeper);
        _lock(keeper, 400e18);

        vm.expectEmit(true, false, false, true);
        emit BondReleased(keeper, 150e18, 250e18);
        vm.prank(operator);
        registry.releaseBond(keeper, 150e18);

        IKeeperRegistry.Keeper memory record = registry.getKeeper(keeper);
        assertEq(record.lockedStake, 250e18, "locked");
        assertEq(record.availableStake, 750e18, "available");
    }

    function test_ReleaseAboveLockedReverts() public {
        _registerDefault(keeper);
        _lock(keeper, 100e18);
        vm.prank(operator);
        vm.expectRevert(KeeperRegistry.InsufficientLockedStake.selector);
        registry.releaseBond(keeper, 101e18);
    }

    // ------------------------------------------------------------------ unstaking and withdrawal

    function test_UnstakeRequiresCooldownBeforeWithdrawal() public {
        _registerDefault(keeper);
        vm.prank(keeper);
        registry.requestUnstake(300e18);

        IKeeperRegistry.Keeper memory record = registry.getKeeper(keeper);
        assertEq(record.availableStake, 700e18, "available reduced");
        assertEq(record.pendingUnstake, 300e18, "pending");
        assertEq(record.unstakeUnlockAt, uint64(block.timestamp) + COOLDOWN, "unlock");

        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(KeeperRegistry.UnstakeCooldownActive.selector, uint64(block.timestamp) + COOLDOWN)
        );
        registry.withdrawUnstaked();

        vm.warp(block.timestamp + COOLDOWN);
        uint256 balanceBefore = stakeToken.balanceOf(keeper);

        vm.expectEmit(true, false, false, true);
        emit StakeWithdrawn(keeper, 300e18);
        vm.prank(keeper);
        registry.withdrawUnstaked();

        assertEq(stakeToken.balanceOf(keeper), balanceBefore + 300e18, "keeper paid");
        assertEq(registry.getKeeper(keeper).pendingUnstake, 0, "pending cleared");
        assertEq(registry.totalStaked(), 700e18, "totalStaked");
    }

    function test_LockedStakeCannotBeUnstaked() public {
        _registerDefault(keeper);
        _lock(keeper, 400e18);

        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.InsufficientAvailableStake.selector);
        registry.requestUnstake(601e18);

        // Unstaking the full available balance leaves the locked bond untouched in custody.
        vm.prank(keeper);
        registry.requestUnstake(600e18);
        assertEq(registry.getKeeper(keeper).lockedStake, 400e18, "locked intact");

        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(keeper);
        registry.withdrawUnstaked();

        assertEq(stakeToken.balanceOf(address(registry)), 400e18, "only the bond remains");
        assertEq(registry.totalStaked(), 400e18, "totalStaked");
    }

    function test_WithdrawWithoutRequestReverts() public {
        _registerDefault(keeper);
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.NoPendingUnstake.selector);
        registry.withdrawUnstaked();
    }

    function test_RequestUnstakeRejectsZeroAndUnregistered() public {
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.NotRegistered.selector);
        registry.requestUnstake(1);

        _registerDefault(keeper);
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.ZeroAmount.selector);
        registry.requestUnstake(0);
    }

    function test_NewUnstakeRequestRestartsCooldown() public {
        _registerDefault(keeper);
        vm.prank(keeper);
        registry.requestUnstake(200e18);
        uint64 firstUnlock = registry.getKeeper(keeper).unstakeUnlockAt;

        vm.warp(block.timestamp + 12 hours);
        vm.prank(keeper);
        registry.requestUnstake(100e18);

        IKeeperRegistry.Keeper memory record = registry.getKeeper(keeper);
        assertEq(record.pendingUnstake, 300e18, "accumulated");
        assertTrue(record.unstakeUnlockAt > firstUnlock, "cooldown restarted");

        vm.warp(uint256(firstUnlock));
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(KeeperRegistry.UnstakeCooldownActive.selector, record.unstakeUnlockAt));
        registry.withdrawUnstaked();
    }

    function test_CannotWithdrawTwice() public {
        _registerDefault(keeper);
        vm.prank(keeper);
        registry.requestUnstake(100e18);
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(keeper);
        registry.withdrawUnstaked();

        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.NoPendingUnstake.selector);
        registry.withdrawUnstaked();
    }

    // ------------------------------------------------------------------ reputation counters

    function test_RecordExecutionByOperator() public {
        _registerDefault(keeper);
        vm.expectEmit(true, false, false, true);
        emit KeeperExecutionRecorded(keeper, 2e18, 1);

        vm.prank(operator);
        registry.recordExecution(keeper, 2e18);

        IKeeperRegistry.Keeper memory record = registry.getKeeper(keeper);
        assertEq(uint256(record.successfulExecutions), 1, "executions");
        assertEq(record.totalRewardsEarned, 2e18, "rewards");
        assertEq(record.lastActivityAt, uint64(block.timestamp), "activity");

        vm.prank(operator);
        registry.recordExecution(keeper, 3e18);
        assertEq(uint256(registry.getKeeper(keeper).successfulExecutions), 2, "executions 2");
        assertEq(registry.getKeeper(keeper).totalRewardsEarned, 5e18, "rewards 2");
    }

    function test_KeeperCannotEditOwnReputation() public {
        _registerDefault(keeper);

        vm.startPrank(keeper);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.recordExecution(keeper, 1e18);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.recordExpiry(keeper, 1);
        vm.stopPrank();

        IKeeperRegistry.Keeper memory record = registry.getKeeper(keeper);
        assertEq(uint256(record.successfulExecutions), 0);
        assertEq(uint256(record.expiredCommitments), 0);
        assertEq(record.totalRewardsEarned, 0);
    }

    function test_AdminWithoutOperatorRoleCannotEditReputation() public {
        _registerDefault(keeper);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.recordExecution(keeper, 1e18);
    }

    function test_RecordExecutionRequiresRegisteredKeeper() public {
        vm.prank(operator);
        vm.expectRevert(KeeperRegistry.NotRegistered.selector);
        registry.recordExecution(keeper, 1e18);
    }

    // ------------------------------------------------------------------ objective expiry penalty

    function test_RecordExpiryPenalisesLockedBondOnly() public {
        _registerDefault(keeper);
        _lock(keeper, 500e18);

        vm.expectEmit(true, true, false, true);
        emit KeeperCommitmentExpired(keeper, 7, 50e18);
        vm.prank(operator);
        registry.recordExpiry(keeper, 7);

        IKeeperRegistry.Keeper memory record = registry.getKeeper(keeper);
        assertEq(uint256(record.expiredCommitments), 1, "expiries");
        assertEq(record.lockedStake, 450e18, "penalty taken from locked");
        assertEq(record.availableStake, 500e18, "available untouched");
        assertEq(stakeToken.balanceOf(penaltyRecipient), 50e18, "penalty recipient");
        assertEq(registry.totalStaked(), MIN_STAKE - 50e18, "totalStaked");
    }

    function test_RecordExpiryWithoutLockedBondTakesNothing() public {
        _registerDefault(keeper);

        vm.expectEmit(true, true, false, true);
        emit KeeperCommitmentExpired(keeper, 8, 0);
        vm.prank(operator);
        registry.recordExpiry(keeper, 8);

        assertEq(registry.getKeeper(keeper).availableStake, MIN_STAKE, "stake intact");
        assertEq(stakeToken.balanceOf(penaltyRecipient), 0, "no penalty");
        assertEq(uint256(registry.getKeeper(keeper).expiredCommitments), 1);
    }

    function test_RecordExpiryRequiresOperator() public {
        _registerDefault(keeper);
        vm.prank(keeper);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.recordExpiry(keeper, 1);
    }

    function test_PenaltyCannotExceedLockedBondOrCap() public {
        _registerDefault(keeper);
        _lock(keeper, 100e18);

        // 10% of 100e18, never more than what was committed.
        vm.prank(operator);
        registry.recordExpiry(keeper, 1);
        assertEq(registry.getKeeper(keeper).lockedStake, 90e18);

        vm.prank(operator);
        registry.recordExpiry(keeper, 2);
        assertEq(registry.getKeeper(keeper).lockedStake, 81e18);
        assertLe(registry.getKeeper(keeper).lockedStake, 100e18);

        // The configured cap itself is bounded.
        vm.expectRevert(KeeperRegistry.InvalidConfiguration.selector);
        registry.setExpiryPenaltyBps(6_000);
    }

    // ------------------------------------------------------------------ status and eligibility

    function test_EligibilityFollowsStakeAndStatus() public {
        _registerDefault(keeper);
        assertTrue(registry.isEligible(keeper), "eligible");

        registry.setJailed(keeper, true);
        assertFalse(registry.isEligible(keeper), "jailed");
        assertEq(uint256(registry.getKeeper(keeper).status), uint256(IKeeperRegistry.KeeperStatus.Jailed));

        registry.setJailed(keeper, false);
        assertTrue(registry.isEligible(keeper), "unjailed");

        // Locked stake still counts, pending unstake does not.
        _lock(keeper, 400e18);
        assertTrue(registry.isEligible(keeper), "locked counts");

        vm.prank(keeper);
        registry.requestUnstake(600e18);
        assertFalse(registry.isEligible(keeper), "pending unstake excluded from eligibility");
    }

    function test_MinStakeChangeAffectsEligibility() public {
        _registerDefault(keeper);
        registry.setMinStake(MIN_STAKE * 2);
        assertFalse(registry.isEligible(keeper), "under-collateralised");

        vm.prank(keeper);
        registry.addStake(MIN_STAKE);
        assertTrue(registry.isEligible(keeper), "topped up");
    }

    function test_SuccessRateIsObjective() public {
        _registerDefault(keeper);
        assertEq(uint256(registry.successRateBps(keeper)), 0, "no history");

        vm.startPrank(operator);
        registry.recordExecution(keeper, 1e18);
        registry.recordExecution(keeper, 1e18);
        registry.recordExpiry(keeper, 1);
        vm.stopPrank();

        assertEq(uint256(registry.successRateBps(keeper)), 6_666, "2 of 3");
    }

    function test_UnknownKeeperHasNoStatus() public view {
        assertEq(uint256(registry.getKeeper(address(0xDEAD)).status), uint256(IKeeperRegistry.KeeperStatus.None));
        assertFalse(registry.isEligible(address(0xDEAD)));
        assertEq(registry.bondableStake(address(0xDEAD)), 0);
    }

    // ------------------------------------------------------------------ administration

    function test_AdminSettersAreGuarded() public {
        vm.startPrank(keeper);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.setMinStake(1);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.setUnstakeCooldown(1);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.setExpiryPenaltyBps(1);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.setPenaltyRecipient(address(0xBEEF));
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.setOperator(address(0xBEEF), true);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.setJailed(keeper, true);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.setAdmin(address(0xBEEF));
        vm.stopPrank();
    }

    function test_OperatorRoleCanBeRevoked() public {
        _registerDefault(keeper);
        registry.setOperator(operator, false);

        vm.prank(operator);
        vm.expectRevert(KeeperRegistry.Unauthorized.selector);
        registry.recordExecution(keeper, 1e18);
    }

    function test_ConstructorValidatesConfiguration() public {
        vm.expectRevert(KeeperRegistry.InvalidConfiguration.selector);
        new KeeperRegistry(address(0), MIN_STAKE, COOLDOWN, PENALTY_BPS, penaltyRecipient);

        vm.expectRevert(KeeperRegistry.InvalidConfiguration.selector);
        new KeeperRegistry(address(stakeToken), 0, COOLDOWN, PENALTY_BPS, penaltyRecipient);

        vm.expectRevert(KeeperRegistry.InvalidConfiguration.selector);
        new KeeperRegistry(address(stakeToken), MIN_STAKE, COOLDOWN, PENALTY_BPS, address(0));

        vm.expectRevert(KeeperRegistry.InvalidConfiguration.selector);
        new KeeperRegistry(address(stakeToken), MIN_STAKE, COOLDOWN, 5_001, penaltyRecipient);
    }
}
