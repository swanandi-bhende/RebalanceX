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
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {DeployPermit2} from "permit2/test/utils/DeployPermit2.sol";

import {PortfolioAuthorizationRegistry} from "../src/PortfolioAuthorizationRegistry.sol";
import {PortfolioFactory} from "../src/PortfolioFactory.sol";
import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {LiquidityAction, LiquidityOperation} from "../src/interfaces/IRebalanceXAuthorization.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";
import {IPortfolioRegistry} from "../src/interfaces/IPortfolioRegistry.sol";
import {MockChildVaultFactory} from "./mocks/MockChildVaults.sol";

/// @notice R1 feasibility proof: one V2 authorization registry approves a multi-pool liquidity
///         batch through the real hook and rejects replay of the same execution.
contract PortfolioAuthorizationRegistryTest is Test {
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint160 constant PERMISSION_FLAGS = uint160(Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG);
    int24 constant TICK_LOWER = -600;
    int24 constant TICK_UPPER = 600;
    uint256 constant LIQUIDITY = 1e18;

    bytes32 constant AUTHORIZED_EVENT_SIG =
        keccak256("LiquidityModificationAuthorized(address,bytes32,uint8,bytes32,int24,int24,int256)");

    PoolManager manager;
    IAllowanceTransfer permit2;
    PositionManager posm;
    PortfolioAuthorizationRegistry registry;
    RebalanceXHook hook;

    MockERC20 tokenA;
    MockERC20 tokenB;
    MockERC20 token0;
    MockERC20 token1;

    PoolKey poolA;
    PoolKey poolB;

    bytes32 constant MANDATE_ID = keccak256("mandate-r1");

    address portfolioVault;

    function setUp() public {
        manager = new PoolManager(address(this));
        permit2 = IAllowanceTransfer(new DeployPermit2().deployPermit2());
        posm = new PositionManager(
            IPoolManager(address(manager)), permit2, 100_000, IPositionDescriptor(address(0)), IWETH9(address(0))
        );

        registry = new PortfolioAuthorizationRegistry(address(this), address(posm), address(permit2), 4);
        MockChildVaultFactory childFactory = new MockChildVaultFactory();
        PortfolioFactory portfolioFactory = new PortfolioFactory(address(registry), address(childFactory));
        registry.setFactory(address(portfolioFactory));
        (portfolioVault,) = portfolioFactory.createPortfolio(MANDATE_ID);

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
        manager.initialize(poolA, SQRT_PRICE_1_1);
        manager.initialize(poolB, SQRT_PRICE_1_1);

        registry.setPoolSupport(poolA, true);
        registry.setPoolSupport(poolB, true);

        token0.mint(address(this), 1e24);
        token1.mint(address(this), 1e24);
        token0.approve(address(permit2), type(uint256).max);
        token1.approve(address(permit2), type(uint256).max);
        permit2.approve(address(token0), address(posm), type(uint160).max, type(uint48).max);
        permit2.approve(address(token1), address(posm), type(uint160).max, type(uint48).max);
    }

    // ------------------------------------------------------------------ R1: multi-pool approval

    function test_MultiPoolLegsAuthorizedForOneExecution() public {
        bytes32 executionId = _openTwoPoolMint();
        (bool firstOk,) = _authorized(executionId, poolA, int256(LIQUIDITY));
        (bool secondOk,) = _authorized(executionId, poolB, int256(LIQUIDITY));
        assertTrue(firstOk, "pool A leg not authorized");
        assertTrue(secondOk, "pool B leg not authorized");
        vm.prank(portfolioVault);
        registry.closeExecution();
    }

    function test_MultiPoolMintRunsThroughHookInOneBatch() public {
        bytes32 executionId = _openTwoPoolMint();
        uint256 firstTokenId = posm.nextTokenId();
        vm.recordLogs();
        posm.modifyLiquidities(_twoPoolMintCalldata(executionId), block.timestamp);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(posm.ownerOf(firstTokenId), address(this));
        assertEq(posm.ownerOf(firstTokenId + 1), address(this));
        assertEq(posm.getPositionLiquidity(firstTokenId), LIQUIDITY);
        assertEq(posm.getPositionLiquidity(firstTokenId + 1), LIQUIDITY);
        assertEq(_authorizedCallbacks(logs, executionId), 2, "expected one hook approval per pool");

        vm.prank(portfolioVault);
        registry.closeExecution();
        assertFalse(registry.executionOf(portfolioVault).open, "execution not closed");
    }

    // ------------------------------------------------------------------ R1: replay rejection

    function test_ClosedExecutionCannotBeReplayed() public {
        bytes32 executionId = _openTwoPoolMint();
        posm.modifyLiquidities(_twoPoolMintCalldata(executionId), block.timestamp);
        vm.prank(portfolioVault);
        registry.closeExecution();

        bytes memory unlockData = _twoPoolMintCalldata(executionId);
        (bool ok, bytes memory revertData) =
            address(posm).call(abi.encodeCall(posm.modifyLiquidities, (unlockData, block.timestamp)));
        assertFalse(ok, "replayed execution must revert");
        _assertHookRejection(revertData, IHooks.beforeAddLiquidity.selector);
    }

    function test_ReplayIsRejectedEvenWithSameLegs() public {
        bytes32 firstId = _openTwoPoolMint();
        _runMint(firstId);
        vm.prank(portfolioVault);
        registry.closeExecution();

        // Re-open with identical legs: the new execution id is different, the old one stays dead.
        bytes32 secondId = _openTwoPoolMint();
        vm.prank(portfolioVault);
        registry.closeExecution();

        (bool ok,) = _authorized(firstId, poolA, int256(LIQUIDITY));
        assertFalse(ok, "old execution id must not authorize");
        (bool newOk,) = _authorized(secondId, poolA, int256(LIQUIDITY));
        assertFalse(newOk, "closed new execution must not authorize");
    }

    function test_UndeclaredPoolLegIsRejected() public {
        bytes32 executionId = _openTwoPoolMint();
        LiquidityOperation memory operation = LiquidityOperation({
            vault: portfolioVault,
            poolId: poolA.toId(),
            action: LiquidityAction.InitialMint,
            executionId: executionId,
            tickLower: TICK_LOWER,
            tickUpper: TICK_UPPER,
            liquidityDelta: int256(LIQUIDITY) + 1
        });
        assertFalse(registry.isLiquidityOperationAuthorized(operation), "undeclared delta authorized");
        vm.prank(portfolioVault);
        registry.closeExecution();
    }

    function test_OpenExecutionWithDuplicateLegsReverts() public {
        PortfolioTypes.Leg[] memory legs = new PortfolioTypes.Leg[](2);
        legs[0] = PortfolioTypes.Leg(poolA.toId(), TICK_LOWER, TICK_UPPER, int256(LIQUIDITY));
        legs[1] = PortfolioTypes.Leg(poolA.toId(), TICK_LOWER, TICK_UPPER, int256(LIQUIDITY));

        vm.prank(portfolioVault);
        vm.expectRevert(abi.encodeWithSelector(PortfolioAuthorizationRegistry.DuplicateLeg.selector, 1));
        registry.openExecution(LiquidityAction.InitialMint, legs);
    }

    function test_UnsupportedPoolCannotBeAuthorized() public {
        PoolKey memory unsupported =
            PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 10_000, 200, IHooks(address(hook)));
        PortfolioTypes.Leg[] memory legs = new PortfolioTypes.Leg[](1);
        legs[0] = PortfolioTypes.Leg(unsupported.toId(), TICK_LOWER, TICK_UPPER, int256(LIQUIDITY));

                vm.prank(portfolioVault);
        vm.expectRevert(
            abi.encodeWithSelector(IPortfolioRegistry.UnsupportedPool.selector, unsupported.toId())
        );
        registry.openExecution(LiquidityAction.InitialMint, legs);
    }

    function test_OnlyRegisteredPortfolioCanOpenExecution() public {
        PortfolioTypes.Leg[] memory legs = new PortfolioTypes.Leg[](1);
        legs[0] = PortfolioTypes.Leg(poolA.toId(), TICK_LOWER, TICK_UPPER, int256(LIQUIDITY));

        vm.prank(address(0xBEEF));
        vm.expectRevert(abi.encodeWithSelector(PortfolioAuthorizationRegistry.NotPortfolio.selector, address(0xBEEF)));
        registry.openExecution(LiquidityAction.InitialMint, legs);
    }

    // ------------------------------------------------------------------ helpers

    function _runMint(bytes32 executionId) private {
        posm.modifyLiquidities(_twoPoolMintCalldata(executionId), block.timestamp);
    }

    function _openTwoPoolMint() private returns (bytes32 executionId) {
        PortfolioTypes.Leg[] memory legs = new PortfolioTypes.Leg[](2);
        legs[0] = PortfolioTypes.Leg(poolA.toId(), TICK_LOWER, TICK_UPPER, int256(LIQUIDITY));
        legs[1] = PortfolioTypes.Leg(poolB.toId(), TICK_LOWER, TICK_UPPER, int256(LIQUIDITY));
        vm.prank(portfolioVault);
        executionId = registry.openExecution(LiquidityAction.InitialMint, legs);
    }

    function _authorized(bytes32 executionId, PoolKey memory key, int256 delta)
        private
        view
        returns (bool ok, bytes4 reason)
    {
        LiquidityOperation memory operation = LiquidityOperation({
            vault: portfolioVault,
            poolId: key.toId(),
            action: LiquidityAction.InitialMint,
            executionId: executionId,
            tickLower: TICK_LOWER,
            tickUpper: TICK_UPPER,
            liquidityDelta: delta
        });
        return (registry.isLiquidityOperationAuthorized(operation), bytes4(0));
    }

    function _twoPoolMintCalldata(bytes32 executionId) private view returns (bytes memory) {
        bytes memory hookData = abi.encode(portfolioVault, executionId, uint8(LiquidityAction.InitialMint));
        bytes memory actions = abi.encodePacked(
            uint8(Actions.MINT_POSITION),
            uint8(Actions.MINT_POSITION),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](6);
        params[0] = abi.encode(
            poolA, TICK_LOWER, TICK_UPPER, LIQUIDITY, type(uint128).max, type(uint128).max, address(this), hookData
        );
        params[1] = abi.encode(
            poolB, TICK_LOWER, TICK_UPPER, LIQUIDITY, type(uint128).max, type(uint128).max, address(this), hookData
        );
        params[2] = abi.encode(poolA.currency0);
        params[3] = abi.encode(poolA.currency1);
        params[4] = abi.encode(poolB.currency0);
        params[5] = abi.encode(poolB.currency1);
        return abi.encode(actions, params);
    }

    function _authorizedCallbacks(Vm.Log[] memory logs, bytes32 executionId) private view returns (uint256 count) {
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory entry = logs[i];
            if (entry.emitter != address(hook) || entry.topics[0] != AUTHORIZED_EVENT_SIG) continue;
            (, bytes32 loggedId,,,) = abi.decode(entry.data, (uint8, bytes32, int24, int24, int256));
            if (loggedId == executionId) ++count;
        }
    }

    function _assertHookRejection(bytes memory revertData, bytes4 callbackSelector) private view {
        (address target, bytes4 selector, bytes memory reason,) =
            abi.decode(_stripSelector(revertData), (address, bytes4, bytes, bytes));
        assertEq(target, address(hook), "wrapped error target");
        assertEq(selector, callbackSelector, "wrapped callback selector");
        assertEq(bytes4(reason), RebalanceXHook.LiquidityModificationNotAuthorized.selector, "hook error");
    }

    function _stripSelector(bytes memory data) private pure returns (bytes memory payload) {
        payload = new bytes(data.length - 4);
        for (uint256 i; i < payload.length; ++i) {
            payload[i] = data[i + 4];
        }
    }
}
