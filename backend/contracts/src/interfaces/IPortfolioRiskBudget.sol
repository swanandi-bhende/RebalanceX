// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";

/// @notice Portfolio risk budgets across pools and positions.
/// @dev All hard caps are token units so no price oracle is implied. Optional weight budgets apply
///      only to positions sharing a currency pair (see docs/portfolio-design.md §6).
interface IPortfolioRiskBudget {
    event RiskBudgetUpdated(bytes32 indexed portfolioId, PortfolioTypes.RiskBudget budget);

    error InvalidRiskBudget();

    /// @notice Current risk budget.
    function riskBudget() external view returns (PortfolioTypes.RiskBudget memory);

    /// @notice Set the risk budget. Owner-only, idle portfolio only; `maxPositions` may not exceed
    ///         the registry's gas-measured limit.
    function setRiskBudget(PortfolioTypes.RiskBudget calldata budget) external;
}
