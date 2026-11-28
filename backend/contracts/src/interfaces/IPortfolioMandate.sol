// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";
import {IPortfolioProposalValidation} from "./IPortfolioProposalValidation.sol";

/// @notice Portfolio-level mandate and risk-budget rulebook.
/// @dev A mandate is keyed by `portfolioId` and owned by the portfolio's LP. It constrains every
///      position of the portfolio as a set, not per child vault: position count, per-pool caps,
///      portfolio-wide token caps, per-position caps, permitted pools, weight bounds, reward cap and
///      the timing windows. All limits are token units or basis points — there is no oracle, USD
///      value or implicit price dependency.
///      Every material change bumps `version`; plans carry the version they were scored against, so
///      a membership, pool or budget change invalidates outstanding proposals deterministically.
interface IPortfolioMandate is IPortfolioProposalValidation {
    event MandateCreated(bytes32 indexed portfolioId, address indexed owner, uint32 version);
    event MandateUpdated(bytes32 indexed portfolioId, uint32 version);
    event MandatePaused(bytes32 indexed portfolioId);
    event MandateResumed(bytes32 indexed portfolioId);
    event MandateClosed(bytes32 indexed portfolioId);
    event ExecutionRecorded(bytes32 indexed portfolioId, uint64 executedAt);

    error Unauthorized();
    error PortfolioNotRegistered(bytes32 portfolioId);
    error MandateAlreadyExists(bytes32 portfolioId);
    error MandateNotFound(bytes32 portfolioId);
    error MandateAlreadyClosed(bytes32 portfolioId);
    error InvalidStatus();
    error PortfolioRoundActive(address vault);
    error InvalidMandate();
    error InvalidMaxPositions(uint8 value);
    error InvalidBudget();
    error InvalidWeights();
    error InvalidWindow(uint32 seconds_);
    error InvalidPoolSet();
    error InvalidPoolLimit();
    error NotPortfolioCoordinator(address caller);

    /// @notice Create the mandate for a registered portfolio. Only the portfolio's LP may call it.
    function createMandate(bytes32 portfolioId, PortfolioTypes.MandateParams calldata params) external;

    /// @notice Replace every constraint. Bumps `version`; blocked while a round is active.
    function updateMandate(bytes32 portfolioId, PortfolioTypes.MandateParams calldata params) external;

    /// @notice Stop new rounds and proposals. Does not block LP exit or withdrawals.
    function pauseMandate(bytes32 portfolioId) external;

    /// @notice Re-enable rounds and proposals after a pause.
    function resumeMandate(bytes32 portfolioId) external;

    /// @notice Terminate the mandate. Closed is terminal; the LP can still exit the vault.
    function closeMandate(bytes32 portfolioId) external;

    /// @notice Record a successful execution so `cooldownSeconds` is enforceable onchain.
    /// @dev Only the portfolio's coordinator may call it.
    function recordExecution(bytes32 portfolioId) external;

    /// @notice Full mandate snapshot; zero fields when no mandate exists.
    function mandateOf(bytes32 portfolioId) external view returns (PortfolioTypes.PortfolioMandate memory);

    /// @notice Current mandate version; zero when no mandate exists.
    function mandateVersionOf(bytes32 portfolioId) external view returns (uint32);

    /// @notice Whether a proposal bound to `version` may still execute.
    function isVersionCurrent(bytes32 portfolioId, uint32 version) external view returns (bool);

    /// @notice Whether `poolId` is in the mandate's permitted pool set.
    function isPoolPermitted(bytes32 portfolioId, bytes32 poolId) external view returns (bool);

    /// @notice Per-pool cap; zero fields when the pool is not permitted.
    function poolLimitOf(bytes32 portfolioId, bytes32 poolId) external view returns (PortfolioTypes.PoolLimit memory);
}
