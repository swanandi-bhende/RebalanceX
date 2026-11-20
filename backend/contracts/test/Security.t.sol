// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {Actions} from "v4-periphery/src/libraries/Actions.sol";

import {RebalanceXVaultHarness} from "./PositionVault.t.sol";
import {PositionVault} from "../src/PositionVault.sol";
import {IPositionVault} from "../src/interfaces/IPositionVault.sol";
import {IMandateRegistry} from "../src/interfaces/IMandateRegistry.sol";
import {LiquidityAction, LiquidityOperation} from "../src/interfaces/IRebalanceXAuthorization.sol";
import {FalseReturnToken, ReentrantToken, RevertingTransferToken} from "./mocks/FaultyTokens.sol";

/// @dev LP contract used to prove the reentrancy guard: it is the vault owner, so a token callback
///      reaches a guarded entrypoint with owner authority instead of bouncing off `onlyOwner`.
contract ReentrantLp {
    function deposit(PositionVault target, uint256 amount0, uint256 amount1) external {
        target.deposit(amount0, amount1);
    }

    function withdraw(PositionVault target) external {
        target.withdrawAll();
    }
}

/// @notice Adversarial and edge-case coverage against the real PoolManager / PositionManager stack:
///         settlement failures, reentrancy, donation balances, slippage caps, stale execution
///         contexts and unauthenticated liquidity modifications.
contract SecurityTest is RebalanceXVaultHarness {
    FalseReturnToken falseToken;
    RevertingTransferToken revertingToken;
    ReentrantToken reentrantToken;

    PositionVault falseVault;
    PositionVault revertingVault;
    PoolKey falsePool;
    PoolKey revertingPool;

    function setUp() public override {
        super.setUp();
        falseToken = new FalseReturnToken();
        revertingToken = new RevertingTransferToken();
        reentrantToken = new ReentrantToken();
    }

    // ------------------------------------------------------------------ token settlement failures

    function test_DepositRevertsWhenTokenReturnsFalse() public {
        (falsePool, falseVault) = _newPoolWith(address(falseToken), "false-return");
        falseToken.mint(lp, 1e21);

        vm.startPrank(lp);
        falseToken.approve(address(falseVault), type(uint256).max);
        vm.expectRevert(PositionVault.PositionManagerCallFailed.selector);
        falseVault.deposit(1e18, 0);
        vm.stopPrank();

        assertEq(falseToken.balanceOf(lp), 1e21, "LP keeps the tokens");
        assertEq(falseToken.balanceOf(address(falseVault)), 0, "nothing reached the vault");
    }

    function test_DepositRevertsWhenTokenTransferReverts() public {
        (, revertingVault) = _newPoolWith(address(revertingToken), "reverting-transfer");
        revertingToken.mint(lp, 1e21);

        vm.startPrank(lp);
        revertingToken.approve(address(revertingVault), type(uint256).max);
        vm.expectRevert(PositionVault.PositionManagerCallFailed.selector);
        revertingVault.deposit(1e18, 0);
        vm.stopPrank();

        assertEq(revertingToken.balanceOf(lp), 1e21, "LP keeps the tokens");
    }

    // ------------------------------------------------------------------ reentrancy

    function test_ReentrantTokenCannotReenterDeposit() public {
        ReentrantLp lpContract = new ReentrantLp();
        MockERC20 pair = new MockERC20("Pair", "PAIR", 18);
        (, PositionVault owned) = _newPoolFor(address(reentrantToken), pair, "reentrant-deposit", address(lpContract));

        reentrantToken.mint(address(lpContract), 2e21);
        pair.mint(address(lpContract), 2e21);

        vm.startPrank(address(lpContract));
        reentrantToken.approve(address(owned), type(uint256).max);
        pair.approve(address(owned), type(uint256).max);
        reentrantToken.arm(address(lpContract), abi.encodeCall(ReentrantLp.deposit, (owned, 1, 1)));
        owned.deposit(1e20, 1e20);
        vm.stopPrank();

        // The nested owner call hit the guard and was rejected; the outer deposit settled once.
        assertFalse(reentrantToken.reentrySucceeded(), "reentrant deposit rejected");
        assertEq(reentrantToken.balanceOf(address(owned)), 1e20, "single transfer");
        assertEq(pair.balanceOf(address(owned)), 1e20, "pair transferred once");
    }

    function test_ReentrantTokenCannotReenterWithdrawal() public {
        ReentrantLp lpContract = new ReentrantLp();
        MockERC20 pair = new MockERC20("Pair", "PAIR", 18);
        (, PositionVault owned) = _newPoolFor(address(reentrantToken), pair, "reentrant-exit", address(lpContract));

        reentrantToken.mint(address(lpContract), 2e22);
        pair.mint(address(lpContract), 2e22);

        vm.startPrank(address(lpContract));
        reentrantToken.approve(address(owned), type(uint256).max);
        pair.approve(address(owned), type(uint256).max);
        mandateRegistry.createMandate(address(owned), _defaultMandateParams());
        owned.deposit(1e22, 1e22);
        owned.initializePosition(TICK_LOWER, TICK_UPPER, LIQUIDITY, uint128(1e22), uint128(1e22), _deadline());
        owned.exitPosition(0, 0, _deadline());

        uint256 vaultTokenBefore = reentrantToken.balanceOf(address(owned));
        uint256 vaultPairBefore = pair.balanceOf(address(owned));
        assertGt(vaultTokenBefore, 0, "exit proceeds in vault");

        reentrantToken.arm(address(lpContract), abi.encodeCall(ReentrantLp.withdraw, (owned)));
        owned.withdrawAll();
        vm.stopPrank();

        assertFalse(reentrantToken.reentrySucceeded(), "reentrant withdrawal rejected");
        assertEq(reentrantToken.balanceOf(address(owned)), 0, "token fully withdrawn once");
        assertEq(pair.balanceOf(address(owned)), 0, "pair fully withdrawn once");
        // Mint rounds up and the decrease rounds down, so at most a wei of rounding stays in the pool.
        assertApproxEqAbs(reentrantToken.balanceOf(address(lpContract)), 2e22, 1, "token returned to LP");
        assertApproxEqAbs(pair.balanceOf(address(lpContract)), 2e22, 1, "pair returned to LP");
    }

    // ------------------------------------------------------------------ unexpected balances

    function test_UnexpectedBalancesStayInVaultAndReachTheLp() public {
        // A third party sends tokens straight to the vault.
        token0.mint(address(vault), 5e17);
        token1.mint(address(vault), 7e17);

        vm.prank(coordinator);
        vault.executeRebalance(_rebalanceRequest(-120, 120, LIQUIDITY), _deadline());
        assertGe(token0.balanceOf(address(vault)), 5e17, "donation untouched by the migration");
        assertGe(token1.balanceOf(address(vault)), 7e17, "donation untouched by the migration");

        vm.startPrank(lp);
        vault.exitPosition(0, 0, _deadline());
        uint256 before0 = token0.balanceOf(lp);
        uint256 before1 = token1.balanceOf(lp);
        uint256 vault0 = token0.balanceOf(address(vault));
        uint256 vault1 = token1.balanceOf(address(vault));
        vault.withdrawAll();
        vm.stopPrank();

        assertEq(token0.balanceOf(lp) - before0, vault0, "all token0 to the LP");
        assertEq(token1.balanceOf(lp) - before1, vault1, "all token1 to the LP");
        assertEq(token0.balanceOf(keeper), 0, "keeper received nothing");
    }

    // ------------------------------------------------------------------ slippage and amount caps

    function test_RebalanceRevertsWhenMinOutNotMet() public {
        uint256 tokenId = vault.positionTokenId();
        IPositionVault.RebalanceRequest memory request = _rebalanceRequest(-120, 120, LIQUIDITY);
        request.amount0Min = uint128(1e18); // proceeds are far below this

        vm.prank(coordinator);
        vm.expectRevert();
        vault.executeRebalance(request, _deadline());

        assertEq(vault.positionTokenId(), tokenId, "position unchanged");
        assertEq(posm.ownerOf(tokenId), address(vault), "old NFT still held");
        assertEq(posm.getPositionLiquidity(tokenId), LIQUIDITY, "old liquidity intact");
        assertEq(vault.activeExecutionId(), bytes32(0), "context closed");
    }

    function test_RebalanceRevertsWhenMaxInExceeded() public {
        uint256 tokenId = vault.positionTokenId();
        uint256 vault0 = token0.balanceOf(address(vault));
        uint256 vault1 = token1.balanceOf(address(vault));
        IPositionVault.RebalanceRequest memory request = _rebalanceRequest(-120, 120, LIQUIDITY);
        request.amount0Max = 1;

        vm.prank(coordinator);
        vm.expectRevert();
        vault.executeRebalance(request, _deadline());

        assertEq(vault.positionTokenId(), tokenId, "position unchanged");
        assertEq(token0.balanceOf(address(vault)), vault0, "token0 untouched");
        assertEq(token1.balanceOf(address(vault)), vault1, "token1 untouched");
    }

    function test_InitialMintRevertsWhenMaxInExceeded() public {
        PositionVault fresh = _createVault(lp, keccak256("max-in"));
        _createMandate(fresh, _defaultMandateParams());

        vm.startPrank(lp);
        token0.approve(address(fresh), type(uint256).max);
        token1.approve(address(fresh), type(uint256).max);
        fresh.deposit(DEPOSIT, DEPOSIT);
        vm.expectRevert();
        fresh.initializePosition(TICK_LOWER, TICK_UPPER, LIQUIDITY, 1, uint128(DEPOSIT), _deadline());
        vm.stopPrank();

        assertEq(fresh.positionTokenId(), 0, "nothing minted");
        assertEq(uint256(fresh.status()), uint256(IPositionVault.Status.Initializing), "still initializing");
    }

    // ------------------------------------------------------------------ execution contexts

    function test_ExecutionContextsAreUniqueAndCannotBeReplayed() public {
        Vm.Log[] memory first;
        vm.recordLogs();
        vm.prank(coordinator);
        vault.executeRebalance(_rebalanceRequest(-120, 120, LIQUIDITY), _deadline());
        first = vm.getRecordedLogs();

        Vm.Log[] memory second;
        vm.recordLogs();
        vm.prank(coordinator);
        vault.executeRebalance(_rebalanceRequest(-240, 240, LIQUIDITY), _deadline());
        second = vm.getRecordedLogs();

        HookCall[] memory firstCalls = _hookCallsFrom(first, address(vault));
        HookCall[] memory secondCalls = _hookCallsFrom(second, address(vault));
        assertEq(firstCalls.length, 2, "first migration legs");
        assertEq(secondCalls.length, 2, "second migration legs");
        assertTrue(firstCalls[0].executionId != secondCalls[0].executionId, "fresh id per execution");

        // The consumed legs are no longer authorized, so a repeated callback cannot succeed.
        LiquidityOperation memory stale = LiquidityOperation({
            vault: address(vault),
            poolId: key.toId(),
            action: LiquidityAction.Rebalance,
            executionId: firstCalls[0].executionId,
            tickLower: -120,
            tickUpper: 120,
            liquidityDelta: int256(uint256(LIQUIDITY))
        });
        assertFalse(vault.isOperationAuthorized(stale), "consumed context rejected");
    }

    function test_MalformedHookDataIsRejectedThroughPositionManager() public {
        uint256 nextId = posm.nextTokenId();

        // 97-byte hookData: a single trailing byte breaks the fixed 96-byte layout.
        bytes memory hookData = abi.encode(address(vault), keccak256("forged"), uint8(0), uint8(0));
        bytes memory actions = abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.CLOSE_CURRENCY));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(
            key, int24(-120), int24(120), uint256(1e18), uint128(DEPOSIT), uint128(DEPOSIT), keeper, hookData
        );
        params[1] = abi.encode(key.currency0);

        vm.prank(keeper);
        vm.expectRevert();
        posm.modifyLiquidities(abi.encode(actions, params), _deadline());

        assertEq(posm.nextTokenId(), nextId, "no position minted");
    }

    function test_ForgedExecutionContextIsRejectedThroughPositionManager() public {
        uint256 nextId = posm.nextTokenId();

        bytes memory hookData = abi.encode(address(vault), keccak256("forged"), uint8(LiquidityAction.InitialMint));
        bytes memory actions = abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.CLOSE_CURRENCY));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(
            key, int24(-120), int24(120), uint256(1e18), uint128(DEPOSIT), uint128(DEPOSIT), keeper, hookData
        );
        params[1] = abi.encode(key.currency0);

        vm.prank(keeper);
        vm.expectRevert();
        posm.modifyLiquidities(abi.encode(actions, params), _deadline());

        assertEq(posm.nextTokenId(), nextId, "no position minted");
        assertEq(posm.ownerOf(vault.positionTokenId()), address(vault), "vault position untouched");
    }

    function test_RemoveLiquidityWithoutContextIsRejected() public {
        uint256 tokenId = vault.positionTokenId();

        bytes memory hookData = abi.encode(address(vault), keccak256("forged"), uint8(LiquidityAction.Exit));
        bytes memory actions = abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY));
        bytes[] memory params = new bytes[](1);
        params[0] = abi.encode(tokenId, uint256(LIQUIDITY), uint128(0), uint128(0), hookData);

        // Only the vault owns the NFT, so an outside caller cannot even reach the hook with it.
        vm.prank(keeper);
        vm.expectRevert();
        posm.modifyLiquidities(abi.encode(actions, params), _deadline());

        assertEq(posm.getPositionLiquidity(tokenId), LIQUIDITY, "liquidity intact");
    }

    // ------------------------------------------------------------------ helpers

    function _newPoolWith(address token, string memory seed)
        internal
        returns (PoolKey memory pool, PositionVault created)
    {
        MockERC20 pair = new MockERC20("Pair", "PAIR", 18);
        return _newPoolFor(token, pair, seed, lp);
    }

    function _newPoolFor(address token, MockERC20 pair, string memory seed, address owner_)
        internal
        returns (PoolKey memory pool, PositionVault created)
    {
        (address currency0, address currency1) = token < address(pair) ? (token, address(pair)) : (address(pair), token);
        pool = PoolKey({
            currency0: Currency.wrap(currency0),
            currency1: Currency.wrap(currency1),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });

        factory.setPoolSupport(pool, true);
        manager.initialize(pool, SQRT_PRICE_1_1);
        vm.prank(owner_);
        created = factory.createVault(pool, keccak256(bytes(seed)), coordinator);
    }
}
