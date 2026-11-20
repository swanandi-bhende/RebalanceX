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
import {Actions} from "v4-periphery/src/libraries/Actions.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "v4-core/src/libraries/SqrtPriceMath.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {DeployPermit2} from "permit2/test/utils/DeployPermit2.sol";

import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {PositionVault} from "../src/PositionVault.sol";
import {PositionVaultFactory} from "../src/PositionVaultFactory.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {IPositionVault} from "../src/interfaces/IPositionVault.sol";
import {IMandateRegistry} from "../src/interfaces/IMandateRegistry.sol";
import {LiquidityAction, LiquidityOperation} from "../src/interfaces/IRebalanceXAuthorization.sol";

/// @notice Shared real-v4 harness: PoolManager, Permit2, PositionManager, two ERC20s, mined hook,
///         factory, one LP vault with an open position. No PoolManager mocks, no direct hook calls.
abstract contract RebalanceXVaultHarness is Test {
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint160 constant PERMISSION_FLAGS = uint160(Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG);
    bytes32 constant HOOK_EVENT_SIG =
        keccak256("LiquidityModificationAuthorized(address,bytes32,uint8,bytes32,int24,int24,int256)");
    bytes32 constant VAULT_CREATED_SIG = keccak256("VaultCreated(bytes32,address,address)");
    bytes32 constant REBALANCE_EXECUTED_SIG =
        keccak256("RebalanceExecuted(bytes32,bytes32,uint256,uint256,int24,int24,uint128)");
    bytes32 constant POSITION_EXITED_SIG = keccak256("PositionExited(bytes32,address,uint256,bytes32)");

    int24 constant TICK_LOWER = -600;
    int24 constant TICK_UPPER = 600;
    uint128 constant LIQUIDITY = 1e18;
    uint256 constant DEPOSIT = 1e21;

    PoolManager manager;
    IAllowanceTransfer permit2;
    PositionManager posm;
    MockERC20 tokenA;
    MockERC20 tokenB;
    MockERC20 token0;
    MockERC20 token1;

    PositionVaultFactory factory;
    RebalanceXHook hook;
    MandateRegistry mandateRegistry;
    PositionVault vault;
    PoolKey key;

    address lp = address(0xA11CE);
    address coordinator = address(0xC00D);
    address keeper = address(0x4EEB);
    bytes32 mandateId = keccak256("mandate-alpha");

    struct HookCall {
        address vault;
        bytes32 poolId;
        uint8 action;
        bytes32 executionId;
        int24 tickLower;
        int24 tickUpper;
        int256 liquidityDelta;
    }

    function setUp() public virtual {
        manager = new PoolManager(address(this));
        permit2 = IAllowanceTransfer(new DeployPermit2().deployPermit2());
        posm = new PositionManager(
            IPoolManager(address(manager)), permit2, 100_000, IPositionDescriptor(address(0)), IWETH9(address(0))
        );

        tokenA = new MockERC20("RebalanceX Token A", "RXA", 18);
        tokenB = new MockERC20("RebalanceX Token B", "RXB", 18);
        (token0, token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);

        factory = new PositionVaultFactory(address(manager), address(posm), address(permit2));
        mandateRegistry = new MandateRegistry(address(factory));

        bytes memory constructorArgs = abi.encode(address(manager), address(posm), address(factory));
        (address minedAddress, bytes32 minedSalt) =
            HookMiner.find(address(this), PERMISSION_FLAGS, type(RebalanceXHook).creationCode, constructorArgs);
        hook = new RebalanceXHook{salt: minedSalt}(IPoolManager(address(manager)), address(posm), factory);
        assertEq(address(hook), minedAddress, "hook not at mined address");

        factory.setHook(address(hook));
        // A vault cannot be created without a mandate rulebook.
        factory.setMandateRegistry(address(mandateRegistry));

        key = PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        factory.setPoolSupport(key, true);
        manager.initialize(key, SQRT_PRICE_1_1);

        vault = _createVault(lp, mandateId);
        // The mandate must exist before the first range is minted.
        _createMandate(vault, _defaultMandateParams());

        token0.mint(lp, DEPOSIT * 10);
        token1.mint(lp, DEPOSIT * 10);
        vm.startPrank(lp);
        token0.approve(address(vault), type(uint256).max);
        token1.approve(address(vault), type(uint256).max);
        vault.deposit(DEPOSIT, DEPOSIT);
        vault.initializePosition(TICK_LOWER, TICK_UPPER, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
        vm.stopPrank();
    }

    function _createVault(address owner_, bytes32 mandate) internal returns (PositionVault created) {
        created = _createVault(owner_, mandate, coordinator);
    }

    function _createVault(address owner_, bytes32 mandate, address coordinator_)
        internal
        returns (PositionVault created)
    {
        vm.prank(owner_);
        created = factory.createVault(key, mandate, coordinator_);
    }

    function _deadline() internal view returns (uint64) {
        return uint64(block.timestamp + 60);
    }

    /// @dev Mandate that accepts the harness's 1200-tick range centred on the reference tick.
    function _defaultMandateParams() internal pure returns (IMandateRegistry.MandateParams memory) {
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

    /// @dev Create the LP mandate for a vault, as the LP would before minting its first range.
    function _createMandate(PositionVault target, IMandateRegistry.MandateParams memory params)
        internal
        returns (bytes32)
    {
        vm.prank(lp);
        return mandateRegistry.createMandate(address(target), params);
    }

    function _rebalanceRequest(int24 lower, int24 upper, uint128 liquidity)
        internal
        pure
        returns (IPositionVault.RebalanceRequest memory)
    {
        return IPositionVault.RebalanceRequest({
            tickLower: lower,
            tickUpper: upper,
            liquidity: liquidity,
            amount0Max: uint128(DEPOSIT),
            amount1Max: uint128(DEPOSIT),
            amount0Min: 0,
            amount1Min: 0
        });
    }

    /// @dev Extracts every LiquidityModificationAuthorized event the hook emitted for this call.
    function _hookCalls(Vm.Log[] memory logs) internal pure returns (HookCall[] memory calls) {
        uint256 count;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(0)) continue;
            if (logs[i].topics[0] == HOOK_EVENT_SIG) count++;
        }

        calls = new HookCall[](count);
        uint256 index;
        for (uint256 i; i < logs.length; i++) {
            Vm.Log memory entry = logs[i];
            if (entry.topics[0] != HOOK_EVENT_SIG) continue;

            calls[index].vault = address(uint160(uint256(entry.topics[1])));
            calls[index].poolId = entry.topics[2];
            (uint8 action, bytes32 executionId, int24 tickLower, int24 tickUpper, int256 liquidityDelta) =
                abi.decode(entry.data, (uint8, bytes32, int24, int24, int256));
            calls[index].action = action;
            calls[index].executionId = executionId;
            calls[index].tickLower = tickLower;
            calls[index].tickUpper = tickUpper;
            calls[index].liquidityDelta = liquidityDelta;
            index++;
        }
    }

    /// @dev Returns the hook calls emitted by `claimedEmitter` only, so unrelated hook events from
    ///      another vault cannot satisfy an assertion.
    function _hookCallsFrom(Vm.Log[] memory logs, address claimedEmitter)
        internal
        pure
        returns (HookCall[] memory calls)
    {
        HookCall[] memory all = _hookCalls(logs);
        uint256 count;
        for (uint256 i; i < all.length; i++) {
            if (all[i].vault == claimedEmitter) count++;
        }
        calls = new HookCall[](count);
        uint256 index;
        for (uint256 i; i < all.length; i++) {
            if (all[i].vault != claimedEmitter) continue;
            calls[index++] = all[i];
        }
    }

    function _vaultEvent(Vm.Log[] memory logs, bytes32 topic0) internal view returns (Vm.Log memory found) {
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(vault) && logs[i].topics[0] == topic0) return logs[i];
        }
        revert("vault event not found");
    }
}

/// @notice Factory-level behaviour: one vault per mandate, registry, ownership scoping.
contract PositionVaultFactoryTest is RebalanceXVaultHarness {
    event VaultCreated(bytes32 indexed mandateId, address indexed owner, address vault);

    function test_CreateVaultBindsOwnerPoolAndCoordinator() public view {
        assertEq(vault.owner(), lp, "owner");
        assertEq(vault.coordinator(), coordinator, "coordinator");
        assertEq(vault.mandateId(), mandateId, "mandate");
        assertEq(vault.factory(), address(factory), "factory");
        assertEq(vault.positionManager(), address(posm), "position manager");
        assertEq(PoolId.unwrap(vault.poolId()), PoolId.unwrap(key.toId()), "pool id");
        assertEq(address(vault.poolKey().hooks), address(hook), "pool hook");
        assertEq(uint256(vault.status()), uint256(IPositionVault.Status.Active), "status");
    }

    function test_CreateVaultRegistersVaultAndEmitsVaultCreated() public {
        bytes32 secondMandate = keccak256("mandate-beta");
        vm.recordLogs();
        PositionVault second = _createVault(lp, secondMandate);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != VAULT_CREATED_SIG) continue;
            assertEq(logs[i].emitter, address(factory), "emitter");
            assertEq(logs[i].topics[1], secondMandate, "mandateId topic");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), lp, "owner topic");
            assertEq(abi.decode(logs[i].data, (address)), address(second), "vault");
            found = true;
        }
        assertTrue(found, "VaultCreated not emitted");

        assertTrue(factory.isRegisteredVault(address(vault)), "first vault registered");
        assertTrue(factory.isRegisteredVault(address(second)), "second vault registered");
        assertFalse(factory.isRegisteredVault(address(0xDEAD)), "unknown vault not registered");
        assertEq(factory.getVault(lp, secondMandate), address(second), "owner lookup");
        assertEq(factory.vaultForMandate(secondMandate), address(second), "mandate lookup");
        assertEq(factory.vaultsOf(lp).length, 2, "owner vault list");
        assertEq(factory.vaultCount(), 2, "vault count");
        assertEq(factory.vaultAt(0), address(vault), "vaultAt");
    }

    function test_GetVaultIsOwnerScopedAndCannotBeClaimed() public {
        assertEq(factory.getVault(lp, mandateId), address(vault), "owner lookup");
        // Another account cannot resolve the mandate to a vault it does not own.
        assertEq(factory.getVault(address(0xBAD), mandateId), address(0), "foreign lookup");
        assertEq(factory.vaultsOf(address(0xBAD)).length, 0, "foreign list");

        // It cannot re-register the mandate under its own name either.
        vm.prank(address(0xBAD));
        vm.expectRevert(abi.encodeWithSelector(PositionVaultFactory.MandateAlreadyUsed.selector, mandateId));
        factory.createVault(key, mandateId, address(0xBAD));

        // And it cannot operate the existing vault.
        vm.startPrank(address(0xBAD));
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.pauseManagement();
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.exitPosition(0, 0, _deadline());
        vm.stopPrank();
    }

    function test_CreateVaultRejectsUnsupportedPool() public {
        PoolKey memory other = key;
        other.fee = 500;
        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(PositionVaultFactory.UnsupportedPool.selector, other.toId()));
        factory.createVault(other, keccak256("unsupported"), coordinator);
    }

    function test_CreateVaultRejectsPoolWithoutRebalanceXHook() public {
        PoolKey memory other = key;
        other.fee = 500;
        other.hooks = IHooks(address(0));
        // Pool support can only be enabled for the factory's hook.
        vm.expectRevert(abi.encodeWithSelector(PositionVaultFactory.UnsupportedHook.selector, address(0)));
        factory.setPoolSupport(other, true);
    }

    function test_CreateVaultRejectsZeroMandateAndCoordinator() public {
        vm.startPrank(lp);
        vm.expectRevert(PositionVaultFactory.InvalidMandate.selector);
        factory.createVault(key, bytes32(0), coordinator);
        vm.expectRevert(PositionVaultFactory.InvalidMandate.selector);
        factory.createVault(key, keccak256("no-coordinator"), address(0));
        vm.stopPrank();
    }

    function test_CreateVaultRequiresHookToBeRegistered() public {
        PositionVaultFactory fresh = new PositionVaultFactory(address(manager), address(posm), address(permit2));
        fresh.setMandateRegistry(address(mandateRegistry));
        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(PositionVaultFactory.UnsupportedPool.selector, key.toId()));
        fresh.createVault(key, keccak256("fresh"), coordinator);
    }

    function test_CreateVaultRequiresMandateRegistry() public {
        PositionVaultFactory fresh = new PositionVaultFactory(address(manager), address(posm), address(permit2));
        fresh.setHook(address(hook));
        fresh.setPoolSupport(key, true);
        assertEq(fresh.mandateRegistry(), address(0), "registry unset");

        // The initial-range mandate check is not optional: no registry, no vault.
        vm.prank(lp);
        vm.expectRevert(PositionVaultFactory.MandateRegistryNotSet.selector);
        fresh.createVault(key, keccak256("no-registry"), coordinator);

        fresh.setMandateRegistry(address(mandateRegistry));
        vm.prank(lp);
        PositionVault created = fresh.createVault(key, keccak256("no-registry"), coordinator);
        assertEq(fresh.mandateRegistry(), address(mandateRegistry), "registry used by the vault");
        assertEq(created.factory(), address(fresh), "vault created once configured");
    }

    function test_OnlyAdminConfiguresPoolAndHook() public {
        vm.startPrank(address(0xBAD));
        vm.expectRevert(PositionVaultFactory.Unauthorized.selector);
        factory.setPoolSupport(key, false);
        vm.expectRevert(PositionVaultFactory.Unauthorized.selector);
        factory.setCreationPaused(true);
        vm.expectRevert(PositionVaultFactory.Unauthorized.selector);
        factory.setHook(address(0xF00D));
        vm.expectRevert(PositionVaultFactory.Unauthorized.selector);
        factory.setMandateRegistry(address(mandateRegistry));
        vm.stopPrank();
    }

    function test_HookCanOnlyBeSetOnce() public {
        vm.expectRevert(PositionVaultFactory.HookAlreadySet.selector);
        factory.setHook(address(0xF00D));
    }

    function test_MandateRegistryCanOnlyBeSetOnce() public {
        assertEq(factory.mandateRegistry(), address(mandateRegistry), "set by the harness before any vault");

        vm.expectRevert(PositionVaultFactory.MandateRegistryAlreadySet.selector);
        factory.setMandateRegistry(address(mandateRegistry));

        vm.expectRevert(PositionVaultFactory.InvalidConfiguration.selector);
        factory.setMandateRegistry(address(0));
    }

    function test_CreationPauseBlocksNewVaultsOnly() public {
        factory.setCreationPaused(true);
        vm.prank(lp);
        vm.expectRevert(PositionVaultFactory.VaultCreationPaused.selector);
        factory.createVault(key, keccak256("paused"), coordinator);

        // Existing vaults keep working: the LP can still pause and exit.
        assertEq(uint256(vault.status()), uint256(IPositionVault.Status.Active));

        factory.setCreationPaused(false);
        PositionVault created = _createVault(lp, keccak256("resumed"));
        assertTrue(factory.isRegisteredVault(address(created)));
    }

    function test_AuthorizationSurfaceOnlyForRegisteredVaults() public {
        LiquidityOperation memory operation = LiquidityOperation({
            vault: address(vault),
            poolId: key.toId(),
            action: LiquidityAction.InitialMint,
            executionId: keccak256("anything"),
            tickLower: TICK_LOWER,
            tickUpper: TICK_UPPER,
            liquidityDelta: int256(uint256(LIQUIDITY))
        });
        // Idle vault: no execution context, so nothing is authorized.
        assertFalse(factory.isLiquidityOperationAuthorized(operation), "idle vault must not authorize");

        operation.vault = address(0xDEAD);
        assertFalse(factory.isLiquidityOperationAuthorized(operation), "unregistered vault");
    }
}

/// @notice Vault behaviour through the real PositionManager and PoolManager.
contract PositionVaultTest is RebalanceXVaultHarness {
    // ------------------------------------------------------------------ deposits and custody

    function test_DepositHoldsTokensInVault() public {
        uint256 lpBefore0 = token0.balanceOf(lp);
        uint256 vaultBefore0 = token0.balanceOf(address(vault));
        uint256 vaultBefore1 = token1.balanceOf(address(vault));

        vm.prank(lp);
        vault.deposit(1000, 2000);

        assertEq(token0.balanceOf(lp), lpBefore0 - 1000, "token0 pulled from LP");
        assertEq(token0.balanceOf(address(vault)), vaultBefore0 + 1000, "token0 in vault");
        assertEq(token1.balanceOf(address(vault)), vaultBefore1 + 2000, "token1 in vault");
    }

    function test_DepositRejectsNonOwner() public {
        vm.prank(keeper);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.deposit(1, 1);
    }

    function test_DepositRevertsAfterExit() public {
        vm.startPrank(lp);
        vault.exitPosition(0, 0, _deadline());
        vm.expectRevert(PositionVault.InvalidStatus.selector);
        vault.deposit(1, 1);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ position NFT

    function test_PositionNftIsHeldByVault() public view {
        uint256 tokenId = vault.positionTokenId();
        assertTrue(tokenId != 0, "token id recorded");
        assertEq(posm.ownerOf(tokenId), address(vault), "NFT owner is the vault");
        assertEq(posm.getPositionLiquidity(tokenId), LIQUIDITY, "liquidity");
        assertEq(uint256(int256(vault.currentTickLower())), uint256(int256(TICK_LOWER)), "lower");
        assertEq(uint256(int256(vault.currentTickUpper())), uint256(int256(TICK_UPPER)), "upper");
        assertEq(vault.activeExecutionId(), bytes32(0), "execution context closed");
        assertEq(vault.activeLegs().length, 0, "no lingering legs");
    }

    function test_InitializeRejectsSecondCall() public {
        vm.prank(lp);
        vm.expectRevert(PositionVault.AlreadyInitialized.selector);
        vault.initializePosition(TICK_LOWER, TICK_UPPER, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
    }

    function test_InitializeOnlyOwner() public {
        PositionVault fresh = _createVault(lp, keccak256("fresh"));
        vm.prank(keeper);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        fresh.initializePosition(TICK_LOWER, TICK_UPPER, 1e18, 0, 0, _deadline());
    }

    function test_InitializeRequiresDepositedBalance() public {
        PositionVault fresh = _createVault(lp, keccak256("empty"));
        vm.prank(lp);
        vm.expectRevert(PositionVault.InsufficientDeposit.selector);
        fresh.initializePosition(TICK_LOWER, TICK_UPPER, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
    }

    function test_InitializeRejectsMisalignedTicks() public {
        PositionVault fresh = _createVault(lp, keccak256("misaligned"));
        vm.startPrank(lp);
        token0.approve(address(fresh), type(uint256).max);
        token1.approve(address(fresh), type(uint256).max);
        fresh.deposit(DEPOSIT, DEPOSIT);
        vm.expectRevert(PositionVault.TickSpacingMismatch.selector);
        fresh.initializePosition(-601, 600, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
        vm.expectRevert(PositionVault.InvalidTickRange.selector);
        fresh.initializePosition(600, 600, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ mandate-validated initial range

    function test_InitializeRequiresActiveMandate() public {
        PositionVault fresh = _createVault(lp, keccak256("no-mandate"));
        vm.startPrank(lp);
        token0.approve(address(fresh), type(uint256).max);
        token1.approve(address(fresh), type(uint256).max);
        fresh.deposit(DEPOSIT, DEPOSIT);

        // No mandate exists for this vault, so its first range cannot be validated.
        vm.expectRevert(PositionVault.RangeOutsideMandate.selector);
        fresh.initializePosition(TICK_LOWER, TICK_UPPER, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
        vm.stopPrank();
    }

    function test_InitializeRejectsRangeOutsideMandate() public {
        PositionVault fresh = _createVault(lp, keccak256("mandate-range"));
        bytes32 id = _createMandate(fresh, _defaultMandateParams());
        assertTrue(mandateRegistry.isInitialRangeAllowed(id, TICK_LOWER, TICK_UPPER), "range fits the mandate");

        vm.startPrank(lp);
        token0.approve(address(fresh), type(uint256).max);
        token1.approve(address(fresh), type(uint256).max);
        fresh.deposit(DEPOSIT, DEPOSIT);

        // Narrower than minWidth.
        vm.expectRevert(PositionVault.RangeOutsideMandate.selector);
        fresh.initializePosition(-60, 60, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());

        // Wider than maxWidth.
        vm.expectRevert(PositionVault.RangeOutsideMandate.selector);
        fresh.initializePosition(-1800, 1800, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
        vm.stopPrank();

        assertEq(fresh.positionTokenId(), 0, "nothing minted");
        assertEq(uint256(fresh.status()), uint256(IPositionVault.Status.Initializing), "still initializing");
    }

    function test_InitializeRejectsPausedMandate() public {
        PositionVault fresh = _createVault(lp, keccak256("paused-mandate"));
        bytes32 id = _createMandate(fresh, _defaultMandateParams());
        vm.prank(lp);
        mandateRegistry.pauseMandate(id);

        vm.startPrank(lp);
        token0.approve(address(fresh), type(uint256).max);
        token1.approve(address(fresh), type(uint256).max);
        fresh.deposit(DEPOSIT, DEPOSIT);
        vm.expectRevert(PositionVault.RangeOutsideMandate.selector);
        fresh.initializePosition(TICK_LOWER, TICK_UPPER, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
        vm.stopPrank();
    }

    function test_InitializeRecordsTokenIdTicksAndReconcilesBalances() public {
        PositionVault fresh = _createVault(lp, keccak256("reconcile"));
        _createMandate(fresh, _defaultMandateParams());

        token0.mint(lp, DEPOSIT);
        token1.mint(lp, DEPOSIT);
        uint256 lpBefore0 = token0.balanceOf(lp);
        uint256 lpBefore1 = token1.balanceOf(lp);

        vm.startPrank(lp);
        token0.approve(address(fresh), type(uint256).max);
        token1.approve(address(fresh), type(uint256).max);
        fresh.deposit(DEPOSIT, DEPOSIT);
        vm.stopPrank();

        // Deposit custody: exactly the deposited amounts moved from the LP to the vault.
        assertEq(lpBefore0 - token0.balanceOf(lp), DEPOSIT, "token0 pulled from LP");
        assertEq(lpBefore1 - token1.balanceOf(lp), DEPOSIT, "token1 pulled from LP");
        assertEq(token0.balanceOf(address(fresh)), DEPOSIT, "token0 deposited");
        assertEq(token1.balanceOf(address(fresh)), DEPOSIT, "token1 deposited");

        uint256 expectedTokenId = posm.nextTokenId();
        vm.recordLogs();
        vm.prank(lp);
        uint256 tokenId = fresh.initializePosition(
            TICK_LOWER, TICK_UPPER, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline()
        );

        // The hook authorized exactly the leg the vault submitted.
        HookCall[] memory calls = _hookCallsFrom(vm.getRecordedLogs(), address(fresh));
        assertEq(calls.length, 1, "one hook callback");
        assertEq(calls[0].action, uint8(LiquidityAction.InitialMint), "initial mint action");
        assertEq(calls[0].poolId, PoolId.unwrap(key.toId()), "hook pool");
        assertEq(uint256(int256(calls[0].tickLower)), uint256(int256(TICK_LOWER)), "hook lower");
        assertEq(uint256(int256(calls[0].tickUpper)), uint256(int256(TICK_UPPER)), "hook upper");
        assertEq(calls[0].liquidityDelta, int256(uint256(LIQUIDITY)), "hook liquidity");

        // NFT ownership and recorded identity.
        assertEq(tokenId, expectedTokenId, "token id returned by PositionManager");
        assertEq(posm.ownerOf(tokenId), address(fresh), "NFT owned by the vault");
        assertEq(fresh.positionTokenId(), tokenId, "token id stored");
        assertEq(posm.getPositionLiquidity(tokenId), LIQUIDITY, "liquidity minted");
        assertEq(uint256(int256(fresh.currentTickLower())), uint256(int256(TICK_LOWER)), "lower stored");
        assertEq(uint256(int256(fresh.currentTickUpper())), uint256(int256(TICK_UPPER)), "upper stored");

        // Every deposited token is either inside the position or still sitting in the vault.
        (uint256 used0, uint256 used1) = _positionAmounts(LIQUIDITY);
        assertGt(used0, 0, "token0 consumed");
        assertGt(used1, 0, "token1 consumed");
        assertEq(token0.balanceOf(address(fresh)), DEPOSIT - used0, "unused token0 stays in vault");
        assertEq(token1.balanceOf(address(fresh)), DEPOSIT - used1, "unused token1 stays in vault");
        assertEq(lpBefore0 - token0.balanceOf(lp), used0 + token0.balanceOf(address(fresh)), "token0 conserves");
        assertEq(lpBefore1 - token1.balanceOf(lp), used1 + token1.balanceOf(address(fresh)), "token1 conserves");
        assertEq(token0.balanceOf(keeper), 0, "no third party received tokens");
    }

    /// @dev Amounts a mint consumes at the pool's current price, using the same v4 maths and rounding
    ///      direction (up) as the PoolManager.
    function _positionAmounts(uint128 liquidity) internal pure returns (uint256 amount0, uint256 amount1) {
        uint160 sqrtPriceX96 = SQRT_PRICE_1_1;
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(TICK_LOWER);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(TICK_UPPER);
        amount0 = SqrtPriceMath.getAmount0Delta(sqrtPriceX96, sqrtUpper, liquidity, true);
        amount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtPriceX96, liquidity, true);
    }

    // ------------------------------------------------------------------ pause

    function test_PauseAndResumeAreOwnerOnly() public {
        vm.prank(keeper);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.pauseManagement();

        vm.prank(lp);
        vault.pauseManagement();
        assertEq(uint256(vault.status()), uint256(IPositionVault.Status.Paused));

        vm.prank(keeper);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.resumeManagement();

        vm.prank(lp);
        vault.resumeManagement();
        assertEq(uint256(vault.status()), uint256(IPositionVault.Status.Active));
    }

    // ------------------------------------------------------------------ rebalance

    function test_ExecuteRebalanceIsCoordinatorOnly() public {
        IPositionVault.RebalanceRequest memory request = _rebalanceRequest(-120, 120, LIQUIDITY);

        vm.prank(keeper);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.executeRebalance(request, _deadline());

        vm.prank(lp);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.executeRebalance(request, _deadline());

        vm.prank(address(factory));
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.executeRebalance(request, _deadline());
    }

    function test_RebalanceRevertsWhilePaused() public {
        vm.prank(lp);
        vault.pauseManagement();

        vm.prank(coordinator);
        vm.expectRevert(PositionVault.InvalidStatus.selector);
        vault.executeRebalance(_rebalanceRequest(-120, 120, LIQUIDITY), _deadline());
    }

    function test_RebalanceRejectsMisalignedTicks() public {
        vm.prank(coordinator);
        vm.expectRevert(PositionVault.TickSpacingMismatch.selector);
        vault.executeRebalance(_rebalanceRequest(-121, 119, LIQUIDITY), _deadline());
    }

    function test_RebalanceMovesRangeThroughPoolManager() public {
        uint256 oldTokenId = vault.positionTokenId();

        vm.recordLogs();
        vm.prank(coordinator);
        uint256 newTokenId = vault.executeRebalance(_rebalanceRequest(-120, 120, 2e18), _deadline());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        // The batch really ran through PoolManager: the hook saw exactly the two authorized legs.
        HookCall[] memory calls = _hookCallsFrom(logs, address(vault));
        assertEq(calls.length, 2, "two hook callbacks");
        assertEq(calls[0].action, uint8(LiquidityAction.Rebalance), "remove leg action");
        assertEq(calls[0].poolId, PoolId.unwrap(key.toId()), "remove leg pool");
        assertEq(uint256(int256(calls[0].tickLower)), uint256(int256(TICK_LOWER)), "old lower");
        assertEq(uint256(int256(calls[0].tickUpper)), uint256(int256(TICK_UPPER)), "old upper");
        assertEq(calls[0].liquidityDelta, -int256(uint256(LIQUIDITY)), "old liquidity removed");
        assertEq(calls[1].action, uint8(LiquidityAction.Rebalance), "add leg action");
        assertEq(uint256(int256(calls[1].tickLower)), uint256(int256(-120)), "new lower");
        assertEq(uint256(int256(calls[1].tickUpper)), uint256(int256(120)), "new upper");
        assertEq(calls[1].liquidityDelta, int256(2e18), "new liquidity added");
        assertEq(calls[0].executionId, calls[1].executionId, "one execution id for both legs");
        assertTrue(calls[0].executionId != bytes32(0), "execution id set");

        // Vault state follows the executed action.
        assertEq(newTokenId, vault.positionTokenId(), "returned token id");
        assertTrue(newTokenId != oldTokenId, "new NFT");
        assertEq(posm.ownerOf(newTokenId), address(vault), "new NFT held by vault");
        assertEq(posm.getPositionLiquidity(newTokenId), 2e18, "new liquidity");
        assertEq(uint256(int256(vault.currentTickLower())), uint256(int256(-120)), "lower stored");
        assertEq(uint256(int256(vault.currentTickUpper())), uint256(int256(120)), "upper stored");
        assertEq(vault.activeExecutionId(), bytes32(0), "context cleared");

        // The replaced position was burned, so the vault still holds exactly one NFT.
        vm.expectRevert();
        posm.ownerOf(oldTokenId);

        // And principal never left the vault.
        assertGt(token0.balanceOf(address(vault)), 0, "token0 retained");
        assertGt(token1.balanceOf(address(vault)), 0, "token1 retained");
    }

    function test_StaleExecutionContextCannotBeReplayed() public {
        Vm.Log[] memory logs;
        vm.recordLogs();
        vm.prank(coordinator);
        vault.executeRebalance(_rebalanceRequest(-120, 120, LIQUIDITY), _deadline());
        logs = vm.getRecordedLogs();

        HookCall[] memory calls = _hookCallsFrom(logs, address(vault));
        bytes32 usedExecutionId = calls[0].executionId;

        // An outside account replays the exact hook data the vault just used, minting to itself.
        bytes memory hookData = abi.encode(address(vault), usedExecutionId, uint8(LiquidityAction.Rebalance));
        bytes memory actions = abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.CLOSE_CURRENCY));
        bytes[] memory params = new bytes[](2);
        params[0] =
            abi.encode(key, int24(-120), int24(120), uint256(1e17), uint128(1e18), uint128(1e18), keeper, hookData);
        params[1] = abi.encode(key.currency0);

        vm.prank(keeper);
        vm.expectRevert();
        posm.modifyLiquidities(abi.encode(actions, params), _deadline());
    }

    // ------------------------------------------------------------------ exit and withdrawal

    function test_ExitClosesPositionAndKeepsAssetsInVault() public {
        uint256 tokenId = vault.positionTokenId();
        uint256 vaultBalance0Before = token0.balanceOf(address(vault));

        vm.recordLogs();
        vm.prank(lp);
        vault.exitPosition(0, 0, _deadline());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        HookCall[] memory calls = _hookCallsFrom(logs, address(vault));
        assertEq(calls.length, 1, "one hook callback");
        assertEq(calls[0].action, uint8(LiquidityAction.Exit), "exit action");
        assertEq(calls[0].liquidityDelta, -int256(uint256(LIQUIDITY)), "full liquidity removed");
        assertEq(uint256(int256(calls[0].tickLower)), uint256(int256(TICK_LOWER)), "exit lower");

        Vm.Log memory exited = _vaultEvent(logs, POSITION_EXITED_SIG);
        assertEq(exited.topics[1], mandateId, "mandate");
        assertEq(address(uint160(uint256(exited.topics[2]))), lp, "owner");
        assertEq(uint256(uint256(exited.topics[3])), tokenId, "token id");
        assertEq(abi.decode(exited.data, (bytes32)), calls[0].executionId, "execution id matches hook");

        assertEq(uint256(vault.status()), uint256(IPositionVault.Status.Closed), "status");
        assertEq(vault.positionLiquidity(), 0, "liquidity drained");
        assertEq(vault.activeExecutionId(), bytes32(0), "context cleared");

        // PoolManager paid the vault, never a keeper.
        assertEq(token0.balanceOf(keeper), 0, "keeper received nothing");
        assertGt(token0.balanceOf(address(vault)), vaultBalance0Before, "proceeds in vault");
        assertGt(token1.balanceOf(address(vault)), 0, "both currencies returned");

        // The position NFT was burned.
        vm.expectRevert();
        posm.ownerOf(tokenId);
    }

    function test_ExitIsAvailableWhilePausedWithoutCoordinator() public {
        vm.prank(lp);
        vault.pauseManagement();
        assertEq(uint256(vault.status()), uint256(IPositionVault.Status.Paused));

        // Coordinator is never consulted: the exit succeeds with no keeper and paused management.
        vm.prank(lp);
        vault.exitPosition(0, 0, _deadline());
        assertEq(uint256(vault.status()), uint256(IPositionVault.Status.Closed));
    }

    function test_ExitRejectsNonOwner() public {
        vm.prank(keeper);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.exitPosition(0, 0, _deadline());

        vm.prank(coordinator);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.exitPosition(0, 0, _deadline());
    }

    function test_WithdrawRequiresClosedStatus() public {
        vm.prank(lp);
        vm.expectRevert(PositionVault.InvalidStatus.selector);
        vault.withdrawAll();

        vm.prank(lp);
        vault.pauseManagement();
        vm.prank(lp);
        vm.expectRevert(PositionVault.InvalidStatus.selector);
        vault.withdrawTokens(address(token0), 1);
    }

    function test_WithdrawPaysOnlyTheOwner() public {
        vm.prank(lp);
        vault.exitPosition(0, 0, _deadline());

        uint256 lpBalance0 = token0.balanceOf(lp);
        uint256 lpBalance1 = token1.balanceOf(lp);
        uint256 vaultBalance0 = token0.balanceOf(address(vault));
        uint256 vaultBalance1 = token1.balanceOf(address(vault));

        vm.prank(keeper);
        vm.expectRevert(PositionVault.Unauthorized.selector);
        vault.withdrawAll();

        vm.prank(lp);
        vault.withdrawAll();

        assertEq(token0.balanceOf(lp), lpBalance0 + vaultBalance0, "token0 to LP");
        assertEq(token1.balanceOf(lp), lpBalance1 + vaultBalance1, "token1 to LP");
        assertEq(token0.balanceOf(address(vault)), 0, "vault empty 0");
        assertEq(token1.balanceOf(address(vault)), 0, "vault empty 1");
        assertEq(token0.balanceOf(keeper), 0, "keeper paid nothing");
    }

    function test_WithdrawRejectsForeignToken() public {
        MockERC20 other = new MockERC20("Other", "OTH", 18);
        vm.startPrank(lp);
        vault.exitPosition(0, 0, _deadline());
        vm.expectRevert(PositionVault.UnsupportedToken.selector);
        vault.withdrawTokens(address(other), 1);
        vm.stopPrank();
    }

    function test_ExitTwiceReverts() public {
        vm.startPrank(lp);
        vault.exitPosition(0, 0, _deadline());
        vm.expectRevert(PositionVault.InvalidStatus.selector);
        vault.exitPosition(0, 0, _deadline());
        vm.stopPrank();
    }

    function test_ExitCallsNoCoordinator() public {
        // A coordinator with no code proves the exit path never calls back into it.
        PositionVault noKeeperVault = _createVault(lp, keccak256("no-keeper"));
        _createMandate(noKeeperVault, _defaultMandateParams());
        vm.startPrank(lp);
        token0.approve(address(noKeeperVault), type(uint256).max);
        token1.approve(address(noKeeperVault), type(uint256).max);
        noKeeperVault.deposit(DEPOSIT, DEPOSIT);
        noKeeperVault.initializePosition(
            TICK_LOWER, TICK_UPPER, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline()
        );
        noKeeperVault.exitPosition(0, 0, _deadline());
        assertEq(uint256(noKeeperVault.status()), uint256(IPositionVault.Status.Closed));
        vm.stopPrank();
    }
}
