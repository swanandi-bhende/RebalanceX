// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";

/// @notice Stateless plan validation used by the portfolio coordinator and by keepers before
///         submitting. Validation never mutates state.
/// @dev Reason codes live in `portfolio/PortfolioPlanReasons.sol`.
interface IPortfolioProposalValidation {
    /// @notice Validate a complete plan against current portfolio state and mandate rules.
    /// @return ok True when the plan may be scored and executed as-is.
    /// @return reason Zero when valid, otherwise a stable reason code.
    function validatePlan(bytes32 portfolioId, PortfolioTypes.PortfolioPlan calldata plan)
        external
        view
        returns (bool ok, bytes4 reason);

    /// @notice Deterministic commitment to every plan field except `planHash` itself.
    /// @dev The same value keepers and the frontend compute before submitting; a plan whose stored
    ///      `planHash` does not match its contents fails validation with `PLAN_HASH_MISMATCH`.
    function planHash(PortfolioTypes.PortfolioPlan calldata plan) external pure returns (bytes32);
}
