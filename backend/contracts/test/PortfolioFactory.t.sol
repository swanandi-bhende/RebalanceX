// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";

import {PortfolioAuthorizationRegistry} from "../src/PortfolioAuthorizationRegistry.sol";
import {PortfolioFactory} from "../src/PortfolioFactory.sol";
import {PortfolioVault} from "../src/PortfolioVault.sol";
import {IPortfolioFactory} from "../src/interfaces/IPortfolioFactory.sol";
import {IPortfolioRegistry} from "../src/interfaces/IPortfolioRegistry.sol";
import {IPortfolioExecution} from "../src/interfaces/IPortfolioExecution.sol";
import {IPortfolioMembership} from "../src/interfaces/IPortfolioMembership.sol";
import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";
import {MockChildVaultFactory} from "./mocks/MockChildVaults.sol";

/// @notice Factory-only registration, owner binding, owner-scoped lookup, pause and exit rights.
contract PortfolioFactoryTest is Test {
    bytes32 constant MANDATE_ID = keccak256("mandate-factory");

    PortfolioAuthorizationRegistry registry;
    PortfolioFactory factory;
    MockChildVaultFactory childFactory;

    address lp = address(0xA11CE);
    address otherLp = address(0xB0B);

    function setUp() public {
        registry =
            new PortfolioAuthorizationRegistry(address(this), address(0x3000), address(0x1000), address(0x2000), 4);
        childFactory = new MockChildVaultFactory();
        factory = new PortfolioFactory(address(registry), address(childFactory));
        registry.setFactory(address(factory));
    }

    // ------------------------------------------------------------------ creation and binding

    function test_CreatePortfolioBindsOwnerAndRegisters() public {
        vm.prank(lp);
        (address vault, bytes32 portfolioId) = factory.createPortfolio(MANDATE_ID);

        assertTrue(vault != address(0));
        assertEq(PortfolioVault(vault).owner(), lp, "owner not bound to creator");
        assertEq(PortfolioVault(vault).mandateId(), MANDATE_ID);
        assertEq(registry.portfolioOf(vault), portfolioId);
        assertEq(registry.vaultOf(portfolioId), vault);
        assertTrue(registry.isPortfolio(portfolioId));
        assertEq(registry.portfolioCountOf(lp), 1);
        assertEq(registry.portfolioAt(lp, 0), portfolioId);
    }

    function test_PortfolioIdsAreUniquePerCreation() public {
        vm.startPrank(lp);
        (address vaultA, bytes32 idA) = factory.createPortfolio(MANDATE_ID);
        (address vaultB, bytes32 idB) = factory.createPortfolio(MANDATE_ID);
        vm.stopPrank();

        assertTrue(idA != idB, "ids must differ");
        assertTrue(vaultA != vaultB, "vaults must differ");
        assertEq(registry.portfolioCountOf(lp), 2);
        assertEq(registry.portfolioAt(lp, 1), idB);
    }

    function test_OwnerScopedLookupDoesNotLeakOtherLpPortfolios() public {
        vm.prank(lp);
        (address vault, bytes32 id) = factory.createPortfolio(MANDATE_ID);

        assertEq(registry.portfolioCountOf(otherLp), 0);
        assertEq(registry.portfolioAt(otherLp, 0), bytes32(0));
        assertEq(factory.portfolioCountOf(otherLp), 0);
        assertEq(factory.portfolioAt(lp, 0), id);

        bytes32[] memory otherIds = registry.portfoliosOf(otherLp);
        assertEq(otherIds.length, 0);

        // Another account cannot manage the portfolio.
        vm.prank(otherLp);
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        PortfolioVault(vault).pauseManagement();
    }

    function test_FactoryIsOnlyRegistrationSource() public {
        (address vault, bytes32 id) = _create(lp);

        vm.expectRevert(IPortfolioRegistry.Unauthorized.selector);
        registry.registerPortfolio(keccak256("forged"), address(0xCAFE), otherLp, MANDATE_ID);

        assertTrue(registry.isPortfolio(id));
        assertEq(PortfolioVault(vault).owner(), lp);
    }

    function test_RegistrationRequiresConfiguredFactory() public {
        PortfolioAuthorizationRegistry bare =
            new PortfolioAuthorizationRegistry(address(this), address(0x3000), address(0x1000), address(0x2000), 4);
        PortfolioFactory bareFactory = new PortfolioFactory(address(bare), address(childFactory));

        vm.prank(lp);
        vm.expectRevert(IPortfolioFactory.RegistryNotReady.selector);
        bareFactory.createPortfolio(MANDATE_ID);
    }

    function test_ZeroMandateRejected() public {
        vm.prank(lp);
        vm.expectRevert(IPortfolioFactory.InvalidMandate.selector);
        factory.createPortfolio(bytes32(0));
    }

    // ------------------------------------------------------------------ pause

    function test_CreationPauseBlocksNewPortfoliosOnly() public {
        (address vault, bytes32 id) = _create(lp);

        factory.setCreationPaused(true);
        assertTrue(factory.creationPaused());

        vm.prank(otherLp);
        vm.expectRevert(IPortfolioFactory.CreationPaused.selector);
        factory.createPortfolio(MANDATE_ID);

        // Existing LP keeps exit rights while creation is paused.
        vm.prank(lp);
        uint128[] memory empty = new uint128[](0);
        PortfolioVault(vault).exitAll(empty, empty, uint64(block.timestamp + 60));
        assertEq(uint8(PortfolioVault(vault).status()), uint8(PortfolioTypes.Status.Closed));
        assertEq(registry.portfolioOf(vault), id);

        factory.setCreationPaused(false);
        vm.prank(otherLp);
        factory.createPortfolio(MANDATE_ID);
    }

    function test_OnlyAdminCanPauseCreation() public {
        vm.prank(lp);
        vm.expectRevert(IPortfolioFactory.Unauthorized.selector);
        factory.setCreationPaused(true);
    }

    // ------------------------------------------------------------------ status and version

    function test_NewPortfolioStartsActiveVersionOne() public {
        (address vault,) = _create(lp);
        assertEq(uint8(PortfolioVault(vault).status()), uint8(PortfolioTypes.Status.Active));
        assertEq(PortfolioVault(vault).version(), 1);
        assertEq(PortfolioVault(vault).membershipVersion(), 1);
        assertEq(PortfolioVault(vault).positionCount(), 0);
        assertEq(PortfolioVault(vault).childVaultCount(), 0);
    }

    function test_StatusTransitionsAreOwnerOnly() public {
        (address vault,) = _create(lp);

        vm.prank(lp);
        PortfolioVault(vault).pauseManagement();
        assertEq(uint8(PortfolioVault(vault).status()), uint8(PortfolioTypes.Status.Paused));

        vm.prank(otherLp);
        vm.expectRevert(IPortfolioExecution.Unauthorized.selector);
        PortfolioVault(vault).resumeManagement();

        vm.prank(lp);
        PortfolioVault(vault).resumeManagement();
        assertEq(uint8(PortfolioVault(vault).status()), uint8(PortfolioTypes.Status.Active));
    }

    function test_CreationEmitsPortfolioCreated() public {
        vm.expectEmit(false, true, false, true, address(factory));
        emit IPortfolioFactory.PortfolioCreated(bytes32(0), lp, address(0), MANDATE_ID, 0);
        vm.prank(lp);
        factory.createPortfolio(MANDATE_ID);
    }

    function _create(address owner) private returns (address vault, bytes32 id) {
        vm.prank(owner);
        (vault, id) = factory.createPortfolio(MANDATE_ID);
    }
}
