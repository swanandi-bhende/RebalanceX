// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {IPositionVault} from "../src/interfaces/IPositionVault.sol";

import {PortfolioAuthorizationRegistry} from "../src/PortfolioAuthorizationRegistry.sol";
import {PortfolioFactory} from "../src/PortfolioFactory.sol";
import {PortfolioVault} from "../src/PortfolioVault.sol";
import {IPortfolioMembership} from "../src/interfaces/IPortfolioMembership.sol";
import {IPortfolioExecution} from "../src/interfaces/IPortfolioExecution.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";
import {MockChildVault, MockChildVaultFactory} from "./mocks/MockChildVaults.sol";

/// @notice Child-vault membership: authorization, registration, pair compatibility, bounds,
///         duplicates and ownership isolation.
contract PortfolioMembershipTest is Test {
    bytes32 constant MANDATE_ID = keccak256("mandate-membership");

    PortfolioAuthorizationRegistry registry;
    MockChildVaultFactory childFactory;
    PortfolioFactory factory;
    PortfolioVault vault;

    MockERC20 tokenA;
    MockERC20 tokenB;
    MockERC20 tokenC;

    PoolKey pairA; // tokenA/tokenB
    PoolKey pairB; // tokenB/tokenC

    address otherLp = address(0xB0B);

    function setUp() public {
        // Membership reads only owner/status/poolKey from children; no v4 stack is required.
        registry =
            new PortfolioAuthorizationRegistry(address(this), address(0x3000), address(0x1000), address(0x2000), 4);
        childFactory = new MockChildVaultFactory();
        factory = new PortfolioFactory(address(registry), address(childFactory));
        registry.setFactory(address(factory));

        tokenA = new MockERC20("A", "A", 18);
        tokenB = new MockERC20("B", "B", 18);
        tokenC = new MockERC20("C", "C", 18);
        pairA = _key(tokenA, tokenB, 500);
        pairB = _key(tokenB, tokenC, 3000);

        (address vaultAddress,) = factory.createPortfolio(MANDATE_ID);
        vault = PortfolioVault(vaultAddress);
    }

    // ------------------------------------------------------------------ happy path

    function test_AddChildVaultBumpsMembership() public {
        MockChildVault child = _child(address(this), pairA);
        bytes32 before = vault.membershipHash();

        vault.addChildVault(address(child));

        assertEq(vault.childVaultCount(), 1);
        assertEq(vault.childVaultAt(0), address(child));
        assertTrue(vault.isChildVault(address(child)));
        assertEq(vault.membershipVersion(), 2);
        assertEq(vault.version(), 1, "config version untouched");
        assertTrue(vault.membershipHash() != before);
        assertEq(vault.membershipHash(), vault.computeMembershipHash());

        (address c0, address c1) = vault.tokenPair();
        // The custody pair is canonical v4 order, which depends on the deployed token addresses.
        (address expected0, address expected1) =
            address(tokenA) < address(tokenB) ? (address(tokenA), address(tokenB)) : (address(tokenB), address(tokenA));
        assertEq(c0, expected0);
        assertEq(c1, expected1);
    }

    function test_RemoveChildVaultBumpsMembership() public {
        MockChildVault first = _child(address(this), pairA);
        MockChildVault second = _child(address(this), pairA);
        vault.addChildVault(address(first));
        vault.addChildVault(address(second));

        vault.removeChildVault(address(first));

        assertEq(vault.childVaultCount(), 1);
        assertEq(vault.childVaultAt(0), address(second));
        assertFalse(vault.isChildVault(address(first)));
        assertEq(vault.membershipVersion(), 4);
        assertEq(vault.membershipHash(), vault.computeMembershipHash());
    }

    // ------------------------------------------------------------------ authorization

    function test_OnlyOwnerCanAddOrRemoveChildVaults() public {
        MockChildVault child = _child(address(this), pairA);
        MockChildVault foreign = _child(otherLp, pairA);
        vault.addChildVault(address(child));

        vm.startPrank(otherLp);
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        vault.addChildVault(address(foreign));
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        vault.removeChildVault(address(child));
        vm.stopPrank();
    }

    function test_ChildOwnedByAnotherLpIsRejected() public {
        MockChildVault foreign = _child(otherLp, pairA);
        vm.expectRevert(
            abi.encodeWithSelector(IPortfolioMembership.ChildVaultNotOwned.selector, address(foreign), address(this))
        );
        vault.addChildVault(address(foreign));
    }

    // ------------------------------------------------------------------ validity

    function test_UnregisteredChildIsRejected() public {
        MockChildVault child = new MockChildVault(address(this), address(childFactory), pairA);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.ChildVaultNotRegistered.selector, address(child)));
        vault.addChildVault(address(child));
    }

    function test_NonVaultAddressIsRejected() public {
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.ChildVaultNotRegistered.selector, address(0xCAFE)));
        vault.addChildVault(address(0xCAFE));
    }

    function test_InactiveChildIsRejected() public {
        MockChildVault child = _child(address(this), pairA);
        child.setStatus(IPositionVault.Status.Paused);

        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.ChildVaultNotActive.selector, address(child)));
        vault.addChildVault(address(child));

        child.setStatus(IPositionVault.Status.Closed);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.ChildVaultNotActive.selector, address(child)));
        vault.addChildVault(address(child));
    }

    function test_PairMismatchIsRejected() public {
        vault.addChildVault(address(_child(address(this), pairA)));
        MockChildVault wrongPair = _child(address(this), pairB);

        vm.expectRevert(
            abi.encodeWithSelector(IPortfolioMembership.ChildVaultPairMismatch.selector, address(wrongPair))
        );
        vault.addChildVault(address(wrongPair));
    }

    function test_DuplicateMembershipIsRejected() public {
        MockChildVault child = _child(address(this), pairA);
        vault.addChildVault(address(child));

        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.ChildVaultAlreadyMember.selector, address(child)));
        vault.addChildVault(address(child));
    }

    function test_RemovingNonMemberIsRejected() public {
        MockChildVault child = _child(address(this), pairA);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.ChildVaultNotMember.selector, address(child)));
        vault.removeChildVault(address(child));
    }

    function test_ChildLimitIsBounded() public {
        for (uint256 i; i < 4; ++i) {
            vault.addChildVault(address(_child(address(this), pairA)));
        }
        assertEq(vault.childVaultCount(), 4);

        MockChildVault fifth = _child(address(this), pairA);
        vm.expectRevert(abi.encodeWithSelector(IPortfolioMembership.ChildVaultLimitReached.selector, 4));
        vault.addChildVault(address(fifth));
    }

    // ------------------------------------------------------------------ status transitions

    function test_PausedPortfolioCannotChangeMembershipButCanResume() public {
        MockChildVault child = _child(address(this), pairA);
        vault.pauseManagement();

        vm.expectRevert(IPortfolioExecution.InvalidStatus.selector);
        vault.addChildVault(address(child));

        vault.resumeManagement();
        vault.addChildVault(address(child));
        assertEq(vault.childVaultCount(), 1);
    }

    function test_ClosedPortfolioCannotChangeMembership() public {
        vault.addChildVault(address(_child(address(this), pairA)));
        MockChildVault late = _child(address(this), pairA);
        uint128[] memory empty = new uint128[](0);
        vault.exitAll(empty, empty, uint64(block.timestamp + 60));
        assertEq(uint8(vault.status()), uint8(PortfolioTypes.Status.Closed));

        vm.expectRevert(IPortfolioExecution.InvalidStatus.selector);
        vault.addChildVault(address(late));
    }

    // ------------------------------------------------------------------ helpers

    function _child(address owner, PoolKey memory key) private returns (MockChildVault child) {
        child = new MockChildVault(owner, address(childFactory), key);
        childFactory.setVault(address(child), true);
    }

    function _key(MockERC20 a, MockERC20 b, uint24 fee) private pure returns (PoolKey memory) {
        (MockERC20 c0, MockERC20 c1) = address(a) < address(b) ? (a, b) : (b, a);
        return PoolKey(Currency.wrap(address(c0)), Currency.wrap(address(c1)), fee, 60, IHooks(address(0)));
    }
}
