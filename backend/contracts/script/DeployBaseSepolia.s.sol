// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {StateView} from "v4-periphery/src/lens/StateView.sol";

import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {PositionVaultFactory} from "../src/PositionVaultFactory.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {RewardEscrow} from "../src/RewardEscrow.sol";
import {KeeperRegistry} from "../src/KeeperRegistry.sol";
import {RebalanceCoordinator} from "../src/RebalanceCoordinator.sol";

/// @notice Base Sepolia deployment of the RebalanceX contracts against the official Uniswap v4
///         deployment. No demo tokens are deployed and Permit2 is not installed: the canonical
///         Permit2 and the official PoolManager / PositionManager / StateView are used as-is.
///
/// @dev The pool is the live USDC/WETH 0.30 % pair. The script initializes it with the RebalanceX
///      hook at a 1 WETH = 3,000 USDC price but does not seed liquidity: this deployer holds no
///      testnet USDC, and adding a position requires both currencies. LP onboarding is therefore a
///      separate, user-funded step; the deployment manifest records `seeded: false`.
///
///      Run with:
///        BASE_SEPOLIA_RPC_URL=... DEPLOYER_PRIVATE_KEY=... \
///        forge script script/DeployBaseSepolia.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
contract DeployBaseSepolia is Script {
    using PoolIdLibrary for PoolKey;

    // Official Uniswap v4 deployment on Base Sepolia (chain id 84532), verified on chain.
    address constant POOL_MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address constant POSITION_MANAGER = 0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80;
    address constant STATE_VIEW = 0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;

    // Base Sepolia canonical test assets.
    address constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e; // 6 decimals
    address constant WETH = 0x4200000000000000000000000000000000000006; // 18 decimals

    uint24 constant FEE = 3000;
    int24 constant TICK_SPACING = 60;
    uint256 constant KEEPER_MIN_STAKE = 0.01 ether; // WETH bond, low enough for a testnet keeper
    uint32 constant UNSTAKE_COOLDOWN = 600;
    uint16 constant EXPIRY_PENALTY_BPS = 500;
    uint32 constant EXECUTION_WINDOW = 1800;

    // 1 WETH = 3,000 USDC -> raw price (token1 per token0) = 1e18 / 3e9 = 3.3333e8? See _sqrtPrice.
    int24 constant INITIAL_TICK = 334_380;

    uint160 constant HOOK_FLAGS = Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG;
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    struct Deployment {
        address poolManager;
        address permit2;
        address positionManager;
        address stateView;
        address factory;
        address hook;
        address mandateRegistry;
        address rewardEscrow;
        address keeperRegistry;
        address coordinator;
        address token0;
        address token1;
        bytes32 poolId;
        uint256 deployBlock;
    }

    function run() external returns (Deployment memory d) {
        uint256 deployerKey = _deployerKey();
        address deployer = vm.addr(deployerKey);
        d.deployBlock = block.number;
        d.poolManager = POOL_MANAGER;
        d.positionManager = POSITION_MANAGER;
        d.stateView = STATE_VIEW;
        d.permit2 = PERMIT2;
        d.token0 = USDC;
        d.token1 = WETH;

        require(Currency.unwrap(Currency.wrap(d.token0)) < Currency.unwrap(Currency.wrap(d.token1)), "token order");

        vm.startBroadcast(deployerKey);

        PositionVaultFactory factory = new PositionVaultFactory(POOL_MANAGER, POSITION_MANAGER, PERMIT2);
        d.factory = address(factory);

        d.hook = _deployHook(factory);
        factory.setHook(d.hook);

        PoolKey memory key = _poolKey(d.hook);
        d.poolId = PoolId.unwrap(key.toId());
        factory.setPoolSupport(key, true);

        MandateRegistry mandateRegistry = new MandateRegistry(d.factory);
        d.mandateRegistry = address(mandateRegistry);
        factory.setMandateRegistry(d.mandateRegistry);

        // Reward and bond token: WETH. No demo token is deployed.
        d.rewardEscrow = address(new RewardEscrow(WETH, d.mandateRegistry));
        d.keeperRegistry =
            address(new KeeperRegistry(WETH, KEEPER_MIN_STAKE, UNSTAKE_COOLDOWN, EXPIRY_PENALTY_BPS, deployer));

        RebalanceCoordinator coordinator =
            new RebalanceCoordinator(d.mandateRegistry, d.keeperRegistry, d.rewardEscrow, POOL_MANAGER);
        d.coordinator = address(coordinator);
        KeeperRegistry(d.keeperRegistry).setOperator(d.coordinator, true);
        coordinator.setExecutionWindow(EXECUTION_WINDOW);

        // The pool is new because the hook is part of the pool key. Initialize only if empty, so the
        // script is safe to re-run after a partial deployment.
        (uint160 sqrtPriceX96,,,) = StateView(STATE_VIEW).getSlot0(PoolId.wrap(d.poolId));
        if (sqrtPriceX96 == 0) {
            IPoolManager(POOL_MANAGER).initialize(key, TickMath.getSqrtPriceAtTick(INITIAL_TICK));
        }

        vm.stopBroadcast();

        _writeDeployment(d);

        console2.log("chainId           ", block.chainid);
        console2.log("factory           ", d.factory);
        console2.log("hook              ", d.hook);
        console2.log("mandateRegistry   ", d.mandateRegistry);
        console2.log("rewardEscrow      ", d.rewardEscrow);
        console2.log("keeperRegistry    ", d.keeperRegistry);
        console2.log("coordinator       ", d.coordinator);
        console2.log("token0 (USDC)     ", d.token0);
        console2.log("token1 (WETH)     ", d.token1);
        console2.log("deployBlock       ", d.deployBlock);
    }

    /// @dev Accepts the key with or without a 0x prefix; .env files frequently store the bare hex.
    function _deployerKey() private view returns (uint256) {
        string memory raw = vm.envString("DEPLOYER_PRIVATE_KEY");
        if (bytes(raw).length == 64) return vm.parseUint(string.concat("0x", raw));
        return vm.parseUint(raw);
    }

    function _deployHook(PositionVaultFactory factory) private returns (address) {
        bytes memory constructorArgs = abi.encode(POOL_MANAGER, POSITION_MANAGER, address(factory));
        (address minedHook, bytes32 hookSalt) =
            HookMiner.find(CREATE2_DEPLOYER, HOOK_FLAGS, type(RebalanceXHook).creationCode, constructorArgs);
        RebalanceXHook hook = new RebalanceXHook{salt: hookSalt}(IPoolManager(POOL_MANAGER), POSITION_MANAGER, factory);
        require(address(hook) == minedHook, "hook not mined at expected address");
        return address(hook);
    }

    function _poolKey(address hook) private pure returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(USDC),
            currency1: Currency.wrap(WETH),
            fee: FEE,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(hook)
        });
    }

    function _writeDeployment(Deployment memory d) private {
        string memory obj = "deployment";
        vm.serializeUint(obj, "chainId", block.chainid);
        vm.serializeString(obj, "network", "base-sepolia");
        vm.serializeUint(obj, "deployBlock", d.deployBlock);
        vm.serializeBool(obj, "seeded", false);
        vm.serializeAddress(obj, "poolManager", d.poolManager);
        vm.serializeAddress(obj, "permit2", d.permit2);
        vm.serializeAddress(obj, "positionManager", d.positionManager);
        vm.serializeAddress(obj, "stateView", d.stateView);
        vm.serializeAddress(obj, "factory", d.factory);
        vm.serializeAddress(obj, "hook", d.hook);
        vm.serializeAddress(obj, "mandateRegistry", d.mandateRegistry);
        vm.serializeAddress(obj, "rewardEscrow", d.rewardEscrow);
        vm.serializeAddress(obj, "keeperRegistry", d.keeperRegistry);
        vm.serializeAddress(obj, "coordinator", d.coordinator);
        vm.serializeAddress(obj, "token0", d.token0);
        vm.serializeAddress(obj, "token1", d.token1);
        vm.serializeBytes32(obj, "poolId", d.poolId);
        vm.serializeInt(obj, "tickSpacing", int256(TICK_SPACING));
        vm.serializeUint(obj, "fee", uint256(FEE));
        string memory json = vm.serializeUint(obj, "deployedAt", block.timestamp);
        vm.writeJson(json, "deployments/base-sepolia.json");
    }
}
