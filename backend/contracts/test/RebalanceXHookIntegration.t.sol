// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolManager} from "v4-core/src/PoolManager.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";
import {PositionManager} from "v4-periphery/src/PositionManager.sol";
import {IPositionDescriptor} from "v4-periphery/src/interfaces/IPositionDescriptor.sol";
import {IWETH9} from "v4-periphery/src/interfaces/external/IWETH9.sol";
import {Actions} from "v4-periphery/src/libraries/Actions.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {DeployPermit2} from "permit2/test/utils/DeployPermit2.sol";
import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {LiquidityAction, LiquidityOperation} from "../src/interfaces/IRebalanceXAuthorization.sol";
import {MockAuthorization} from "./mocks/MockAuthorization.sol";

/// @notice Exercises the hook through the real v4 PoolManager + PositionManager path.
contract RebalanceXHookIntegrationTest is Test {
    using StateLibrary for IPoolManager;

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
    MockERC20 tokenA;
    MockERC20 tokenB;
    MockERC20 token0;
    MockERC20 token1;
    MockAuthorization authorization;
    RebalanceXHook hook;
    PoolKey key;

    bytes32 salt;

    function setUp() public {
        manager = new PoolManager(address(this));
        // Permit2 is pinned to solc 0.8.17 upstream, so deploy its canonical bytecode instead of
        // pulling it into this workspace's 0.8.26 compilation.
        permit2 = IAllowanceTransfer(new DeployPermit2().deployPermit2());
        posm = new PositionManager(
            IPoolManager(address(manager)), permit2, 100_000, IPositionDescriptor(address(0)), IWETH9(address(0))
        );

        tokenA = new MockERC20("RebalanceX Token A", "RXA", 18);
        tokenB = new MockERC20("RebalanceX Token B", "RXB", 18);
        (token0, token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);

        authorization = new MockAuthorization();

        bytes memory constructorArgs = abi.encode(address(manager), address(posm), address(authorization));
        (address minedAddress, bytes32 minedSalt) =
            HookMiner.find(address(this), PERMISSION_FLAGS, type(RebalanceXHook).creationCode, constructorArgs);
        salt = minedSalt;
        hook = new RebalanceXHook{salt: minedSalt}(IPoolManager(address(manager)), address(posm), authorization);
        assertEq(address(hook), minedAddress, "hook not deployed at mined address");

        key = PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });

        authorization.setSupportedPool(key.toId(), true);
        authorization.setRegisteredVault(address(this), true);

        manager.initialize(key, SQRT_PRICE_1_1);

        token0.mint(address(this), 1e24);
        token1.mint(address(this), 1e24);
        // PositionManager settles ERC20 deltas through Permit2.
        token0.approve(address(permit2), type(uint256).max);
        token1.approve(address(permit2), type(uint256).max);
        permit2.approve(address(token0), address(posm), type(uint160).max, type(uint48).max);
        permit2.approve(address(token1), address(posm), type(uint160).max, type(uint48).max);
    }

    // ------------------------------------------------------------------ deployment evidence

    function test_HookDeployedAtMinedAddressWithMatchingPermissions() public view {
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, PERMISSION_FLAGS, "address bits");
        Hooks.validateHookPermissions(IHooks(address(hook)), hook.getHookPermissions());
        assertEq(address(hook.POOL_MANAGER()), address(manager));
        assertEq(hook.POSITION_MANAGER(), address(posm));
        assertEq(address(hook.AUTHORIZATION()), address(authorization));
        assertEq(address(posm.poolManager()), address(manager));
    }

    function test_DeploymentEvidence() public view {
        console2.log("PoolManager", address(manager));
        console2.log("Permit2", address(permit2));
        console2.log("PositionManager", address(posm));
        console2.log("RebalanceXHook", address(hook));
        console2.log("hook salt");
        console2.logBytes32(salt);
        console2.log("token0", address(token0));
        console2.log("token1", address(token1));
        console2.log("poolId");
        console2.logBytes32(PoolId.unwrap(key.toId()));
        console2.log("hookAddressFlags", uint160(address(hook)) & Hooks.ALL_HOOK_MASK);
    }

    function test_PoolInitializedWithHookInPoolKey() public view {
        assertEq(address(key.hooks), address(hook));
        (uint160 sqrtPriceX96, int24 tick,,) = IPoolManager(address(manager)).getSlot0(key.toId());
        assertEq(sqrtPriceX96, SQRT_PRICE_1_1);
        assertEq(tick, 0);
    }

    // ------------------------------------------------------------------ permitted operations

    function test_AuthorizedInitialMintThroughPositionManager() public {
        bytes32 executionId = keccak256("initial-mint");
        _authorize(executionId, LiquidityAction.InitialMint, int256(LIQUIDITY), true);

        uint256 tokenId = posm.nextTokenId();
        vm.recordLogs();
        posm.modifyLiquidities(_mintCalldata(executionId, LiquidityAction.InitialMint, LIQUIDITY), block.timestamp);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        _assertHookCallback(logs, executionId, LiquidityAction.InitialMint, int256(LIQUIDITY));
        assertEq(posm.ownerOf(tokenId), address(this));
        assertEq(posm.getPositionLiquidity(tokenId), LIQUIDITY);
    }

    function test_AuthorizedExitRemovalThroughPositionManager() public {
        uint256 tokenId = _openPosition(keccak256("initial-mint"));

        bytes32 exitId = keccak256("emergency-exit");
        _authorize(exitId, LiquidityAction.Exit, -int256(LIQUIDITY), true);

        vm.recordLogs();
        posm.modifyLiquidities(_decreaseCalldata(tokenId, exitId, LiquidityAction.Exit, LIQUIDITY), block.timestamp);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        _assertHookCallback(logs, exitId, LiquidityAction.Exit, -int256(LIQUIDITY));
        assertEq(posm.getPositionLiquidity(tokenId), 0);
    }

    // ------------------------------------------------------------------ rejections

    function test_UnauthorizedAdditionRevertsThroughPoolManager() public {
        bytes32 executionId = keccak256("unapproved-mint");
        // No authorization registered for this execution.
        _expectHookRejection(
            _mintCalldata(executionId, LiquidityAction.InitialMint, LIQUIDITY),
            IHooks.beforeAddLiquidity.selector,
            RebalanceXHook.LiquidityModificationNotAuthorized.selector
        );
    }

    function test_ExitAuthorizationCannotAddLiquidity() public {
        bytes32 executionId = keccak256("exit-as-add");
        _authorize(executionId, LiquidityAction.Exit, int256(LIQUIDITY), true);

        _expectHookRejection(
            _mintCalldata(executionId, LiquidityAction.Exit, LIQUIDITY),
            IHooks.beforeAddLiquidity.selector,
            RebalanceXHook.ActionNotAllowed.selector
        );
    }

    function test_UnauthorizedRemovalRevertsThroughPoolManager() public {
        uint256 tokenId = _openPosition(keccak256("initial-mint"));
        bytes32 exitId = keccak256("unapproved-exit");

        _expectHookRejection(
            _decreaseCalldata(tokenId, exitId, LiquidityAction.Exit, LIQUIDITY),
            IHooks.beforeRemoveLiquidity.selector,
            RebalanceXHook.LiquidityModificationNotAuthorized.selector
        );
    }

    /// @dev A direct PoolManager call bypasses the PositionManager, so the hook rejects the sender
    ///      even when the registry would authorize the operation.
    function test_DirectPoolManagerCallIsRejected() public {
        bytes32 executionId = keccak256("direct-call");
        _authorize(executionId, LiquidityAction.InitialMint, int256(LIQUIDITY), true);

        ModifyLiquidityParams memory params = ModifyLiquidityParams({
            tickLower: TICK_LOWER, tickUpper: TICK_UPPER, liquidityDelta: int256(LIQUIDITY), salt: bytes32(0)
        });

        vm.expectRevert();
        manager.modifyLiquidity(key, params, abi.encode(address(this), executionId, LiquidityAction.InitialMint));
    }

    // ------------------------------------------------------------------ helpers

    function _authorize(bytes32 executionId, LiquidityAction action, int256 delta, bool allowed) internal {
        authorization.setOperationAuthorized(
            LiquidityOperation({
                vault: address(this),
                poolId: key.toId(),
                action: action,
                executionId: executionId,
                tickLower: TICK_LOWER,
                tickUpper: TICK_UPPER,
                liquidityDelta: delta
            }),
            allowed
        );
    }

    function _mintCalldata(bytes32 executionId, LiquidityAction action, uint256 liquidity)
        internal
        view
        returns (bytes memory)
    {
        bytes memory hookData = abi.encode(address(this), executionId, action);
        bytes memory actions = abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(
            key, TICK_LOWER, TICK_UPPER, liquidity, type(uint128).max, type(uint128).max, address(this), hookData
        );
        params[1] = abi.encode(key.currency0, key.currency1);
        return abi.encode(actions, params);
    }

    function _decreaseCalldata(uint256 tokenId, bytes32 executionId, LiquidityAction action, uint256 liquidity)
        internal
        view
        returns (bytes memory)
    {
        bytes memory hookData = abi.encode(address(this), executionId, action);
        bytes memory actions = abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(tokenId, liquidity, uint128(0), uint128(0), hookData);
        params[1] = abi.encode(key.currency0, key.currency1, address(this));
        return abi.encode(actions, params);
    }

    function _openPosition(bytes32 executionId) internal returns (uint256 tokenId) {
        _authorize(executionId, LiquidityAction.InitialMint, int256(LIQUIDITY), true);
        tokenId = posm.nextTokenId();
        posm.modifyLiquidities(_mintCalldata(executionId, LiquidityAction.InitialMint, LIQUIDITY), block.timestamp);
    }

    function _expectHookRejection(bytes memory unlockData, bytes4 callbackSelector, bytes4 hookError) internal {
        (bool ok, bytes memory revertData) =
            address(posm).call(abi.encodeCall(posm.modifyLiquidities, (unlockData, block.timestamp)));
        assertFalse(ok, "operation should be rejected");

        (address target, bytes4 selector, bytes memory reason, bytes memory details) =
            abi.decode(_stripSelector(revertData), (address, bytes4, bytes, bytes));
        assertEq(target, address(hook), "wrapped error target");
        assertEq(selector, callbackSelector, "wrapped callback selector");
        assertEq(bytes4(reason), hookError, "hook error");
        assertEq(details.length, 4, "wrapped context length");
    }

    function _assertHookCallback(
        Vm.Log[] memory logs,
        bytes32 executionId,
        LiquidityAction action,
        int256 expectedDelta
    ) internal view {
        for (uint256 i; i < logs.length; i++) {
            Vm.Log memory entry = logs[i];
            if (entry.emitter != address(hook) || entry.topics[0] != AUTHORIZED_EVENT_SIG) continue;

            assertEq(address(uint160(uint256(entry.topics[1]))), address(this), "callback vault");
            assertEq(entry.topics[2], PoolId.unwrap(key.toId()), "callback poolId");

            (uint8 loggedAction, bytes32 loggedExecutionId, int24 loggedLower, int24 loggedUpper, int256 loggedDelta) =
                abi.decode(entry.data, (uint8, bytes32, int24, int24, int256));
            assertEq(loggedAction, uint8(action), "callback action");
            assertEq(loggedExecutionId, executionId, "callback executionId");
            assertEq(loggedLower, TICK_LOWER, "callback tickLower");
            assertEq(loggedUpper, TICK_UPPER, "callback tickUpper");
            assertEq(loggedDelta, expectedDelta, "callback liquidityDelta");
            return;
        }
        revert("hook callback event not emitted");
    }

    function _stripSelector(bytes memory data) internal pure returns (bytes memory payload) {
        payload = new bytes(data.length - 4);
        for (uint256 i; i < payload.length; i++) {
            payload[i] = data[i + 4];
        }
    }
}
