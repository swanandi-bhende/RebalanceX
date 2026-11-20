// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";

import {RebalanceXVaultHarness} from "./PositionVault.t.sol";
import {PositionVault} from "../src/PositionVault.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {IPositionVault} from "../src/interfaces/IPositionVault.sol";
import {IMandateRegistry} from "../src/interfaces/IMandateRegistry.sol";

/// @notice Mandate lifecycle, access control and constraint enforcement against a real vault.
contract MandateRegistryTest is RebalanceXVaultHarness {
    event MandateCreated(bytes32 indexed mandateId, address indexed owner, address vault, bytes32 poolId);
    event MandateUpdated(bytes32 indexed mandateId, uint32 version);

    MandateRegistry registry;

    function setUp() public override {
        super.setUp();
        registry = new MandateRegistry(address(factory));
        assertEq(_createMandate(address(vault), _defaultParams()), mandateId, "mandate id bound to vault");
    }

    // ------------------------------------------------------------------ helpers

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

    function _createMandate(address targetVault, IMandateRegistry.MandateParams memory params)
        internal
        returns (bytes32 id)
    {
        vm.prank(lp);
        id = registry.createMandate(targetVault, params);
    }

    function _newVault(string memory seed) internal returns (PositionVault created) {
        created = _createVault(lp, keccak256(bytes(seed)));
    }

    function _expectInvalidParams(string memory seed, IMandateRegistry.MandateParams memory params) internal {
        PositionVault fresh = _newVault(seed);
        vm.prank(lp);
        vm.expectRevert(MandateRegistry.InvalidMandate.selector);
        registry.createMandate(address(fresh), params);
    }

    function _mockActiveExecution() internal {
        vm.mockCall(
            address(vault),
            abi.encodeWithSelector(IPositionVault.activeExecutionId.selector),
            abi.encode(bytes32(uint256(1)))
        );
    }

    // ------------------------------------------------------------------ creation

    function test_CreateMandateStoresEveryField() public view {
        IMandateRegistry.Mandate memory mandate = registry.getMandate(mandateId);

        assertEq(mandate.mandateId, mandateId, "mandateId");
        assertEq(mandate.owner, lp, "owner");
        assertEq(mandate.vault, address(vault), "vault");
        assertEq(mandate.poolId, bytes32(keccak256(abi.encode(key))), "poolId");
        assertEq(mandate.tickSpacing, key.tickSpacing, "tickSpacing");
        assertEq(uint256(mandate.targetWidth), 1200, "targetWidth");
        assertEq(uint256(mandate.minWidth), 600, "minWidth");
        assertEq(uint256(mandate.maxWidth), 2400, "maxWidth");
        assertEq(uint256(mandate.maxCenterDeviation), 300, "maxCenterDeviation");
        assertEq(uint256(mandate.triggerBufferTicks), 120, "triggerBufferTicks");
        assertEq(uint256(mandate.maxTickDrift), 60, "maxTickDrift");
        assertEq(uint256(mandate.maxSlippageBps), 100, "maxSlippageBps");
        assertEq(uint256(mandate.maxAmount0), DEPOSIT, "maxAmount0");
        assertEq(uint256(mandate.maxAmount1), DEPOSIT, "maxAmount1");
        assertEq(mandate.maxKeeperReward, 1e18, "maxKeeperReward");
        assertEq(uint256(mandate.cooldownSeconds), 300, "cooldownSeconds");
        assertEq(uint256(mandate.proposalWindowSeconds), 600, "proposalWindowSeconds");
        assertEq(uint256(mandate.version), 1, "version");
        assertEq(uint256(mandate.status), uint256(IMandateRegistry.MandateStatus.Active), "status");
        assertEq(mandate.createdAt, uint64(block.timestamp), "createdAt");
        assertEq(mandate.lastExecutedAt, 0, "lastExecutedAt");
    }

    function test_CreateMandateIsBoundToVaultIdentity() public {
        assertEq(mandateId, vault.mandateId(), "id is the vault's mandate id");
        assertEq(registry.mandateForVault(address(vault)), mandateId, "vault index");
        assertEq(registry.getMandate(mandateId).owner, vault.owner(), "owner copied from vault");
    }

    function test_CreateMandateEmitsMandateCreated() public {
        PositionVault fresh = _newVault("event");
        bytes32 expectedId = fresh.mandateId();

        vm.expectEmit(true, true, false, true);
        emit MandateCreated(expectedId, lp, address(fresh), bytes32(keccak256(abi.encode(key))));
        _createMandate(address(fresh), _defaultParams());
    }

    function test_CreateMandateRejectsNonOwner() public {
        PositionVault fresh = _newVault("non-owner");
        vm.prank(keeper);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.createMandate(address(fresh), _defaultParams());

        vm.prank(coordinator);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.createMandate(address(fresh), _defaultParams());

        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.createMandate(address(fresh), _defaultParams());
    }

    function test_CreateMandateRejectsUnregisteredVault() public {
        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.InvalidVault.selector, address(0xBEEF)));
        registry.createMandate(address(0xBEEF), _defaultParams());

        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.InvalidVault.selector, address(0)));
        registry.createMandate(address(0), _defaultParams());
    }

    function test_CreateMandateRejectsSecondMandateForVault() public {
        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateAlreadyExists.selector, mandateId));
        registry.createMandate(address(vault), _defaultParams());
    }

    function test_CreateMandateRejectsInvalidWidths() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();

        params.minWidth = 0;
        _expectInvalidParams("min-zero", params);
        params = _defaultParams();
        params.maxWidth = 0;
        _expectInvalidParams("max-zero", params);
        params = _defaultParams();
        params.minWidth = 2000;
        params.maxWidth = 1000;
        _expectInvalidParams("min-above-max", params);
        params = _defaultParams();
        params.targetWidth = 500;
        _expectInvalidParams("target-below-min", params);
        params = _defaultParams();
        params.targetWidth = 5000;
        _expectInvalidParams("target-above-max", params);
        params = _defaultParams();
        params.maxWidth = 1_800_000;
        _expectInvalidParams("width-overflow", params);
    }

    function test_CreateMandateRejectsInvalidWeights() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();
        // Weights must sum to exactly 1e6.
        params.widthWeight = 400_000;
        _expectInvalidParams("weight-sum", params);

        // A single weight above 80% is rejected even when the sum is correct.
        params = _defaultParams();
        params.widthWeight = 100_000;
        params.centerWeight = 0;
        params.rewardWeight = 900_000;
        _expectInvalidParams("weight-max", params);
    }

    function test_CreateMandateRejectsOtherInvalidParams() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();

        params.maxSlippageBps = 10_001;
        _expectInvalidParams("slippage", params);
        params = _defaultParams();
        params.maxCenterDeviation = 500_001;
        _expectInvalidParams("deviation", params);
        params = _defaultParams();
        params.maxTickDrift = 1_800_000;
        _expectInvalidParams("drift", params);
        params = _defaultParams();
        params.proposalWindowSeconds = 0;
        _expectInvalidParams("window", params);
        params = _defaultParams();
        params.maxAmount0 = 0;
        params.maxAmount1 = 0;
        _expectInvalidParams("amounts", params);
    }

    function test_GetMandateRevertsForUnknownId() public {
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateNotFound.selector, keccak256("nope")));
        registry.getMandate(keccak256("nope"));
    }

    // ------------------------------------------------------------------ updates

    function test_UpdateMandateIncrementsVersion() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxWidth = 1800;
        params.maxKeeperReward = 2e18;

        vm.expectEmit(true, false, false, true);
        emit MandateUpdated(mandateId, 2);
        vm.prank(lp);
        registry.updateMandate(mandateId, params);

        IMandateRegistry.Mandate memory mandate = registry.getMandate(mandateId);
        assertEq(uint256(mandate.version), 2, "version");
        assertEq(uint256(mandate.maxWidth), 1800, "maxWidth");
        assertEq(mandate.maxKeeperReward, 2e18, "reward");
        assertEq(mandate.updatedAt, uint64(block.timestamp), "updatedAt");

        // Every proposal bound to the old version is now stale.
        assertFalse(registry.isVersionCurrent(mandateId, 1), "v1 stale");
        assertTrue(registry.isVersionCurrent(mandateId, 2), "v2 current");
    }

    function test_UpdateMandateIncrementsOnEveryMaterialChange() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();

        params.cooldownSeconds = 301;
        vm.prank(lp);
        registry.updateMandate(mandateId, params);
        assertEq(uint256(registry.getMandate(mandateId).version), 2, "v2");

        params.cooldownSeconds = 302;
        vm.prank(lp);
        registry.updateMandate(mandateId, params);
        assertEq(uint256(registry.getMandate(mandateId).version), 3, "v3");
    }

    function test_UpdateMandateRejectsNoChange() public {
        vm.prank(lp);
        vm.expectRevert(MandateRegistry.NoChange.selector);
        registry.updateMandate(mandateId, _defaultParams());
    }

    function test_UpdateMandateOnlyOwner() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxWidth = 1800;

        vm.prank(keeper);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.updateMandate(mandateId, params);

        vm.prank(coordinator);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.updateMandate(mandateId, params);
    }

    function test_UpdateMandateAllowedWhilePaused() public {
        vm.prank(lp);
        registry.pauseMandate(mandateId);

        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxWidth = 1800;
        vm.prank(lp);
        registry.updateMandate(mandateId, params);

        assertEq(uint256(registry.getMandate(mandateId).version), 2, "version");
        assertEq(uint256(registry.getMandate(mandateId).status), uint256(IMandateRegistry.MandateStatus.Paused));
    }

    function test_UpdateMandateRejectsClosed() public {
        vm.startPrank(lp);
        registry.closeMandate(mandateId);
        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxWidth = 1800;
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateAlreadyClosed.selector, mandateId));
        registry.updateMandate(mandateId, params);
        vm.stopPrank();
    }

    function test_UpdateMandateRejectsInvalidParams() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxSlippageBps = 20_000;
        vm.prank(lp);
        vm.expectRevert(MandateRegistry.InvalidMandate.selector);
        registry.updateMandate(mandateId, params);
    }

    function test_UpdateMandateBlockedDuringVaultExecution() public {
        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxWidth = 1800;

        _mockActiveExecution();
        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.VaultExecutionActive.selector, address(vault)));
        registry.updateMandate(mandateId, params);
        vm.clearMockedCalls();

        vm.prank(lp);
        registry.updateMandate(mandateId, params);
        assertEq(uint256(registry.getMandate(mandateId).version), 2);
    }

    function test_PauseAndCloseBlockedDuringVaultExecution() public {
        _mockActiveExecution();

        vm.startPrank(lp);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.VaultExecutionActive.selector, address(vault)));
        registry.pauseMandate(mandateId);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.VaultExecutionActive.selector, address(vault)));
        registry.closeMandate(mandateId);
        vm.stopPrank();
        vm.clearMockedCalls();
    }

    // ------------------------------------------------------------------ lifecycle

    function test_PauseAndResumeOnlyOwner() public {
        vm.prank(keeper);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.pauseMandate(mandateId);

        vm.prank(lp);
        registry.pauseMandate(mandateId);
        assertEq(uint256(registry.getMandate(mandateId).status), uint256(IMandateRegistry.MandateStatus.Paused));

        vm.prank(keeper);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.resumeMandate(mandateId);

        vm.prank(lp);
        registry.resumeMandate(mandateId);
        assertEq(uint256(registry.getMandate(mandateId).status), uint256(IMandateRegistry.MandateStatus.Active));
    }

    function test_PauseOnPausedOrResumeOnActiveReverts() public {
        vm.startPrank(lp);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateInactive.selector, mandateId));
        registry.resumeMandate(mandateId);

        registry.pauseMandate(mandateId);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateInactive.selector, mandateId));
        registry.pauseMandate(mandateId);
        vm.stopPrank();
    }

    function test_CloseIsTerminal() public {
        vm.prank(keeper);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.closeMandate(mandateId);

        vm.startPrank(lp);
        registry.closeMandate(mandateId);
        assertEq(uint256(registry.getMandate(mandateId).status), uint256(IMandateRegistry.MandateStatus.Closed));

        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateAlreadyClosed.selector, mandateId));
        registry.closeMandate(mandateId);

        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateInactive.selector, mandateId));
        registry.resumeMandate(mandateId);
        vm.stopPrank();
    }

    function test_PausedAndClosedMandatesCannotOpenRounds() public {
        assertTrue(registry.canOpenRound(mandateId), "active can open");

        vm.prank(lp);
        registry.pauseMandate(mandateId);
        assertFalse(registry.canOpenRound(mandateId), "paused cannot open");
        assertFalse(registry.isVersionCurrent(mandateId, 1), "paused version not current");
        assertFalse(registry.isProposalWindowOpen(mandateId, uint64(block.timestamp)), "paused window closed");

        vm.prank(lp);
        registry.resumeMandate(mandateId);
        assertTrue(registry.canOpenRound(mandateId), "resumed can open");

        vm.prank(lp);
        registry.closeMandate(mandateId);
        assertFalse(registry.canOpenRound(mandateId), "closed cannot open");
    }

    function test_CanOpenRoundBlockedByActiveVaultExecution() public {
        assertTrue(registry.canOpenRound(mandateId));
        _mockActiveExecution();
        assertFalse(registry.canOpenRound(mandateId), "in-flight execution blocks a round");
        vm.clearMockedCalls();
        assertTrue(registry.canOpenRound(mandateId));
    }

    function test_UnknownMandateCannotOpenRound() public view {
        assertFalse(registry.canOpenRound(keccak256("nope")));
        assertFalse(registry.isVersionCurrent(keccak256("nope"), 1));
    }

    // ------------------------------------------------------------------ range constraints

    function test_IsRangeAllowedAcceptsMandateCompliantRange() public view {
        assertTrue(registry.isRangeAllowed(mandateId, 0, -600, 600), "target width, centred");
        assertTrue(registry.isRangeAllowed(mandateId, 0, -300, 300), "min width boundary");
        assertTrue(registry.isRangeAllowed(mandateId, 0, -1200, 1200), "max width boundary");
        assertTrue(registry.isRangeAllowed(mandateId, 300, -600, 600), "at max centre deviation");
    }

    function test_IsRangeAllowedRejectsWidthOutsideBounds() public view {
        assertFalse(registry.isRangeAllowed(mandateId, 0, -300, 240), "540 < minWidth");
        assertFalse(registry.isRangeAllowed(mandateId, 0, -1260, 1260), "2520 > maxWidth");
    }

    function test_IsRangeAllowedRejectsMisalignedOrInvertedRange() public view {
        assertFalse(registry.isRangeAllowed(mandateId, 0, -601, 600), "misaligned lower");
        assertFalse(registry.isRangeAllowed(mandateId, 0, -600, 601), "misaligned upper");
        assertFalse(registry.isRangeAllowed(mandateId, 0, 600, -600), "inverted");
        assertFalse(registry.isRangeAllowed(mandateId, 0, 600, 600), "empty");
    }

    function test_IsRangeAllowedRejectsCentreDeviation() public view {
        assertFalse(registry.isRangeAllowed(mandateId, 400, -600, 600), "400 > 300");
        assertFalse(registry.isRangeAllowed(mandateId, -400, -600, 600), "negative deviation");
        assertTrue(registry.isRangeAllowed(mandateId, 300, -600, 600), "exactly at limit");
    }

    function test_IsRangeAllowedRejectsOutOfBoundsTicks() public view {
        assertFalse(registry.isRangeAllowed(mandateId, 0, TickMath.MIN_TICK - 60, TickMath.MIN_TICK), "below min tick");
        assertFalse(registry.isRangeAllowed(mandateId, 0, TickMath.MAX_TICK, TickMath.MAX_TICK + 60), "above max tick");
    }

    function test_IsRangeAllowedRespectsStatus() public {
        assertTrue(registry.isRangeAllowed(mandateId, 0, -600, 600));

        vm.prank(lp);
        registry.pauseMandate(mandateId);
        assertFalse(registry.isRangeAllowed(mandateId, 0, -600, 600), "paused");

        vm.prank(lp);
        registry.resumeMandate(mandateId);
        vm.prank(lp);
        registry.closeMandate(mandateId);
        assertFalse(registry.isRangeAllowed(mandateId, 0, -600, 600), "closed");
        assertFalse(registry.isRangeAllowed(keccak256("nope"), 0, -600, 600), "unknown");
    }

    function test_IsRangeAllowedFollowsUpdatedLimits() public {
        assertFalse(registry.isRangeAllowed(mandateId, 0, -3000, 3000), "3000 outside default max");

        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxWidth = 6600;
        vm.prank(lp);
        registry.updateMandate(mandateId, params);

        assertTrue(registry.isRangeAllowed(mandateId, 0, -3300, 3300), "now allowed");
        assertEq(uint256(registry.getMandate(mandateId).version), 2);
    }

    function test_IsRangeAllowedIsViewOnly() public view {
        uint32 versionBefore = registry.getMandate(mandateId).version;
        registry.isRangeAllowed(mandateId, 0, -600, 600);
        registry.isRangeAllowed(mandateId, 10_000, -600, 600);
        assertEq(registry.getMandate(mandateId).version, versionBefore, "version untouched");
    }

    // ------------------------------------------------------------------ initial range rules

    function test_IsInitialRangeAllowedAcceptsStaticRules() public view {
        assertTrue(registry.isInitialRangeAllowed(mandateId, -600, 600), "target width");
        assertTrue(registry.isInitialRangeAllowed(mandateId, -300, 300), "min width boundary");
        assertTrue(registry.isInitialRangeAllowed(mandateId, -1200, 1200), "max width boundary");
        // Centre deviation and containment are round-relative, so no reference tick applies here.
        assertTrue(registry.isInitialRangeAllowed(mandateId, 4980, 6180), "off-centre range allowed");
    }

    function test_IsInitialRangeAllowedRejectsWidthOutsideBounds() public view {
        assertFalse(registry.isInitialRangeAllowed(mandateId, -300, 240), "540 < minWidth");
        assertFalse(registry.isInitialRangeAllowed(mandateId, -1260, 1260), "2520 > maxWidth");
    }

    function test_IsInitialRangeAllowedRejectsMisalignedOrInvertedRange() public view {
        assertFalse(registry.isInitialRangeAllowed(mandateId, -601, 600), "misaligned lower");
        assertFalse(registry.isInitialRangeAllowed(mandateId, -600, 601), "misaligned upper");
        assertFalse(registry.isInitialRangeAllowed(mandateId, 600, -600), "inverted");
        assertFalse(registry.isInitialRangeAllowed(mandateId, 600, 600), "empty");
    }

    function test_IsInitialRangeAllowedRejectsOutOfBoundsTicks() public view {
        assertFalse(
            registry.isInitialRangeAllowed(mandateId, TickMath.MIN_TICK - 60, TickMath.MIN_TICK), "below min tick"
        );
        assertFalse(
            registry.isInitialRangeAllowed(mandateId, TickMath.MAX_TICK, TickMath.MAX_TICK + 60), "above max tick"
        );
    }

    function test_IsInitialRangeAllowedRespectsStatus() public {
        assertTrue(registry.isInitialRangeAllowed(mandateId, -600, 600));

        vm.prank(lp);
        registry.pauseMandate(mandateId);
        assertFalse(registry.isInitialRangeAllowed(mandateId, -600, 600), "paused");

        vm.prank(lp);
        registry.resumeMandate(mandateId);
        vm.prank(lp);
        registry.closeMandate(mandateId);
        assertFalse(registry.isInitialRangeAllowed(mandateId, -600, 600), "closed");
        assertFalse(registry.isInitialRangeAllowed(keccak256("nope"), -600, 600), "unknown");
    }

    function test_IsInitialRangeAllowedFollowsUpdatedLimits() public {
        assertFalse(registry.isInitialRangeAllowed(mandateId, -1800, 1800), "3600 outside default max");

        IMandateRegistry.MandateParams memory params = _defaultParams();
        params.maxWidth = 6600;
        vm.prank(lp);
        registry.updateMandate(mandateId, params);

        assertTrue(registry.isInitialRangeAllowed(mandateId, -1800, 1800), "now allowed");
        assertEq(uint256(registry.getMandate(mandateId).version), 2);
    }

    // ------------------------------------------------------------------ cooldown and proposal window

    function test_RecordExecutionOnlyCoordinator() public {
        vm.prank(keeper);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.recordExecution(mandateId);

        vm.prank(lp);
        vm.expectRevert(MandateRegistry.Unauthorized.selector);
        registry.recordExecution(mandateId);

        vm.prank(coordinator);
        registry.recordExecution(mandateId);
        assertEq(registry.getMandate(mandateId).lastExecutedAt, uint64(block.timestamp));
    }

    function test_CooldownExpires() public {
        vm.prank(coordinator);
        registry.recordExecution(mandateId);
        assertTrue(registry.isCooldownActive(mandateId), "cooldown running");

        vm.warp(block.timestamp + 299);
        assertTrue(registry.isCooldownActive(mandateId), "still running at 299s");

        vm.warp(block.timestamp + 1);
        assertFalse(registry.isCooldownActive(mandateId), "expired at 300s");
    }

    function test_RecordExecutionRejectsInactiveMandate() public {
        vm.prank(lp);
        registry.pauseMandate(mandateId);
        vm.prank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateInactive.selector, mandateId));
        registry.recordExecution(mandateId);
    }

    function test_ProposalWindowMath() public {
        uint64 openedAt = uint64(block.timestamp);
        assertEq(registry.proposalDeadline(mandateId, openedAt), openedAt + 600, "deadline");
        assertTrue(registry.isProposalWindowOpen(mandateId, openedAt), "open now");

        vm.warp(openedAt + 600);
        assertTrue(registry.isProposalWindowOpen(mandateId, openedAt), "open at deadline");

        vm.warp(openedAt + 601);
        assertFalse(registry.isProposalWindowOpen(mandateId, openedAt), "closed after deadline");
    }

    // ------------------------------------------------------------------ isolation

    function test_MandatesAreIsolatedPerVault() public {
        PositionVault second = _newVault("second");
        bytes32 secondId = _createMandate(address(second), _defaultParams());

        assertTrue(secondId != mandateId, "distinct ids");
        assertEq(registry.mandateForVault(address(second)), secondId, "second index");

        vm.prank(lp);
        registry.pauseMandate(secondId);
        assertEq(
            uint256(registry.getMandate(mandateId).status),
            uint256(IMandateRegistry.MandateStatus.Active),
            "first active"
        );
        assertEq(
            uint256(registry.getMandate(secondId).status),
            uint256(IMandateRegistry.MandateStatus.Paused),
            "second paused"
        );
    }

    function test_MandateStaysReadableAfterVaultExit() public {
        vm.prank(lp);
        vault.exitPosition(0, 0, _deadline());
        assertEq(
            uint256(registry.getMandate(mandateId).status),
            uint256(IMandateRegistry.MandateStatus.Active),
            "mandate is independent of position status"
        );
        assertTrue(registry.isRangeAllowed(mandateId, 0, -600, 600));
    }
}
