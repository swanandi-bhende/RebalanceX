// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {PoolId, PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {Currency} from "v4-core/src/types/Currency.sol";

import {KeeperRegistry} from "../src/KeeperRegistry.sol";
import {PortfolioCoordinator} from "../src/PortfolioCoordinator.sol";
import {PortfolioFactory} from "../src/PortfolioFactory.sol";
import {PortfolioMandateRegistry} from "../src/PortfolioMandateRegistry.sol";
import {PortfolioRewardEscrow} from "../src/PortfolioRewardEscrow.sol";
import {PortfolioVault} from "../src/PortfolioVault.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";

/// @notice End-to-end run against the deployment in `deployments/base-sepolia-v2.json`.
///
/// @dev One LP, two independent keeper wallets, two pools sharing one pair:
///        1. creates the portfolio, mints one position into each pool (out of range, so the
///           portfolio-level trigger is met), creates the mandate, and funds the escrow;
///        2. registers two keepers with real stake;
///        3. opens a round, has keeper B submit a deliberately invalid plan (wrong portfolio id)
///           and then a valid but wider plan, and keeper A submit a narrower valid plan;
///        4. waits past the proposal window, finalises, and checks the narrower plan won;
///        5. has the winner execute and checks positions, reward, reputation and escrow;
///        6. pauses management and exits as the LP.
///
///      `vm.sleep` only delays the local script; the next broadcast lands after the proposal
///      window closed on chain. No timestamps are faked.
///
///      DEPLOYER_PRIVATE_KEY=... KEEPER_ALPHA_PRIVATE_KEY=... KEEPER_BETA_PRIVATE_KEY=... \
///      forge script script/E2EPortfolioV2.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast
contract E2EPortfolioV2 is Script {
    using PoolIdLibrary for PoolKey;

    int24 constant INITIAL_LOWER = 1_200;
    int24 constant INITIAL_UPPER = 2_400;
    int24 constant PLAN_LOWER = -600;
    int24 constant PLAN_UPPER = 600;
    int24 constant WIDE_LOWER = -1_200;
    int24 constant WIDE_UPPER = 1_200;
    uint128 constant LIQUIDITY = 1e18;
    uint256 constant DEPOSIT = 100e18;
    uint256 constant STAKE = 0.01 ether;
    uint256 constant KEEPER_GAS = 0.002 ether;
    uint256 constant PROPOSAL_WINDOW = 300;
    uint256 constant EXECUTION_WINDOW = 1800;
    uint256 constant MAX_REWARD = 1e18;
    uint256 constant REWARD_A = 1e17;

    struct Deployment {
        address token0;
        address token1;
        address portfolioFactory;
        address hook;
        address mandateRegistry;
        address rewardEscrow;
        address keeperRegistry;
        address coordinator;
        bytes32 pool500Id;
        bytes32 pool3000Id;
    }

    Deployment internal d;
    uint256 internal lpKey;
    uint256 internal keeperAKey;
    uint256 internal keeperBKey;
    address internal keeperA;
    address internal keeperB;
    PortfolioVault internal vault;
    bytes32 internal portfolioId;
    uint256 internal roundId;
    uint256 internal proposalA;
    bytes32 internal executionId;
    string constant STATE_PATH = "./deployments/base-sepolia-v2-e2e.json";

    function run() external {
        d = _load();
        lpKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        keeperAKey = vm.envUint("KEEPER_ALPHA_PRIVATE_KEY");
        keeperBKey = vm.envUint("KEEPER_BETA_PRIVATE_KEY");
        keeperA = vm.addr(keeperAKey);
        keeperB = vm.addr(keeperBKey);

        _lpSetup();
        _registerKeeper(keeperAKey, keeperA);
        _registerKeeper(keeperBKey, keeperB);
        console2.log("portfolioId");
        console2.logBytes32(portfolioId);
        console2.log("roundId", roundId);

        _writeState();
        console2.log("setup complete; run propose()");
    }

    /// @notice Second phase: open a fresh round and collect competing proposals.
    /// @dev A separate transaction batch keeps the script's clock close to the chain head, so the
    ///      plan deadlines written into the proposals are not stale by the time they are mined.
    function propose() external {
        _loadActors();
        _readState();
        vm.startBroadcast(lpKey);
        uint256 active = PortfolioCoordinator(d.coordinator).activeRoundOf(portfolioId);
        if (active != 0) PortfolioCoordinator(d.coordinator).cancelRound(active);
        // Refresh the mandate to the windows this script plans against, then always open a fresh
        // round; a previous round may have expired and can no longer accept proposals.
        PortfolioMandateRegistry(d.mandateRegistry).updateMandate(portfolioId, _mandateParams());
        roundId = PortfolioCoordinator(d.coordinator).openRound(portfolioId);
        vm.stopBroadcast();
        _submitProposals();
        _writeState();
        console2.log("proposals submitted; wait past the window, then run select()");
    }

    /// @notice Expire a selected round whose execution window closed (permissionless).
    function expire() external {
        _loadActors();
        _readState();
        vm.startBroadcast(lpKey);
        PortfolioCoordinator(d.coordinator).expireRound(roundId);
        vm.stopBroadcast();
        console2.log("expired round", roundId);
    }

    /// @notice Third phase, run after the proposal window closed on chain.
    function select() external {
        _loadActors();
        _readState();
        vm.startBroadcast(lpKey);
        uint256 selected = PortfolioCoordinator(d.coordinator).finalizeRound(roundId);
        vm.stopBroadcast();
        if (selected == 0 || selected != proposalA) revert("unexpected winner");
        console2.log("selectedProposalId", selected);
    }

    /// @notice Fourth phase: the selected keeper executes.
    function execute() external {
        _loadActors();
        _readState();
        vm.startBroadcast(keeperAKey);
        executionId = PortfolioCoordinator(d.coordinator).executeRound(roundId);
        vm.stopBroadcast();
        if (executionId == bytes32(0)) revert("execution failed");
        _assertExecution();
        console2.log("executionId");
        console2.logBytes32(executionId);
    }

    /// @notice Fifth phase: LP pause and exit.
    function exit() external {
        _loadActors();
        _readState();
        _pauseAndExit();
        console2.log("vault", address(vault));
        console2.log("E2E COMPLETE");
    }

    function _loadActors() internal {
        d = _load();
        lpKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        keeperAKey = vm.envUint("KEEPER_ALPHA_PRIVATE_KEY");
        keeperBKey = vm.envUint("KEEPER_BETA_PRIVATE_KEY");
        keeperA = vm.addr(keeperAKey);
        keeperB = vm.addr(keeperBKey);
    }

    function _writeState() internal {
        string memory object = "e2e";
        vm.serializeUint(object, "roundId", roundId);
        vm.serializeUint(object, "proposalA", proposalA);
        vm.serializeString(object, "portfolioId", vm.toString(portfolioId));
        string memory json = vm.serializeString(object, "vault", vm.toString(address(vault)));
        vm.writeJson(json, STATE_PATH);
    }

    function _readState() internal {
        string memory json = vm.readFile(STATE_PATH);
        roundId = vm.parseJsonUint(json, ".roundId");
        proposalA = vm.parseJsonUint(json, ".proposalA");
        portfolioId = vm.parseJsonBytes32(json, ".portfolioId");
        vault = PortfolioVault(vm.parseJsonAddress(json, ".vault"));
    }

    function _lpSetup() internal {
        vm.startBroadcast(lpKey);
        MockERC20(d.token0).transfer(keeperA, STAKE + 1e18);
        MockERC20(d.token0).transfer(keeperB, STAKE + 1e18);
        (bool sentA,) = keeperA.call{value: KEEPER_GAS}("");
        (bool sentB,) = keeperB.call{value: KEEPER_GAS}("");
        if (!sentA || !sentB) revert("keeper gas transfer failed");

        (address vaultAddress, bytes32 created) =
            PortfolioFactory(d.portfolioFactory).createPortfolio(keccak256("e2e-v2"));
        vault = PortfolioVault(vaultAddress);
        portfolioId = created;
        vault.setCoordinator(d.coordinator);

        MockERC20(d.token0).approve(vaultAddress, type(uint256).max);
        MockERC20(d.token1).approve(vaultAddress, type(uint256).max);
        vault.deposit(d.token0, DEPOSIT);
        vault.deposit(d.token1, DEPOSIT);
        vault.addPositions(_mintRequest(), uint64(block.timestamp + 300));

        PortfolioMandateRegistry(d.mandateRegistry).createMandate(portfolioId, _mandateParams());

        MockERC20(d.token0).approve(d.rewardEscrow, type(uint256).max);
        PortfolioRewardEscrow(d.rewardEscrow).deposit(portfolioId, MAX_REWARD);

        roundId = PortfolioCoordinator(d.coordinator).openRound(portfolioId);
        vm.stopBroadcast();
    }

    function _registerKeeper(uint256 key, address keeper) internal {
        vm.startBroadcast(key);
        MockERC20(d.token0).approve(d.keeperRegistry, type(uint256).max);
        KeeperRegistry(d.keeperRegistry).register(STAKE);
        vm.stopBroadcast();
        if (!KeeperRegistry(d.keeperRegistry).isEligible(keeper)) revert("keeper not eligible");
    }

    function _submitProposals() internal {
        PortfolioCoordinator.Round memory round = PortfolioCoordinator(d.coordinator).getRound(roundId);

        vm.startBroadcast(keeperBKey);
        (uint256 invalidId, bool invalidAccepted) = PortfolioCoordinator(d.coordinator)
            .submitProposal(
                roundId, _plan(keeperB, WIDE_LOWER, WIDE_UPPER, 2 * REWARD_A, round, bytes32("not-this-portfolio"))
            );
        if (invalidAccepted) revert("invalid plan was accepted");
        (uint256 proposalB, bool acceptedB) = PortfolioCoordinator(d.coordinator)
            .submitProposal(roundId, _plan(keeperB, WIDE_LOWER, WIDE_UPPER, 2 * REWARD_A, round, portfolioId));
        if (!acceptedB) revert("keeper B plan rejected");
        vm.stopBroadcast();

        vm.startBroadcast(keeperAKey);
        bool acceptedA;
        (proposalA, acceptedA) = PortfolioCoordinator(d.coordinator)
            .submitProposal(roundId, _plan(keeperA, PLAN_LOWER, PLAN_UPPER, REWARD_A, round, portfolioId));
        if (!acceptedA) revert("keeper A plan rejected");
        vm.stopBroadcast();

        console2.log("invalidProposalId", invalidId);
        console2.log("proposalB", proposalB);
        console2.log("proposalA", proposalA);
    }

    function _assertExecution() internal view {
        PortfolioCoordinator.Round memory round = PortfolioCoordinator(d.coordinator).getRound(roundId);
        if (round.status != PortfolioCoordinator.RoundStatus.Executed) revert("round not executed");
        if (vault.activeRoundId() != 0) revert("round lock not released");
        if (vault.positionCount() != 2) revert("position count changed");

        PortfolioTypes.Position memory slot0 = vault.positionAt(0);
        PortfolioTypes.Position memory slot1 = vault.positionAt(1);
        if (PoolId.unwrap(slot0.poolId) != d.pool500Id) revert("slot0 pool changed");
        if (PoolId.unwrap(slot1.poolId) != d.pool3000Id) revert("slot1 pool changed");
        if (slot0.tickLower != PLAN_LOWER || slot0.tickUpper != PLAN_UPPER) revert("slot0 range");
        if (slot1.tickLower != PLAN_LOWER || slot1.tickUpper != PLAN_UPPER) revert("slot1 range");
        if (slot0.liquidity != LIQUIDITY || slot1.liquidity != LIQUIDITY) revert("slot liquidity");

        KeeperRegistry.Keeper memory a = KeeperRegistry(d.keeperRegistry).getKeeper(keeperA);
        KeeperRegistry.Keeper memory b = KeeperRegistry(d.keeperRegistry).getKeeper(keeperB);
        if (a.successfulExecutions != 1 || a.totalRewardsEarned != REWARD_A) revert("keeper A accounting");
        if (b.successfulExecutions != 0 || b.totalRewardsEarned != 0) revert("keeper B accounting");

        uint256 remaining = PortfolioRewardEscrow(d.rewardEscrow).escrowOf(portfolioId);
        if (remaining != MAX_REWARD - REWARD_A) revert("escrow balance");

        PortfolioCoordinator.Proposal memory winner =
            PortfolioCoordinator(d.coordinator).getProposal(roundId, round.selectedProposalId);
        if (winner.status != PortfolioCoordinator.ProposalStatus.Executed) revert("winner status");
        uint256[] memory ids = PortfolioCoordinator(d.coordinator).getRoundProposals(roundId);
        PortfolioCoordinator.Proposal memory loser = PortfolioCoordinator(d.coordinator).getProposal(roundId, ids[1]);
        if (loser.status != PortfolioCoordinator.ProposalStatus.Submitted) revert("loser status");
    }

    function _pauseAndExit() internal {
        vm.startBroadcast(lpKey);
        vault.pauseManagement();
        uint128[] memory min0 = new uint128[](2);
        uint128[] memory min1 = new uint128[](2);
        vault.exitAll(min0, min1, uint64(block.timestamp + 300));
        vm.stopBroadcast();
        if (vault.status() != PortfolioTypes.Status.Closed) revert("portfolio not closed");
    }

    function _mintRequest() internal view returns (PortfolioTypes.MintRequest memory request) {
        request.keys = new PoolKey[](2);
        request.keys[0] = _key(500, 10);
        request.keys[1] = _key(3000, 60);
        request.tickLower = new int24[](2);
        request.tickUpper = new int24[](2);
        request.liquidity = new uint128[](2);
        request.amount0Max = new uint128[](2);
        request.amount1Max = new uint128[](2);
        for (uint256 i; i < 2; ++i) {
            request.tickLower[i] = INITIAL_LOWER;
            request.tickUpper[i] = INITIAL_UPPER;
            request.liquidity[i] = LIQUIDITY;
            request.amount0Max[i] = type(uint128).max;
            request.amount1Max[i] = type(uint128).max;
        }
    }

    function _mandateParams() internal view returns (PortfolioTypes.MandateParams memory p) {
        p.maxActivePositions = 2;
        p.maxAmount0PerPosition = 100e18;
        p.maxAmount1PerPosition = 100e18;
        p.maxPortfolioAmount0 = 150e18;
        p.maxPortfolioAmount1 = 150e18;
        p.maxWeightDeviationBps = 1_000;
        p.targetWeightBps = new uint16[](2);
        p.targetWeightBps[0] = 6_000;
        p.targetWeightBps[1] = 4_000;
        p.maxKeeperReward = MAX_REWARD;
        p.proposalWindowSeconds = uint32(PROPOSAL_WINDOW);
        p.executionWindowSeconds = uint32(EXECUTION_WINDOW);
        p.cooldownSeconds = 0;
        p.scoring = PortfolioTypes.ScoringConfig({
            targetWidthTicks: uint32(uint24(PLAN_UPPER - PLAN_LOWER)),
            maxWidthForPenalty: 2_400,
            maxCenterDeviationTicks: 300,
            allocationWeight: 250_000,
            widthWeight: 250_000,
            centerWeight: 0,
            rewardWeight: 0,
            budgetWeight: 500_000
        });
        p.permittedPools = new bytes32[](2);
        p.permittedPools[0] = d.pool500Id;
        p.permittedPools[1] = d.pool3000Id;
        p.poolMaxAmount0 = new uint128[](2);
        p.poolMaxAmount1 = new uint128[](2);
        p.poolMaxAmount0[0] = 100e18;
        p.poolMaxAmount1[0] = 100e18;
        p.poolMaxAmount0[1] = 100e18;
        p.poolMaxAmount1[1] = 100e18;
    }

    function _plan(
        address keeper,
        int24 lower,
        int24 upper,
        uint256 reward,
        PortfolioCoordinator.Round memory round,
        bytes32 planPortfolioId
    ) internal view returns (PortfolioTypes.PortfolioPlan memory plan) {
        plan.portfolioId = planPortfolioId;
        plan.mandateVersion = PortfolioMandateRegistry(d.mandateRegistry).mandateVersionOf(portfolioId);
        plan.portfolioVersion = vault.version();
        plan.membershipVersion = vault.membershipVersion();
        plan.roundId = roundId;
        plan.keeper = keeper;
        plan.membershipHash = vault.membershipHash();
        plan.requestedReward = reward;
        // Derive both deadlines from the round's absolute windows, never from the script clock.
        // Forge pre-simulates a broadcast and then sends the transactions over the following
        // seconds, so a `block.timestamp + offset` deadline can already be stale when it is mined
        // (the plan is then rejected with DEADLINE_INVALID). The round's deadlines are fixed when
        // it opens, so every simulated submission agrees with the mined one. The small margins
        // keep both strictly in the future and ordered while staying inside the mandate windows.
        plan.proposalDeadline = round.proposalDeadline - 30;
        // `Round.executionDeadline` is only filled when a proposal is selected, so at submission
        // time the execution window is the round's open time plus the mandate's window.
        uint64 executionDeadline = uint64(
            round.openedAt + PortfolioMandateRegistry(d.mandateRegistry).mandateOf(portfolioId).executionWindowSeconds
        );
        plan.executionDeadline = executionDeadline - 60;
        plan.positions = new PortfolioTypes.PositionPlan[](2);
        for (uint256 i; i < 2; ++i) {
            plan.positions[i] = PortfolioTypes.PositionPlan({
                slot: uint8(i),
                vault: address(vault),
                tickLower: lower,
                tickUpper: upper,
                referenceTick: 0,
                maxTickDrift: 0,
                targetWeightBps: i == 0 ? 6_000 : 4_000,
                targetLiquidity: LIQUIDITY,
                amount0: 1e18,
                amount1: 1e18
            });
        }
        plan.planHash = PortfolioMandateRegistry(d.mandateRegistry).planHash(plan);
    }

    function _key(uint24 fee, int24 spacing) internal view returns (PoolKey memory) {
        return PoolKey(Currency.wrap(d.token0), Currency.wrap(d.token1), fee, spacing, IHooks(d.hook));
    }

    function _load() internal view returns (Deployment memory loaded) {
        string memory json = vm.readFile("./deployments/base-sepolia-v2.json");
        loaded.token0 = vm.parseJsonAddress(json, ".token0");
        loaded.token1 = vm.parseJsonAddress(json, ".token1");
        loaded.portfolioFactory = vm.parseJsonAddress(json, ".portfolioFactory");
        loaded.hook = vm.parseJsonAddress(json, ".hook");
        loaded.mandateRegistry = vm.parseJsonAddress(json, ".mandateRegistry");
        loaded.rewardEscrow = vm.parseJsonAddress(json, ".rewardEscrow");
        loaded.keeperRegistry = vm.parseJsonAddress(json, ".keeperRegistry");
        loaded.coordinator = vm.parseJsonAddress(json, ".coordinator");
        loaded.pool500Id = vm.parseJsonBytes32(json, ".pool500Id");
        loaded.pool3000Id = vm.parseJsonBytes32(json, ".pool3000Id");
    }
}
