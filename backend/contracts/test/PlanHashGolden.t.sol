// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";

import {PortfolioTypes} from "../src/portfolio/PortfolioTypes.sol";

/// @notice Golden vector for `PortfolioTypes.hashPlan`. The same numbers live in
///         `backend/keepers/src/portfolio/plan-golden.ts` and are hashed there by `hashPortfolioPlan`.
contract PlanHashGoldenTest is Test {
    bytes32 constant PORTFOLIO_ID = 0x4444444444444444444444444444444444444444444444444444444444444444;
    bytes32 constant MEMBERSHIP_HASH = 0x6666666666666666666666666666666666666666666666666666666666666666;
    address constant KEEPER = 0x9999999999999999999999999999999999999999;
    address constant VAULT_A = 0x1111111111111111111111111111111111111111;
    address constant VAULT_B = 0x2222222222222222222222222222222222222222;

    function test_GoldenPlanHashMatchesPinnedVector() public pure {
        assertEq(PortfolioTypes.hashPlan(_plan()), 0xc6286b0caf4c1300b39333e319d355c957aeaf289c6af763fd972cac492d0c0c);
    }

    function test_EveryFieldAndLegOrderChangesTheHash() public pure {
        bytes32 expected = PortfolioTypes.hashPlan(_plan());
        PortfolioTypes.PortfolioPlan memory plan = _plan();

        plan.portfolioId = keccak256("other");
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.mandateVersion = 4;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.portfolioVersion = 2;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.membershipVersion = 3;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.roundId = 8;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.keeper = address(0xCAFE);
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.membershipHash = keccak256("other-membership");
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.requestedReward = 2e17;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.proposalDeadline = 1_700_000_301;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.executionDeadline = 1_700_000_601;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);

        plan = _plan();
        plan.positions[0].slot = 1;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].vault = address(0xDEAD);
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].tickLower = -599;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].tickUpper = 601;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].referenceTick = 1;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].maxTickDrift = 121;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].targetWeightBps = 5999;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].targetLiquidity = 1e18 + 1;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].amount0 = 90e18 + 1;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);
        plan = _plan();
        plan.positions[0].amount1 = 90e18 + 1;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected);

        plan = _plan();
        PortfolioTypes.PositionPlan memory first = plan.positions[0];
        plan.positions[0] = plan.positions[1];
        plan.positions[1] = first;
        assertTrue(PortfolioTypes.hashPlan(plan) != expected, "leg order");

        plan = _plan();
        plan.planHash = keccak256("ignored");
        assertEq(PortfolioTypes.hashPlan(plan), expected, "planHash is not part of its preimage");
    }

    function _plan() private pure returns (PortfolioTypes.PortfolioPlan memory plan) {
        plan.portfolioId = PORTFOLIO_ID;
        plan.mandateVersion = 3;
        plan.portfolioVersion = 1;
        plan.membershipVersion = 2;
        plan.roundId = 7;
        plan.keeper = KEEPER;
        plan.membershipHash = MEMBERSHIP_HASH;
        plan.requestedReward = 1e17;
        plan.proposalDeadline = 1_700_000_300;
        plan.executionDeadline = 1_700_000_600;
        plan.positions = new PortfolioTypes.PositionPlan[](2);
        plan.positions[0] = PortfolioTypes.PositionPlan({
            slot: 0,
            vault: VAULT_A,
            tickLower: -600,
            tickUpper: 600,
            referenceTick: 0,
            maxTickDrift: 120,
            targetWeightBps: 6_000,
            targetLiquidity: 1e18,
            amount0: 90e18,
            amount1: 90e18
        });
        plan.positions[1] = PortfolioTypes.PositionPlan({
            slot: 1,
            vault: VAULT_B,
            tickLower: -1200,
            tickUpper: -60,
            referenceTick: -600,
            maxTickDrift: 60,
            targetWeightBps: 4_000,
            targetLiquidity: 5e17,
            amount0: 60e18,
            amount1: 40e18
        });
    }
}
