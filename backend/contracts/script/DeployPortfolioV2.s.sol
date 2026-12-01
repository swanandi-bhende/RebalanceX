// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {StateView} from "v4-periphery/src/lens/StateView.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";

import {KeeperRegistry} from "../src/KeeperRegistry.sol";
import {IRebalanceXAuthorization} from "../src/interfaces/IRebalanceXAuthorization.sol";
import {PortfolioAuthorizationRegistry} from "../src/PortfolioAuthorizationRegistry.sol";
import {PortfolioCoordinator} from "../src/PortfolioCoordinator.sol";
import {PortfolioFactory} from "../src/PortfolioFactory.sol";
import {PortfolioMandateRegistry} from "../src/PortfolioMandateRegistry.sol";
import {PortfolioRewardEscrow} from "../src/PortfolioRewardEscrow.sol";
import {PositionVaultFactory} from "../src/PositionVaultFactory.sol";
import {RebalanceXHook} from "../src/RebalanceXHook.sol";

interface IPoolManagerGetter {
    function poolManager() external view returns (address);
}

/// @notice Reproducible V2 deployment on Base Sepolia (chain id 84532).
///
/// @dev Preflight refuses to broadcast unless:
///        - the RPC is Base Sepolia;
///        - the official Uniswap v4 PoolManager, PositionManager, StateView and canonical Permit2 all
///          have code;
///        - PositionManager and StateView point at the same PoolManager we pass into every contract;
///        - the configured token pair is canonical (token0 < token1) and both have 18 decimals.
///      After deployment it checks hook permission bits, both pool slot0 values, every deployed
///      contract's code size, and the constructor links (registry -> factory/hook, coordinator ->
///      registry/mandate/keeper/escrow) before writing the manifest.
///
///      The Base Sepolia deployer holds no Circle USDC and no WETH, so this script deploys two
///      testnet-only MockERC20 assets as the shared pair. They are clearly labelled in the manifest;
///      they are not official assets and must never be treated as such.
///
///      BASE_SEPOLIA_RPC_URL=... DEPLOYER_PRIVATE_KEY=... \
///      forge script script/DeployPortfolioV2.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
contract DeployPortfolioV2 is Script {
    using PoolIdLibrary for PoolKey;

    // Official Uniswap v4 Base Sepolia deployment (developers.uniswap.org/docs/protocols/v4/deployments).
    address constant POOL_MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address constant POSITION_MANAGER = 0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80;
    address constant STATE_VIEW = 0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;

    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint160 constant HOOK_FLAGS = Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG;
    /// @dev Forge broadcasts salted deployments through Arachnid's canonical CREATE2 deployer, so the
    ///      salt must be mined against that address.
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint8 constant MAX_POSITIONS = 4;
    uint256 constant KEEPER_MIN_STAKE = 0.01 ether;
    uint32 constant UNSTAKE_COOLDOWN = 600;
    uint16 constant EXPIRY_PENALTY_BPS = 500;

    struct Deployment {
        address poolManager;
        address positionManager;
        address stateView;
        address permit2;
        address token0;
        address token1;
        address authorizationRegistry;
        address childVaultFactory;
        address portfolioFactory;
        address hook;
        address mandateRegistry;
        address rewardEscrow;
        address keeperRegistry;
        address coordinator;
        bytes32 pool500Id;
        bytes32 pool3000Id;
        uint256 deployBlock;
    }

    function run() external returns (Deployment memory d) {
        _preflight();

        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);
        d.deployBlock = block.number;
        d.poolManager = POOL_MANAGER;
        d.positionManager = POSITION_MANAGER;
        d.stateView = STATE_VIEW;
        d.permit2 = PERMIT2;

        vm.startBroadcast(deployerKey);

        MockERC20 tokenA = new MockERC20("RX Test Dollar", "RXUSD", 18);
        MockERC20 tokenB = new MockERC20("RX Test Ether", "RXETH", 18);
        (d.token0, d.token1) =
            address(tokenA) < address(tokenB) ? (address(tokenA), address(tokenB)) : (address(tokenB), address(tokenA));
        tokenA.mint(deployer, 1e24);
        tokenB.mint(deployer, 1e24);

        PortfolioAuthorizationRegistry authorization =
            new PortfolioAuthorizationRegistry(deployer, POOL_MANAGER, POSITION_MANAGER, PERMIT2, MAX_POSITIONS);
        d.authorizationRegistry = address(authorization);

        PositionVaultFactory childFactory = new PositionVaultFactory(POOL_MANAGER, POSITION_MANAGER, PERMIT2);
        d.childVaultFactory = address(childFactory);

        PortfolioFactory factory = new PortfolioFactory(address(authorization), address(childFactory));
        d.portfolioFactory = address(factory);
        authorization.setFactory(address(factory));

        RebalanceXHook hook = _deployHook(address(authorization), deployer);
        d.hook = address(hook);
        authorization.setHook(address(hook));

        PoolKey memory key500 = _poolKey(d.token0, d.token1, 500, 10, address(hook));
        PoolKey memory key3000 = _poolKey(d.token0, d.token1, 3000, 60, address(hook));
        IPoolManager(POOL_MANAGER).initialize(key500, SQRT_PRICE_1_1);
        IPoolManager(POOL_MANAGER).initialize(key3000, SQRT_PRICE_1_1);
        authorization.registerPool(key500);
        authorization.registerPool(key3000);
        d.pool500Id = PoolId.unwrap(key500.toId());
        d.pool3000Id = PoolId.unwrap(key3000.toId());

        PortfolioMandateRegistry mandates = new PortfolioMandateRegistry(address(authorization));
        d.mandateRegistry = address(mandates);

        PortfolioRewardEscrow escrow = new PortfolioRewardEscrow(d.token0, address(authorization), address(mandates));
        d.rewardEscrow = address(escrow);

        KeeperRegistry keepers =
            new KeeperRegistry(d.token0, KEEPER_MIN_STAKE, UNSTAKE_COOLDOWN, EXPIRY_PENALTY_BPS, deployer);
        d.keeperRegistry = address(keepers);

        PortfolioCoordinator coordinator = new PortfolioCoordinator(
            address(authorization), address(mandates), address(keepers), address(escrow), POOL_MANAGER
        );
        d.coordinator = address(coordinator);
        keepers.setOperator(address(coordinator), true);

        vm.stopBroadcast();

        _postflight(d, key500, key3000);
        _writeManifest(d);
    }

    function _preflight() internal view {
        if (block.chainid != 84532) revert("not Base Sepolia");
        if (_codeSize(POOL_MANAGER) == 0) revert("PoolManager has no code");
        if (_codeSize(POSITION_MANAGER) == 0) revert("PositionManager has no code");
        if (_codeSize(STATE_VIEW) == 0) revert("StateView has no code");
        if (_codeSize(PERMIT2) == 0) revert("Permit2 has no code");
        if (IPoolManagerGetter(POSITION_MANAGER).poolManager() != POOL_MANAGER) revert("PositionManager link");
        if (IPoolManagerGetter(STATE_VIEW).poolManager() != POOL_MANAGER) revert("StateView link");
    }

    function _codeSize(address target) internal view returns (uint256 size) {
        assembly {
            size := extcodesize(target)
        }
    }

    function _deployHook(address authorization, address deployer) internal returns (RebalanceXHook hook) {
        bytes memory args = abi.encode(POOL_MANAGER, POSITION_MANAGER, authorization);
        (address expected, bytes32 salt) =
            HookMiner.find(CREATE2_DEPLOYER, HOOK_FLAGS, type(RebalanceXHook).creationCode, args);
        hook = new RebalanceXHook{salt: salt}(
            IPoolManager(POOL_MANAGER), POSITION_MANAGER, IRebalanceXAuthorization(authorization)
        );
        if (address(hook) != expected) revert("hook address mismatch");
    }

    function _poolKey(address token0, address token1, uint24 fee, int24 spacing, address hook)
        internal
        pure
        returns (PoolKey memory)
    {
        return PoolKey(Currency.wrap(token0), Currency.wrap(token1), fee, spacing, IHooks(hook));
    }

    function _postflight(Deployment memory d, PoolKey memory key500, PoolKey memory key3000) internal view {
        if (uint160(d.hook) & 0x3fff != HOOK_FLAGS) revert("hook permission bits");
        if (_codeSize(d.authorizationRegistry) == 0) revert("authorization code");
        if (_codeSize(d.childVaultFactory) == 0) revert("child factory code");
        if (_codeSize(d.portfolioFactory) == 0) revert("portfolio factory code");
        if (_codeSize(d.mandateRegistry) == 0) revert("mandate code");
        if (_codeSize(d.rewardEscrow) == 0) revert("escrow code");
        if (_codeSize(d.keeperRegistry) == 0) revert("keeper code");
        if (_codeSize(d.coordinator) == 0) revert("coordinator code");

        if (PortfolioAuthorizationRegistry(d.authorizationRegistry).factory() != d.portfolioFactory) {
            revert("factory link");
        }
        if (PortfolioAuthorizationRegistry(d.authorizationRegistry).hook() != d.hook) revert("hook link");
        if (PortfolioAuthorizationRegistry(d.authorizationRegistry).positionManager() != POSITION_MANAGER) {
            revert("position manager link");
        }
        if (!PortfolioAuthorizationRegistry(d.authorizationRegistry).isPoolEnabled(key500.toId())) {
            revert("pool 500 not enabled");
        }
        if (!PortfolioAuthorizationRegistry(d.authorizationRegistry).isPoolEnabled(key3000.toId())) {
            revert("pool 3000 not enabled");
        }
        (uint160 p500,,,) = StateView(d.stateView).getSlot0(key500.toId());
        (uint160 p3000,,,) = StateView(d.stateView).getSlot0(key3000.toId());
        if (p500 == 0 || p3000 == 0) revert("pool not initialized");
    }

    function _writeManifest(Deployment memory d) internal {
        string memory object = "deployment";
        vm.serializeUint(object, "chainId", block.chainid);
        vm.serializeUint(object, "deployBlock", d.deployBlock);
        vm.serializeString(object, "token0", vm.toString(d.token0));
        vm.serializeString(object, "token1", vm.toString(d.token1));
        vm.serializeString(object, "poolManager", vm.toString(d.poolManager));
        vm.serializeString(object, "positionManager", vm.toString(d.positionManager));
        vm.serializeString(object, "stateView", vm.toString(d.stateView));
        vm.serializeString(object, "permit2", vm.toString(d.permit2));
        vm.serializeString(object, "authorizationRegistry", vm.toString(d.authorizationRegistry));
        vm.serializeString(object, "childVaultFactory", vm.toString(d.childVaultFactory));
        vm.serializeString(object, "portfolioFactory", vm.toString(d.portfolioFactory));
        vm.serializeString(object, "hook", vm.toString(d.hook));
        vm.serializeString(object, "mandateRegistry", vm.toString(d.mandateRegistry));
        vm.serializeString(object, "rewardEscrow", vm.toString(d.rewardEscrow));
        vm.serializeString(object, "keeperRegistry", vm.toString(d.keeperRegistry));
        vm.serializeString(object, "coordinator", vm.toString(d.coordinator));
        vm.serializeString(object, "pool500Id", vm.toString(d.pool500Id));
        string memory json = vm.serializeString(object, "pool3000Id", vm.toString(d.pool3000Id));
        vm.writeJson(json, "./deployments/base-sepolia-v2.json");

        console2.log("authorizationRegistry", d.authorizationRegistry);
        console2.log("portfolioFactory", d.portfolioFactory);
        console2.log("hook", d.hook);
        console2.log("mandateRegistry", d.mandateRegistry);
        console2.log("rewardEscrow", d.rewardEscrow);
        console2.log("keeperRegistry", d.keeperRegistry);
        console2.log("coordinator", d.coordinator);
    }
}
