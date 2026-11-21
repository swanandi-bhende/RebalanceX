// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";

import {RebalanceXVaultHarness} from "../PositionVault.t.sol";
import {PositionVault} from "../../src/PositionVault.sol";
import {KeeperRegistry} from "../../src/KeeperRegistry.sol";
import {RewardEscrow} from "../../src/RewardEscrow.sol";
import {RebalanceCoordinator} from "../../src/RebalanceCoordinator.sol";
import {IMandateRegistry} from "../../src/interfaces/IMandateRegistry.sol";
import {IPositionVault} from "../../src/interfaces/IPositionVault.sol";

/// @notice Drives a full round lifecycle as the only registered keeper, so the invariants can focus
///         on payout accounting rather than on competition.
contract PayoutInvariantHandler is Test {
    using StateLibrary for IPoolManager;

    RebalanceCoordinator public immutable market;
    RewardEscrow public immutable escrow;
    IPoolManager public immutable manager;
    PositionVault public immutable vault;
    bytes32 public immutable mandateId;
    PoolKey private _key;

    uint256 public rewardsPaid;
    uint256 public doublePayouts;
    uint256[] private _paidRounds;

    constructor(
        RebalanceCoordinator market_,
        RewardEscrow escrow_,
        IPoolManager manager_,
        PositionVault vault_,
        bytes32 mandateId_
    ) {
        market = market_;
        escrow = escrow_;
        manager = manager_;
        vault = vault_;
        mandateId = mandateId_;
        _key = vault_.poolKey();
    }

    function paidRoundCount() external view returns (uint256) {
        return _paidRounds.length;
    }

    function paidRound(uint256 index) external view returns (uint256) {
        return _paidRounds[index];
    }

    function registerKeeper(KeeperRegistry registry, MockERC20 stakeToken, uint256 amount) external {
        stakeToken.mint(address(this), amount);
        stakeToken.approve(address(registry), amount);
        registry.register(amount);
    }

    function openRound() external {
        if (market.activeRoundOf(mandateId) != 0) return;
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(vault.poolId());
        market.openRound(mandateId, TickMath.getTickAtSqrtPrice(sqrtPriceX96));
    }

    function propose(uint96 widthSeed, int96 offsetSeed, uint96 rewardSeed) external {
        uint256 roundId = market.activeRoundOf(mandateId);
        if (roundId == 0) return;

        RebalanceCoordinator.Round memory round = market.getRound(roundId);
        if (block.timestamp > round.proposalDeadline) return;

        int24 spacing = _key.tickSpacing;
        int24 width = int24(uint24(bound(widthSeed, 600, 2400)));
        width = (width / spacing) * spacing;

        int24 offset = int24(bound(offsetSeed, -240, 240));
        int24 lower = ((round.referenceTick + offset - width / 2) / spacing) * spacing;

        RebalanceCoordinator.ProposalData memory data = RebalanceCoordinator.ProposalData({
            tickLower: lower,
            tickUpper: lower + width,
            maxTickDrift: 60,
            requestedReward: bound(rewardSeed, 0, 1e18),
            deadline: uint64(block.timestamp + 900)
        });

        market.submitProposal(roundId, data);
    }

    function finalize() external {
        uint256 roundId = market.activeRoundOf(mandateId);
        if (roundId == 0) return;
        if (block.timestamp <= market.getRound(roundId).proposalDeadline) return;
        market.finalizeRound(roundId);
    }

    function execute() external {
        uint256 roundId = market.activeRoundOf(mandateId);
        if (roundId == 0) return;

        RebalanceCoordinator.Round memory round = market.getRound(roundId);
        if (round.status != RebalanceCoordinator.RoundStatus.Selected) return;
        // Free a stale selection so later rounds can open again.
        if (block.timestamp > round.executionDeadline) {
            market.expireSelectedProposal(roundId);
            return;
        }
        if (market.getProposal(roundId, round.selectedProposalId).keeper != address(this)) return;

        uint256 before = escrow.totalRewardsPaid();
        market.executeProposal(roundId);
        uint256 paid = escrow.totalRewardsPaid() - before;
        rewardsPaid += paid;
        if (paid != 0) _paidRounds.push(roundId);

        // A second execution of the same round must never succeed or pay again.
        try market.executeProposal(roundId) {
            doublePayouts += 1;
        } catch {}
    }

    function advanceTime(uint32 secondsSeed) external {
        vm.warp(block.timestamp + bound(secondsSeed, 1, 700));
    }
}

/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 40
/// @notice Stateful invariant campaign for coordinator payouts: across fuzzed proposal ranges,
///         rewards, deadlines and replays, the escrow pays each round at most once and the
///         coordinator's accounting matches the escrow.
contract PayoutInvariants is RebalanceXVaultHarness {
    uint256 constant MIN_STAKE = 1_000e18;
    uint256 constant ESCROW_FUNDING = 1e18;

    PayoutInvariantHandler private handler;
    MockERC20 private stakeToken;
    MockERC20 private rewardToken;
    KeeperRegistry private keeperRegistry;
    RewardEscrow private escrow;
    RebalanceCoordinator private market;
    PositionVault private managedVault;
    bytes32 private activeMandate;

    event KeeperRewardPaid(address indexed keeper, bytes32 indexed mandateId, uint256 amount);

    function setUp() public override {
        super.setUp();

        stakeToken = new MockERC20("Stake Token", "STK", 18);
        rewardToken = new MockERC20("Reward Token", "RWD", 18);
        keeperRegistry = new KeeperRegistry(address(stakeToken), MIN_STAKE, 1 days, 1_000, address(this));
        escrow = new RewardEscrow(address(rewardToken), address(mandateRegistry));
        market = new RebalanceCoordinator(
            address(mandateRegistry), address(keeperRegistry), address(escrow), address(manager)
        );
        keeperRegistry.setOperator(address(market), true);
        rewardToken.mint(lp, 100e18);

        (managedVault, activeMandate) = _setupManagedVault();

        handler =
            new PayoutInvariantHandler(market, escrow, IPoolManager(address(manager)), managedVault, activeMandate);
        handler.registerKeeper(keeperRegistry, stakeToken, MIN_STAKE);

        targetContract(address(handler));
    }

    function _setupManagedVault() private returns (PositionVault created, bytes32 mandateId) {
        created = _createVault(lp, keccak256("payout-invariants"), address(market));

        IMandateRegistry.MandateParams memory params = _defaultMandateParams();
        vm.startPrank(lp);
        mandateId = mandateRegistry.createMandate(address(created), params);
        token0.approve(address(created), type(uint256).max);
        token1.approve(address(created), type(uint256).max);
        created.deposit(DEPOSIT, DEPOSIT);
        // Trigger is met at tick 0 because the position sits above the current price.
        created.initializePosition(600, 1800, LIQUIDITY, uint128(DEPOSIT), uint128(DEPOSIT), _deadline());
        rewardToken.approve(address(escrow), type(uint256).max);
        escrow.deposit(mandateId, ESCROW_FUNDING);
        vm.stopPrank();
    }

    function invariant_NoRoundPaysTwice() public view {
        assertEq(handler.doublePayouts(), 0, "a round paid out twice");
        for (uint256 i; i < handler.paidRoundCount(); i++) {
            assertTrue(escrow.rewardPaid(handler.paidRound(i)), "paid round not marked");
        }
    }

    function invariant_PayoutTotalsMatch() public view {
        assertEq(escrow.totalRewardsPaid(), handler.rewardsPaid(), "escrow total drifted");
        assertEq(market.totalRewardsPaid(), escrow.totalRewardsPaid(), "coordinator total drifted");
    }

    function invariant_EscrowAccountingCloses() public view {
        assertEq(escrow.escrowOf(activeMandate) + handler.rewardsPaid(), ESCROW_FUNDING, "escrow balance drift");
    }

    /// @notice A successful migration always leaves the vault owning exactly the recorded NFT.
    function invariant_ExecutedRoundsKeepVaultConsistent() public view {
        uint256 tokenId = managedVault.positionTokenId();
        assertEq(posm.ownerOf(tokenId), address(managedVault), "NFT ownership out of sync");
        assertEq(posm.getPositionLiquidity(tokenId), managedVault.positionLiquidity(), "liquidity out of sync");
    }
}
