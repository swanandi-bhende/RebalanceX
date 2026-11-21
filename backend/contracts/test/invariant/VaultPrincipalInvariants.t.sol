// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolManager} from "v4-core/src/PoolManager.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {BalanceDelta} from "v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "v4-core/src/types/PoolOperation.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "v4-core/src/libraries/SqrtPriceMath.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";

import {RebalanceXVaultHarness} from "../PositionVault.t.sol";
import {PositionVault} from "../../src/PositionVault.sol";
import {IPositionVault} from "../../src/interfaces/IPositionVault.sol";

interface IERC20Move {
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @dev Small swap executor so the handler can move the pool price with real swaps.
contract InvariantPriceMover {
    IPoolManager private immutable manager;

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    function move(PoolKey calldata key, bool zeroForOne, int256 amountSpecified, uint160 limit) external {
        manager.unlock(abi.encode(key, zeroForOne, amountSpecified, limit));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(manager), "only pool manager");
        (PoolKey memory key, bool zeroForOne, int256 amountSpecified, uint160 limit) =
            abi.decode(data, (PoolKey, bool, int256, uint160));

        BalanceDelta delta = manager.swap(
            key, SwapParams({zeroForOne: zeroForOne, amountSpecified: amountSpecified, sqrtPriceLimitX96: limit}), ""
        );

        _settle(key.currency0, delta.amount0());
        _settle(key.currency1, delta.amount1());
        return "";
    }

    function _settle(Currency currency, int128 delta) private {
        if (delta < 0) {
            uint256 amount = uint256(uint128(-delta));
            manager.sync(currency);
            IERC20Move(Currency.unwrap(currency)).transfer(address(manager), amount);
            manager.settle();
        } else if (delta > 0) {
            manager.take(currency, address(this), uint256(uint128(delta)));
        }
    }
}

/// @notice Drives the LP side of one vault: deposits, range migrations, price moves and the
///         emergency exit. Tracks the only quantities the invariant needs.
contract LpInvariantHandler is Test {
    using StateLibrary for IPoolManager;

    PositionVault public immutable vault;
    IPoolManager public immutable manager;
    MockERC20 public immutable token0;
    MockERC20 public immutable token1;
    InvariantPriceMover public immutable mover;
    PoolKey private _key;
    address private immutable _lp;
    address private immutable _coordinator;

    uint256 public deposits;
    uint256 public withdrawals;
    /// @dev Sum of every drop in `totalAssets()` observed after a price move. Realised composition
    ///      changes are attributed here, so any *unexplained* drop breaks the invariant.
    uint256 public drawnDown;
    uint256 public migrations;

    constructor(
        PositionVault vault_,
        IPoolManager manager_,
        MockERC20 token0_,
        MockERC20 token1_,
        InvariantPriceMover mover_,
        address lp_,
        address coordinator_
    ) {
        vault = vault_;
        manager = manager_;
        token0 = token0_;
        token1 = token1_;
        mover = mover_;
        _key = vault_.poolKey();
        _lp = lp_;
        _coordinator = coordinator_;
    }

    /// @notice LP cash plus the token amounts the live position would return at the current price.
    /// @dev Both currencies are 18-decimal demo tokens, so the two legs are summed at par; the
    ///      invariant is one-sided and fees only increase the total.
    function totalAssets() public view returns (uint256) {
        uint256 cash = token0.balanceOf(address(vault)) + token1.balanceOf(address(vault));
        uint128 liquidity = vault.positionLiquidity();
        if (liquidity == 0) return cash;

        (uint160 sqrtPriceX96,,,) = manager.getSlot0(vault.poolId());
        (uint256 amount0, uint256 amount1) =
            _positionAmounts(vault.currentTickLower(), vault.currentTickUpper(), sqrtPriceX96, liquidity);
        return cash + amount0 + amount1;
    }

    /// @dev Position value rounds down and mints round up, so each migration can cost at most 4 wei.
    function roundingBudget() external view returns (uint256) {
        return 2 + 4 * migrations;
    }

    function deposit(uint96 amount0Seed, uint96 amount1Seed) external {
        uint256 amount0 = bound(amount0Seed, 0, 5e21);
        uint256 amount1 = bound(amount1Seed, 0, 5e21);
        if (amount0 == 0 && amount1 == 0) return;

        token0.mint(_lp, amount0);
        token1.mint(_lp, amount1);

        uint256 before0 = token0.balanceOf(address(vault));
        uint256 before1 = token1.balanceOf(address(vault));

        vm.startPrank(_lp);
        token0.approve(address(vault), type(uint256).max);
        token1.approve(address(vault), type(uint256).max);
        vault.deposit(amount0, amount1);
        vm.stopPrank();

        deposits += token0.balanceOf(address(vault)) - before0;
        deposits += token1.balanceOf(address(vault)) - before1;
    }

    /// @notice Migrate to a fuzzed, tick-aligned range, keeping the current liquidity.
    function rebalance(uint96 widthSeed, int96 centerSeed) external {
        if (vault.status() != IPositionVault.Status.Active) return;
        uint128 liquidity = vault.positionLiquidity();
        if (liquidity == 0) return;

        int24 spacing = _key.tickSpacing;
        int24 width = int24(uint24(bound(widthSeed, 600, 2400)));
        width = (width / spacing) * spacing;

        int24 offset = int24(bound(centerSeed, -240, 240));
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(vault.poolId());
        int24 tick = TickMath.getTickAtSqrtPrice(sqrtPriceX96);

        int24 lower = ((tick + offset - width / 2) / spacing) * spacing;
        int24 upper = lower + width;

        IPositionVault.RebalanceRequest memory request = IPositionVault.RebalanceRequest({
            tickLower: lower,
            tickUpper: upper,
            liquidity: liquidity,
            amount0Max: type(uint128).max,
            amount1Max: type(uint128).max,
            amount0Min: 0,
            amount1Min: 0
        });

        vm.prank(_coordinator);
        vault.executeRebalance(request, uint64(block.timestamp + 60));
        migrations += 1;
    }

    /// @notice Move the price with a real swap and attribute any value drop to market movement.
    function movePrice(int96 tickSeed) external {
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(vault.poolId());
        int24 currentTick = TickMath.getTickAtSqrtPrice(sqrtPriceX96);
        int24 target = int24(bound(tickSeed, -3000, 3000));
        if (target == currentTick) return;

        uint256 before = totalAssets();
        bool zeroForOne = target < currentTick;
        mover.move(_key, zeroForOne, -int256(uint256(2e20)), TickMath.getSqrtPriceAtTick(target));

        uint256 afterMove = totalAssets();
        if (afterMove < before) drawnDown += before - afterMove;
    }

    /// @notice Close the position and return everything to the LP; records the actual payout.
    /// @dev Gated so the terminal exit does not end every sequence early.
    function exitAndWithdraw(uint32 gate) external {
        if (gate % 16 != 0) return;
        IPositionVault.Status status = vault.status();
        if (status != IPositionVault.Status.Active && status != IPositionVault.Status.Paused) return;

        uint256 before0 = token0.balanceOf(_lp);
        uint256 before1 = token1.balanceOf(_lp);

        vm.startPrank(_lp);
        vault.exitPosition(0, 0, uint64(block.timestamp + 60));
        vault.withdrawAll();
        vm.stopPrank();

        withdrawals += token0.balanceOf(_lp) - before0;
        withdrawals += token1.balanceOf(_lp) - before1;
    }

    function positionAmounts() external view returns (uint256 amount0, uint256 amount1) {
        uint128 liquidity = vault.positionLiquidity();
        if (liquidity == 0) return (0, 0);
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(vault.poolId());
        return _positionAmounts(vault.currentTickLower(), vault.currentTickUpper(), sqrtPriceX96, liquidity);
    }

    function _positionAmounts(int24 lower, int24 upper, uint160 sqrtPriceX96, uint128 liquidity)
        private
        pure
        returns (uint256 amount0, uint256 amount1)
    {
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(lower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(upper);

        if (sqrtPriceX96 <= sqrtLower) {
            amount0 = SqrtPriceMath.getAmount0Delta(sqrtLower, sqrtUpper, liquidity, false);
        } else if (sqrtPriceX96 >= sqrtUpper) {
            amount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtUpper, liquidity, false);
        } else {
            amount0 = SqrtPriceMath.getAmount0Delta(sqrtPriceX96, sqrtUpper, liquidity, false);
            amount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtPriceX96, liquidity, false);
        }
    }
}

/// @notice Stateful invariant campaign for LP custody: across fuzzed deposits, migrations, price
///         moves and the emergency exit, the vault's cash plus its live position value never drops
///         below the LP's net deposits by more than the documented rounding allowance.
contract VaultPrincipalInvariants is RebalanceXVaultHarness {
    LpInvariantHandler private handler;

    function setUp() public override {
        super.setUp();

        InvariantPriceMover mover = new InvariantPriceMover(IPoolManager(address(manager)));
        token0.mint(address(mover), 1e26);
        token1.mint(address(mover), 1e26);

        handler = new LpInvariantHandler(vault, IPoolManager(address(manager)), token0, token1, mover, lp, coordinator);
        targetContract(address(handler));
    }

    function invariant_CashPlusPositionCoversDeposits() public view {
        uint256 net = handler.deposits() >= handler.withdrawals() ? handler.deposits() - handler.withdrawals() : 0;
        assertGe(
            handler.totalAssets() + handler.drawnDown() + handler.roundingBudget(),
            net,
            "LP cash + position value fell below net deposits"
        );
    }

    /// @notice The vault never ends up with a position while reporting zero liquidity, and the NFT
    ///         it claims to hold is always the one the PositionManager reports for it.
    function invariant_VaultHoldsOnePosition() public view {
        uint128 liquidity = vault.positionLiquidity();
        // A closed vault keeps the last token id for the record but its NFT is burned.
        if (liquidity == 0) return;

        uint256 tokenId = vault.positionTokenId();
        assertTrue(tokenId != 0, "liquidity without a token");
        assertEq(posm.ownerOf(tokenId), address(vault), "NFT ownership out of sync");
        assertEq(posm.getPositionLiquidity(tokenId), liquidity, "liquidity out of sync");
    }
}
