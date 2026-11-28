// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Stable validation reason codes. `bytes4(0)` means the plan is valid.
/// @dev Codes are part of the offchain contract: the frontend maps them to messages, so never
///      renumber or reuse one.
library PortfolioPlanReasons {
    bytes4 internal constant NONE = bytes4(0);
    bytes4 internal constant PORTFOLIO_INACTIVE = bytes4(keccak256("PORTFOLIO_INACTIVE"));
    bytes4 internal constant PORTFOLIO_ID_MISMATCH = bytes4(keccak256("PORTFOLIO_ID_MISMATCH"));
    bytes4 internal constant PLAN_TOO_LARGE = bytes4(keccak256("PLAN_TOO_LARGE"));
    bytes4 internal constant PLAN_HASH_MISMATCH = bytes4(keccak256("PLAN_HASH_MISMATCH"));
    bytes4 internal constant STALE_ROUND = bytes4(keccak256("STALE_ROUND"));
    bytes4 internal constant INVALID_KEEPER = bytes4(keccak256("INVALID_KEEPER"));
    bytes4 internal constant POSITION_NOT_MEMBER = bytes4(keccak256("POSITION_NOT_MEMBER"));
    bytes4 internal constant REFERENCE_TICK_INVALID = bytes4(keccak256("REFERENCE_TICK_INVALID"));
    bytes4 internal constant LIQUIDITY_TOO_LARGE = bytes4(keccak256("LIQUIDITY_TOO_LARGE"));
    bytes4 internal constant PROPOSAL_DEADLINE_INVALID = bytes4(keccak256("PROPOSAL_DEADLINE_INVALID"));
    bytes4 internal constant POSITION_COUNT = bytes4(keccak256("POSITION_COUNT"));
    bytes4 internal constant SLOT_OUT_OF_RANGE = bytes4(keccak256("SLOT_OUT_OF_RANGE"));
    bytes4 internal constant DUPLICATE_SLOT = bytes4(keccak256("DUPLICATE_SLOT"));
    bytes4 internal constant RANGE_INVALID = bytes4(keccak256("RANGE_INVALID"));
    bytes4 internal constant UNDER_DECLARED_AMOUNT = bytes4(keccak256("UNDER_DECLARED_AMOUNT"));
    bytes4 internal constant STALE_MEMBERSHIP = bytes4(keccak256("STALE_MEMBERSHIP"));
    bytes4 internal constant STALE_MANDATE = bytes4(keccak256("STALE_MANDATE"));
    bytes4 internal constant STALE_PORTFOLIO = bytes4(keccak256("STALE_PORTFOLIO"));
    bytes4 internal constant POOL_NOT_PERMITTED = bytes4(keccak256("POOL_NOT_PERMITTED"));
    bytes4 internal constant POSITION_ABOVE_CAP = bytes4(keccak256("POSITION_ABOVE_CAP"));
    bytes4 internal constant POOL_BUDGET_EXCEEDED = bytes4(keccak256("POOL_BUDGET_EXCEEDED"));
    bytes4 internal constant PORTFOLIO_BUDGET_EXCEEDED = bytes4(keccak256("PORTFOLIO_BUDGET_EXCEEDED"));
    bytes4 internal constant REWARD_ABOVE_CAP = bytes4(keccak256("REWARD_ABOVE_CAP"));
    bytes4 internal constant EXECUTION_DEADLINE_INVALID = bytes4(keccak256("EXECUTION_DEADLINE_INVALID"));
    bytes4 internal constant WEIGHT_OUT_OF_BOUNDS = bytes4(keccak256("WEIGHT_OUT_OF_BOUNDS"));
}
