// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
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
import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {IPortfolioRegistry} from "../src/interfaces/IPortfolioRegistry.sol";
import {IRebalanceXAuthorization} from "../src/interfaces/IRebalanceXAuthorization.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";

/// @notice Supported-pool configuration: complete keys, hook identity and permission bits,
///         PoolManager/PositionManager compatibility, initialization, duplicates and deactivation.
contract PortfolioPoolRegistryTest is Test {
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint160 constant PERMISSION_FLAGS = uint160(Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG);

    PoolManager manager;
    IAllowanceTransfer permit2;
    PositionManager posm;
    PortfolioAuthorizationRegistry registry;
    RebalanceXHook hook;

    MockERC20 tokenA;
    MockERC20 tokenB;

    PoolKey pool05; // 0.05 % / 10
    PoolKey pool30; // 0.30 % / 60

    function setUp() public {
        manager = new PoolManager(address(this));
        permit2 = IAllowanceTransfer(new DeployPermit2().deployPermit2());
        posm = new PositionManager(
            IPoolManager(address(manager)), permit2, 100_000, IPositionDescriptor(address(0)), IWETH9(address(0))
        );

        registry =
            new PortfolioAuthorizationRegistry(address(this), address(manager), address(posm), address(permit2), 4);

        tokenA = new MockERC20("Token A", "RXA", 18);
        tokenB = new MockERC20("Token B", "RXB", 18);
        (MockERC20 token0, MockERC20 token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);

        hook = _deployHook(address(registry));
        registry.setHook(address(hook));

        pool05 = _key(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 500, 10);
        pool30 = _key(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 3000, 60);
        manager.initialize(pool05, SQRT_PRICE_1_1);
        manager.initialize(pool30, SQRT_PRICE_1_1);
    }

    // ------------------------------------------------------------------ supported pools

    function test_RegistersMultipleFeeTiersForOnePair() public {
        registry.registerPool(pool05);
        registry.registerPool(pool30);

        assertEq(registry.poolCount(), 2);
        assertEq(PoolId.unwrap(registry.poolIdAt(0)), PoolId.unwrap(pool05.toId()));
        assertEq(PoolId.unwrap(registry.poolIdAt(1)), PoolId.unwrap(pool30.toId()));
        assertEq(registry.poolIds().length, 2);

        assertTrue(registry.isSupportedPool(pool05.toId()));
        assertTrue(registry.isSupportedPool(pool30.toId()));
        assertTrue(registry.isPoolEnabled(pool05.toId()));
        assertTrue(registry.isPoolEnabled(pool30.toId()));

        PortfolioTypes.PoolConfig memory config = registry.poolConfig(pool05.toId());
        assertEq(config.key.fee, 500);
        assertEq(config.key.tickSpacing, 10);
        assertEq(address(config.key.hooks), address(hook));
        assertTrue(config.supported);
        assertTrue(config.initialized);
        assertEq(config.registeredAt, block.timestamp);
    }

    function test_UnknownPoolConfigIsEmpty() public view {
        PortfolioTypes.PoolConfig memory config = registry.poolConfig(pool30.toId());
        assertEq(Currency.unwrap(config.key.currency0), address(0));
        assertEq(config.registeredAt, 0);
        assertFalse(config.supported);
        assertFalse(config.initialized);
    }

    // ------------------------------------------------------------------ key validation

    function test_UninitializedPoolIsRejected() public {
        PoolKey memory unknown = _key(pool05.currency0, pool05.currency1, 500, 20);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.PoolNotInitialized.selector, unknown.toId()));
        registry.registerPool(unknown);
    }

    function test_WrongHookIsRejected() public {
        PoolKey memory key = PoolKey(pool05.currency0, pool05.currency1, 500, 10, IHooks(address(0)));

        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.UnsupportedHook.selector, address(0)));
        registry.registerPool(key);
    }

    /// @dev The hook cannot be retrofitted: the pool id commits to the hook, so re-describing an
    ///      already initialized hookless pool with this hook yields an uninitialized id.
    function test_HookCannotBeRetrofittedToAnInitializedPool() public {
        (MockERC20 token0, MockERC20 token1) = (tokenA, tokenB);
        if (address(token0) > address(token1)) (token0, token1) = (token1, token0);
        PoolKey memory hookless =
            PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 100, 1, IHooks(address(0)));
        manager.initialize(hookless, SQRT_PRICE_1_1);

        PoolKey memory retrofitted = PoolKey(hookless.currency0, hookless.currency1, 100, 1, IHooks(address(hook)));
        assertTrue(PoolId.unwrap(retrofitted.toId()) != PoolId.unwrap(hookless.toId()), "hook must change the id");

        // The same currencies, fee and spacing with this hook was never initialized.
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.PoolNotInitialized.selector, retrofitted.toId()));
        registry.registerPool(retrofitted);

        // The hookless pool is a different id and can never be managed by a portfolio.
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.UnsupportedHook.selector, address(0)));
        registry.registerPool(hookless);
        assertFalse(registry.isSupportedPool(hookless.toId()));
    }

    function test_UnorderedOrZeroCurrencyIsRejected() public {
        PoolKey memory inverted =
            PoolKey(pool05.currency1, pool05.currency0, pool05.fee, pool05.tickSpacing, pool05.hooks);
        vm.expectRevert(IPortfolioRegistry.InvalidPoolKey.selector);
        registry.registerPool(inverted);

        PoolKey memory zero =
            PoolKey(Currency.wrap(address(0)), pool05.currency1, pool05.fee, pool05.tickSpacing, pool05.hooks);
        vm.expectRevert(IPortfolioRegistry.InvalidPoolKey.selector);
        registry.registerPool(zero);

        PoolKey memory equal = PoolKey(pool05.currency0, pool05.currency0, pool05.fee, pool05.tickSpacing, pool05.hooks);
        vm.expectRevert(IPortfolioRegistry.InvalidPoolKey.selector);
        registry.registerPool(equal);
    }

    function test_InvalidTickSpacingIsRejected() public {
        PoolKey memory key = _key(pool05.currency0, pool05.currency1, 500, 0);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.InvalidTickSpacing.selector, int24(0)));
        registry.registerPool(key);

        key.tickSpacing = 40_000;
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.InvalidTickSpacing.selector, int24(40_000)));
        registry.registerPool(key);
    }

    function test_InvalidFeeIsRejected() public {
        PoolKey memory dynamic = _key(pool05.currency0, pool05.currency1, 0x800000, 10);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.UnsupportedFee.selector, uint24(0x800000)));
        registry.registerPool(dynamic);

        PoolKey memory tooHigh = _key(pool05.currency0, pool05.currency1, 1_000_001, 10);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.UnsupportedFee.selector, uint24(1_000_001)));
        registry.registerPool(tooHigh);
    }

    // ------------------------------------------------------------------ duplicates and deactivation

    function test_DuplicateRegistrationIsRejected() public {
        registry.registerPool(pool05);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.PoolAlreadyRegistered.selector, pool05.toId()));
        registry.registerPool(pool05);
    }

    function test_DeactivatedPoolCannotBeReRegistered() public {
        registry.registerPool(pool05);
        registry.setPoolSupport(pool05, false);
        assertFalse(registry.isPoolEnabled(pool05.toId()));
        assertTrue(registry.isSupportedPool(pool05.toId()), "registration is permanent for exits");

        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.PoolAlreadyRegistered.selector, pool05.toId()));
        registry.registerPool(pool05);
    }

    function test_DeactivationTogglesSupport() public {
        registry.registerPool(pool05);
        registry.registerPool(pool30);

        registry.setPoolSupport(pool05, false);
        assertFalse(registry.isPoolEnabled(pool05.toId()));
        assertTrue(registry.isPoolEnabled(pool30.toId()));
        assertTrue(registry.isSupportedPool(pool05.toId()), "deactivation never unregisters");

        registry.setPoolSupport(pool05, true);
        assertTrue(registry.isPoolEnabled(pool05.toId()));
        assertEq(registry.poolCount(), 2, "toggle must not create a new registration");
    }

    function test_CannotDeactivateUnregisteredPool() public {
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.PoolNotRegistered.selector, pool05.toId()));
        registry.setPoolSupport(pool05, false);
    }

    // ------------------------------------------------------------------ protocol compatibility

    function test_PoolManagerMismatchIsRejected() public {
        PortfolioAuthorizationRegistry mismatched =
            new PortfolioAuthorizationRegistry(address(this), address(0xBEEF), address(posm), address(permit2), 4);
        mismatched.setHook(address(hook));

        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.IncompatiblePositionManager.selector, address(posm)));
        mismatched.registerPool(pool05);
    }

    function test_HookBoundToAnotherRegistryIsRejected() public {
        PortfolioAuthorizationRegistry other =
            new PortfolioAuthorizationRegistry(address(this), address(manager), address(posm), address(permit2), 4);
        RebalanceXHook foreignHook = _deployHook(address(other));

        (MockERC20 token0, MockERC20 token1) = (tokenA, tokenB);
        if (address(token0) > address(token1)) (token0, token1) = (token1, token0);
        PoolKey memory foreignPool = PoolKey(
            Currency.wrap(address(token0)), Currency.wrap(address(token1)), 500, 10, IHooks(address(foreignHook))
        );
        manager.initialize(foreignPool, SQRT_PRICE_1_1);

        registry.setHook(address(foreignHook));
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.IncompatibleHook.selector, address(foreignHook)));
        registry.registerPool(foreignPool);
    }

    function test_HookPermissionFlagsAreValidated() public {
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.InvalidHookPermissions.selector, address(0x1234)));
        registry.setHook(address(0x1234));
    }

    function test_HookIsLockedAfterFirstRegistration() public {
        registry.registerPool(pool05);
        vm.expectRevert(IPortfolioRegistry.InvalidConfiguration.selector);
        registry.setHook(address(hook));
    }

    // ------------------------------------------------------------------ authorization and views

    function test_OnlyAdminCanRegisterOrDeactivate() public {
        vm.startPrank(address(0xBEEF));
        vm.expectRevert(IPortfolioRegistry.Unauthorized.selector);
        registry.registerPool(pool05);
        vm.expectRevert(IPortfolioRegistry.Unauthorized.selector);
        registry.setPoolSupport(pool05, false);
        vm.stopPrank();
    }

    function test_PoolIdAtIndexOutOfRangeReverts() public {
        registry.registerPool(pool05);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioRegistry.IndexOutOfRange.selector, 1));
        registry.poolIdAt(1);
    }

    // ------------------------------------------------------------------ helpers

    function _key(Currency currency0, Currency currency1, uint24 fee, int24 tickSpacing)
        private
        view
        returns (PoolKey memory)
    {
        return PoolKey(currency0, currency1, fee, tickSpacing, IHooks(address(hook)));
    }

    function _deployHook(address authorization) private returns (RebalanceXHook deployed) {
        bytes memory constructorArgs = abi.encode(address(manager), address(posm), authorization);
        (address minedAddress, bytes32 minedSalt) =
            HookMiner.find(address(this), PERMISSION_FLAGS, type(RebalanceXHook).creationCode, constructorArgs);
        deployed = new RebalanceXHook{salt: minedSalt}(
            IPoolManager(address(manager)), address(posm), IRebalanceXAuthorization(authorization)
        );
        assertEq(address(deployed), minedAddress, "hook not at mined address");
    }
}
