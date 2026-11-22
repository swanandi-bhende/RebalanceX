// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolManager} from "v4-core/src/PoolManager.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PositionManager} from "v4-periphery/src/PositionManager.sol";
import {IPositionDescriptor} from "v4-periphery/src/interfaces/IPositionDescriptor.sol";
import {IWETH9} from "v4-periphery/src/interfaces/external/IWETH9.sol";
import {Actions} from "v4-periphery/src/libraries/Actions.sol";
import {ActionConstants} from "v4-periphery/src/libraries/ActionConstants.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {DeployPermit2} from "permit2/test/utils/DeployPermit2.sol";

/// @notice V2 feasibility experiments against the pinned v4-core / v4-periphery revisions.
/// @dev Deliberately uses pools without the RebalanceX hook: the question is what the official
///      PositionManager can do in one transaction, not what the V1 hook currently permits. Hook
///      gating is analysed separately in docs/adr-0001-portfolio-architecture.md.
contract PortfolioFeasibilityTest is Test {
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint128 constant LIQUIDITY = 1e18;
    int24 constant TICK_LOWER = -600;
    int24 constant TICK_UPPER = 600;

    PoolManager manager;
    IAllowanceTransfer permit2;
    PositionManager posm;
    MockERC20 tokenA;
    MockERC20 tokenB;
    MockERC20 token0;
    MockERC20 token1;

    PoolKey poolA; // 0.05 % fee, same currencies
    PoolKey poolB; // 0.30 % fee, same currencies

    address lp = address(0xA11CE);

    function setUp() public {
        manager = new PoolManager(address(this));
        permit2 = IAllowanceTransfer(new DeployPermit2().deployPermit2());
        posm = new PositionManager(
            IPoolManager(address(manager)), permit2, 100_000, IPositionDescriptor(address(0)), IWETH9(address(0))
        );

        tokenA = new MockERC20("RebalanceX Token A", "RXA", 18);
        tokenB = new MockERC20("RebalanceX Token B", "RXB", 18);
        (token0, token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);

        poolA = PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: 500,
            tickSpacing: 10,
            hooks: IHooks(address(0))
        });
        poolB = PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });

        manager.initialize(poolA, SQRT_PRICE_1_1);
        manager.initialize(poolB, SQRT_PRICE_1_1);

        token0.mint(address(this), 1e24);
        token1.mint(address(this), 1e24);

        // PositionManager settles through Permit2, which needs a token allowance and a
        // PositionManager allowance for the caller.
        token0.approve(address(permit2), type(uint256).max);
        token1.approve(address(permit2), type(uint256).max);
        permit2.approve(address(token0), address(posm), type(uint160).max, type(uint48).max);
        permit2.approve(address(token1), address(posm), type(uint160).max, type(uint48).max);
    }

    // ---------------------------------------------------------------- helpers

    function _mintParams(PoolKey memory key, uint256 liquidity, address owner) private pure returns (bytes memory) {
        return abi.encode(
            key,
            TICK_LOWER,
            TICK_UPPER,
            liquidity,
            type(uint128).max,
            type(uint128).max,
            owner,
            bytes("")
        );
    }

    function _modify(bytes memory actions, bytes[] memory params) private {
        posm.modifyLiquidities(abi.encode(actions, params), block.timestamp + 600);
    }

    function _mintOne(PoolKey memory key) private returns (uint256 tokenId) {
        uint256 before = posm.nextTokenId();
        bytes memory actions = abi.encodePacked(
            uint8(Actions.MINT_POSITION), uint8(Actions.CLOSE_CURRENCY), uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](3);
        params[0] = _mintParams(key, LIQUIDITY, ActionConstants.MSG_SENDER);
        params[1] = abi.encode(key.currency0);
        params[2] = abi.encode(key.currency1);
        _modify(actions, params);
        return before;
    }

    // ---------------------------------------------------------------- 1. multi-pool atomicity

    /// @notice Two pools, two mints, one CLOSE_CURRENCY per currency, one transaction.
    /// @dev Proves that the PositionManager's per-currency delta accounting is shared across pools
    ///      inside a batch, so a portfolio contract does not need per-pool settlement.
    function test_TwoPoolsMintInOneTransaction() public {
        uint256 beforeA = token0.balanceOf(address(this));
        uint256 beforeB = token1.balanceOf(address(this));
        uint256 firstId = posm.nextTokenId();

        bytes memory actions = abi.encodePacked(
            uint8(Actions.MINT_POSITION),
            uint8(Actions.MINT_POSITION),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](4);
        params[0] = _mintParams(poolA, LIQUIDITY, ActionConstants.MSG_SENDER);
        params[1] = _mintParams(poolB, LIQUIDITY, ActionConstants.MSG_SENDER);
        params[2] = abi.encode(poolA.currency0);
        params[3] = abi.encode(poolA.currency1);

        uint256 gasBefore = gasleft();
        _modify(actions, params);
        uint256 gasUsed = gasBefore - gasleft();

        assertEq(posm.ownerOf(firstId), address(this), "position A owner");
        assertEq(posm.ownerOf(firstId + 1), address(this), "position B owner");
        assertEq(posm.nextTokenId(), firstId + 2, "two NFTs minted");
        assertLt(token0.balanceOf(address(this)), beforeA, "token0 paid");
        assertLt(token1.balanceOf(address(this)), beforeB, "token1 paid");

        console2.log("gas: two-pool mint + single settlement", gasUsed);
    }

    // ---------------------------------------------------------------- 2. internal reallocation

    /// @notice Move capital from a position in pool A to a new position in pool B in one call,
    ///         without any ERC20 transfer, recipient parameter or external approval.
    /// @dev Every leg settles against the calling contract through PoolManager deltas. With the same
    ///      1:1 price and identical ranges the principal is unchanged, so the caller's balances must
    ///      move by at most rounding dust.
    function test_RebalanceAcrossPoolsWithoutTokenTransfers() public {
        uint256 idA = _mintOne(poolA);
        uint256 balance0 = token0.balanceOf(address(this));
        uint256 balance1 = token1.balanceOf(address(this));

        bytes memory actions = abi.encodePacked(
            uint8(Actions.DECREASE_LIQUIDITY),
            uint8(Actions.BURN_POSITION),
            uint8(Actions.MINT_POSITION),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](5);
        params[0] = abi.encode(idA, uint256(LIQUIDITY), uint128(0), uint128(0), bytes(""));
        params[1] = abi.encode(idA, uint128(0), uint128(0), bytes(""));
        params[2] = _mintParams(poolB, LIQUIDITY, ActionConstants.MSG_SENDER);
        params[3] = abi.encode(poolA.currency0);
        params[4] = abi.encode(poolA.currency1);

        uint256 gasBefore = gasleft();
        _modify(actions, params);
        uint256 gasUsed = gasBefore - gasleft();

        vm.expectRevert();
        posm.ownerOf(idA);

        assertEq(posm.ownerOf(posm.nextTokenId() - 1), address(this), "new position owner");
        assertApproxEqAbs(token0.balanceOf(address(this)), balance0, 2, "token0 moved");
        assertApproxEqAbs(token1.balanceOf(address(this)), balance1, 2, "token1 moved");

        console2.log("gas: cross-pool decrease+burn+mint", gasUsed);
    }

    // ---------------------------------------------------------------- 3. exit path

    /// @notice A contract that owns several NFTs can burn them all and recover both currencies in a
    ///         single call. This is the emergency-exit primitive a PortfolioVault would use.
    function test_ExitAllPositionsReturnsAssetsInOneCall() public {
        uint256 idA = _mintOne(poolA);
        uint256 idB = _mintOne(poolB);

        uint256 before0 = token0.balanceOf(address(this));
        uint256 before1 = token1.balanceOf(address(this));

        bytes memory actions = abi.encodePacked(
            uint8(Actions.DECREASE_LIQUIDITY),
            uint8(Actions.BURN_POSITION),
            uint8(Actions.DECREASE_LIQUIDITY),
            uint8(Actions.BURN_POSITION),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](6);
        params[0] = abi.encode(idA, uint256(LIQUIDITY), uint128(0), uint128(0), bytes(""));
        params[1] = abi.encode(idA, uint128(0), uint128(0), bytes(""));
        params[2] = abi.encode(idB, uint256(LIQUIDITY), uint128(0), uint128(0), bytes(""));
        params[3] = abi.encode(idB, uint128(0), uint128(0), bytes(""));
        params[4] = abi.encode(poolA.currency0);
        params[5] = abi.encode(poolA.currency1);

        _modify(actions, params);

        assertGt(token0.balanceOf(address(this)), before0, "token0 returned");
        assertGt(token1.balanceOf(address(this)), before1, "token1 returned");
    }

    // ---------------------------------------------------------------- 4. ownership boundary

    function test_PositionNftCannotBeMovedByNonOwner() public {
        uint256 id = _mintOne(poolA);
        address attacker = address(0xBAD);

        vm.prank(attacker);
        vm.expectRevert();
        posm.transferFrom(address(this), attacker, id);

        assertEq(posm.ownerOf(id), address(this));
    }

    // ---------------------------------------------------------------- 5. action surface

    /// @notice The PositionManager does not handle swap actions; cross-currency allocation needs a
    ///         separate router call (and therefore its own atomicity strategy).
    function test_PositionManagerRejectsSwapAction() public {
        bytes memory actions = abi.encodePacked(uint8(Actions.SWAP_EXACT_IN_SINGLE));
        bytes[] memory params = new bytes[](1);
        params[0] = abi.encode(uint256(0));

        vm.expectRevert();
        posm.modifyLiquidities(abi.encode(actions, params), block.timestamp + 600);
    }

    // ---------------------------------------------------------------- 6. bounded work

    /// @notice Four positions across the two pools in one call, to bound the per-position cost a
    ///         portfolio plan can afford.
    function test_FourPositionsInOneTransactionGas() public {
        bytes memory actions = abi.encodePacked(
            uint8(Actions.MINT_POSITION),
            uint8(Actions.MINT_POSITION),
            uint8(Actions.MINT_POSITION),
            uint8(Actions.MINT_POSITION),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](6);
        params[0] = _mintParams(poolA, LIQUIDITY / 2, ActionConstants.MSG_SENDER);
        params[1] = _mintParams(poolA, LIQUIDITY / 2, ActionConstants.MSG_SENDER);
        params[2] = _mintParams(poolB, LIQUIDITY / 2, ActionConstants.MSG_SENDER);
        params[3] = _mintParams(poolB, LIQUIDITY / 2, ActionConstants.MSG_SENDER);
        params[4] = abi.encode(poolA.currency0);
        params[5] = abi.encode(poolA.currency1);

        uint256 firstId = posm.nextTokenId();
        uint256 gasBefore = gasleft();
        _modify(actions, params);
        uint256 gasUsed = gasBefore - gasleft();

        assertEq(posm.nextTokenId(), firstId + 4, "four NFTs");
        console2.log("gas: four positions in one call", gasUsed);
    }
}
