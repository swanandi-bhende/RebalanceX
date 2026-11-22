// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PortfolioTypes} from "../portfolio/PortfolioTypes.sol";

/// @notice Allocation configuration and reads.
/// @dev Weights are basis points over the positions in slot order. They are LP configuration, not a
///      keeper instruction: a plan may propose weights only inside the configured tolerance.
interface IPortfolioAllocation {
    event AllocationUpdated(bytes32 indexed portfolioId, uint16[] targetWeightBps, uint16 maxWeightDeviationBps);

    error InvalidAllocation();
    error AllocationLengthMismatch(uint256 expected, uint256 actual);

    /// @notice Current allocation configuration.
    function allocation() external view returns (PortfolioTypes.Allocation memory);

    /// @notice Target weight for one slot, in basis points.
    function targetWeightBps(uint8 slot) external view returns (uint16);

    /// @notice Set target weights (sum 10,000) and tolerance. Owner-only, idle portfolio only.
    function setAllocation(uint16[] calldata targetWeightBps, uint16 maxWeightDeviationBps) external;
}
