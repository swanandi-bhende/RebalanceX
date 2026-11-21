// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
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
import {StateView} from "v4-periphery/src/lens/StateView.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {PoolSwapTest} from "v4-core/src/test/PoolSwapTest.sol";

import {RebalanceXHook} from "../src/RebalanceXHook.sol";
import {PositionVaultFactory} from "../src/PositionVaultFactory.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {RewardEscrow} from "../src/RewardEscrow.sol";
import {KeeperRegistry} from "../src/KeeperRegistry.sol";
import {RebalanceCoordinator} from "../src/RebalanceCoordinator.sol";
import {PositionVault} from "../src/PositionVault.sol";
import {IMandateRegistry} from "../src/interfaces/IMandateRegistry.sol";

/// @notice One-shot local deployment + seeding for the anvil demo.
/// @dev Anvil's well-known development keys. They are public test constants; this script must only
///      ever run against a throwaway local chain.
///      account #0 deployer/admin, #1 LP, #2..#4 keepers.
contract DeployLocal is Script {
    uint256 constant DEPLOYER_KEY = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    uint256 constant LP_KEY = 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d;
    uint256 constant KEEPER_ALPHA_KEY = 0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a;
    uint256 constant KEEPER_BETA_KEY = 0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6;
    uint256 constant KEEPER_GAMMA_KEY = 0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a;

    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    int24 constant TICK_SPACING = 60;
    uint24 constant FEE = 3000;
    uint160 constant HOOK_FLAGS = Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG;

    uint128 constant INITIAL_LIQUIDITY = 1e18;
    uint256 constant LP_DEPOSIT = 1e21;
    uint256 constant MAX_AMOUNT = 1e21;
    uint256 constant MAX_KEEPER_REWARD = 1e18;
    uint256 constant ESCROW_FUNDING = 5e18;
    uint256 constant KEEPER_MIN_STAKE = 5e18;
    uint256 constant KEEPER_TOKEN_GRANT = 1e21;
    uint256 constant LP_TOKEN_GRANT = 1e24;

    using PoolIdLibrary for PoolKey;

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
        address swapRouter;
        address token0;
        address token1;
        address vault;
        address swapRouterUnused;
        bytes32 poolId;
        bytes32 mandateId;
        uint256 deployBlock;
    }

    function run() external returns (Deployment memory d) {
        d.deployBlock = block.number;
        d.mandateId = keccak256("rebalancex-local-demo-mandate");

        _deployInfrastructure(d);
        _seed(d);

        _writeDeployment(d);

        console2.log("poolManager       ", d.poolManager);
        console2.log("positionManager   ", d.positionManager);
        console2.log("stateView         ", d.stateView);
        console2.log("factory           ", d.factory);
        console2.log("hook              ", d.hook);
        console2.log("mandateRegistry   ", d.mandateRegistry);
        console2.log("rewardEscrow      ", d.rewardEscrow);
        console2.log("keeperRegistry    ", d.keeperRegistry);
        console2.log("coordinator       ", d.coordinator);
        console2.log("vault             ", d.vault);
        console2.log("token0            ", d.token0);
        console2.log("token1            ", d.token1);
        console2.log("deployBlock       ", d.deployBlock);
    }

    function _deployInfrastructure(Deployment memory d) private {
        address deployer = vm.addr(DEPLOYER_KEY);
        vm.startBroadcast(DEPLOYER_KEY);

        MockERC20 tokenA = new MockERC20("RebalanceX Token A", "RXA", 18);
        MockERC20 tokenB = new MockERC20("RebalanceX Token B", "RXB", 18);
        (MockERC20 token0, MockERC20 token1) =
            address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);
        d.token0 = address(token0);
        d.token1 = address(token1);

        d.poolManager = address(new PoolManager(deployer));
        // PositionManager settles through Permit2; anvil gets the canonical deployment via setCode so
        // the address matches production and the bytecode does not need recompiling at 0.8.17.
        _installPermit2();
        d.permit2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
        d.positionManager = address(
            new PositionManager(
                IPoolManager(d.poolManager),
                IAllowanceTransfer(d.permit2),
                100_000,
                IPositionDescriptor(address(0)),
                IWETH9(address(0))
            )
        );
        d.stateView = address(new StateView(IPoolManager(d.poolManager)));
        d.swapRouter = address(new PoolSwapTest(IPoolManager(d.poolManager)));

        PositionVaultFactory factory =
            new PositionVaultFactory(d.poolManager, d.positionManager, d.permit2);
        d.factory = address(factory);
        d.hook = _deployHook(factory);

        PoolKey memory key = _poolKey(d);
        d.poolId = PoolId.unwrap(key.toId());

        factory.setHook(d.hook);
        factory.setPoolSupport(key, true);

        MandateRegistry mandateRegistry = new MandateRegistry(d.factory);
        d.mandateRegistry = address(mandateRegistry);
        factory.setMandateRegistry(d.mandateRegistry);

        d.rewardEscrow = address(new RewardEscrow(d.token0, d.mandateRegistry));
        d.keeperRegistry = address(new KeeperRegistry(d.token0, KEEPER_MIN_STAKE, 600, 500, deployer));

        RebalanceCoordinator coordinator =
            new RebalanceCoordinator(d.mandateRegistry, d.keeperRegistry, d.rewardEscrow, d.poolManager);
        d.coordinator = address(coordinator);
        KeeperRegistry(d.keeperRegistry).setOperator(d.coordinator, true);
        coordinator.setExecutionWindow(300);

        IPoolManager(d.poolManager).initialize(key, SQRT_PRICE_1_1);

        token0.mint(vm.addr(LP_KEY), LP_TOKEN_GRANT);
        token1.mint(vm.addr(LP_KEY), LP_TOKEN_GRANT);
        address[3] memory keepers = [vm.addr(KEEPER_ALPHA_KEY), vm.addr(KEEPER_BETA_KEY), vm.addr(KEEPER_GAMMA_KEY)];
        for (uint256 i; i < keepers.length; ++i) {
            token0.mint(keepers[i], KEEPER_TOKEN_GRANT);
            token1.mint(keepers[i], KEEPER_TOKEN_GRANT);
        }

        vm.stopBroadcast();
    }

    function _deployHook(PositionVaultFactory factory) private returns (address) {
        // Foundry broadcasts CREATE2 deployments through the canonical deterministic deployer, so the
        // mined address must be derived from that factory, not from the sending account.
        address deployer = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
        bytes memory constructorArgs = abi.encode(factory.poolManager(), factory.positionManager(), address(factory));
        (address minedHook, bytes32 hookSalt) =
            HookMiner.find(deployer, HOOK_FLAGS, type(RebalanceXHook).creationCode, constructorArgs);
        RebalanceXHook hook =
            new RebalanceXHook{salt: hookSalt}(IPoolManager(factory.poolManager()), factory.positionManager(), factory);
        require(address(hook) == minedHook, "hook not mined at expected address");
        return address(hook);
    }

    function _seed(Deployment memory d) private {
        PoolKey memory key = _poolKey(d);
        MockERC20 token0 = MockERC20(d.token0);
        MockERC20 token1 = MockERC20(d.token1);

        vm.startBroadcast(LP_KEY);
        token0.approve(d.permit2, type(uint256).max);
        token1.approve(d.permit2, type(uint256).max);
        IAllowanceTransfer(d.permit2).approve(d.token0, d.positionManager, type(uint160).max, type(uint48).max);
        IAllowanceTransfer(d.permit2).approve(d.token1, d.positionManager, type(uint160).max, type(uint48).max);

        PositionVault vault = PositionVaultFactory(d.factory).createVault(key, d.mandateId, d.coordinator);
        d.vault = address(vault);
        token0.approve(d.vault, type(uint256).max);
        token1.approve(d.vault, type(uint256).max);
        vault.deposit(LP_DEPOSIT, LP_DEPOSIT);

        MandateRegistry(d.mandateRegistry).createMandate(d.vault, _defaultMandateParams());
        vault.initializePosition(
            -600,
            600,
            INITIAL_LIQUIDITY,
            uint128(MAX_AMOUNT),
            uint128(MAX_AMOUNT),
            uint64(block.timestamp + 600)
        );

        token0.approve(d.rewardEscrow, type(uint256).max);
        RewardEscrow(d.rewardEscrow).deposit(d.mandateId, ESCROW_FUNDING);
        vm.stopBroadcast();

        _registerKeepers(d);
    }

    function _registerKeepers(Deployment memory d) private {
        uint256[3] memory keys = [KEEPER_ALPHA_KEY, KEEPER_BETA_KEY, KEEPER_GAMMA_KEY];
        for (uint256 i; i < keys.length; ++i) {
            vm.startBroadcast(keys[i]);
            MockERC20(d.token0).approve(d.keeperRegistry, type(uint256).max);
            KeeperRegistry(d.keeperRegistry).register(KEEPER_MIN_STAKE);
            vm.stopBroadcast();
        }
    }

    function _poolKey(Deployment memory d) private pure returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(d.token0),
            currency1: Currency.wrap(d.token1),
            fee: FEE,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(d.hook)
        });
    }

    /// @dev Permit2 is pinned to solc 0.8.17 upstream, so its canonical runtime bytecode (extracted
    ///      from permit2/test/utils/DeployPermit2.sol) is installed with anvil_setCode instead of
    ///      recompiling it. Local chains only.
    function _installPermit2() private {
        string memory runtime = vm.readFile("script/permit2-runtime.hex");
        vm.rpc(
            "anvil_setCode",
            string.concat("[\"0x000000000022D473030F116dDEE9F6B43aC78BA3\",\"", runtime, "\"]")
        );
    }

    function _defaultMandateParams() private pure returns (IMandateRegistry.MandateParams memory) {
        return IMandateRegistry.MandateParams({
            requireTickContainment: false,
            targetWidth: 1200,
            minWidth: 600,
            maxWidth: 2400,
            maxCenterDeviation: 300,
            triggerBufferTicks: 120,
            maxTickDrift: 60,
            maxSlippageBps: 100,
            maxAmount0: uint128(MAX_AMOUNT),
            maxAmount1: uint128(MAX_AMOUNT),
            maxKeeperReward: MAX_KEEPER_REWARD,
            cooldownSeconds: 60,
            proposalWindowSeconds: 45,
            widthWeight: 250_000,
            centerWeight: 250_000,
            rewardWeight: 500_000
        });
    }

    function _writeDeployment(Deployment memory d) private {
        string memory obj = "deployment";
        vm.serializeUint(obj, "chainId", block.chainid);
        vm.serializeUint(obj, "deployBlock", d.deployBlock);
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
        vm.serializeAddress(obj, "swapRouter", d.swapRouter);
        vm.serializeAddress(obj, "token0", d.token0);
        vm.serializeAddress(obj, "token1", d.token1);
        vm.serializeAddress(obj, "vault", d.vault);
        vm.serializeBytes32(obj, "poolId", d.poolId);
        vm.serializeBytes32(obj, "mandateId", d.mandateId);
        vm.serializeInt(obj, "tickSpacing", int256(TICK_SPACING));
        vm.serializeUint(obj, "fee", uint256(FEE));
        vm.serializeAddress(obj, "keeperAlpha", vm.addr(KEEPER_ALPHA_KEY));
        vm.serializeAddress(obj, "keeperBeta", vm.addr(KEEPER_BETA_KEY));
        vm.serializeAddress(obj, "keeperGamma", vm.addr(KEEPER_GAMMA_KEY));
        vm.serializeAddress(obj, "lp", vm.addr(LP_KEY));
        string memory json = vm.serializeUint(obj, "deployedAt", block.timestamp);
        vm.writeJson(json, "deployments/local.json");
    }
}
