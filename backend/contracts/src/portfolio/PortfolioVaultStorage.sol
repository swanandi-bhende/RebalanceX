// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPortfolioRegistry} from "../interfaces/IPortfolioRegistry.sol";
import {PortfolioTypes} from "./PortfolioTypes.sol";

/// @title PortfolioVaultStorage
/// @notice Every field of `PortfolioVault` that custody or plan execution reads and writes.
/// @dev `PortfolioVault` declares this struct as its first storage variable, so it starts at slot 0.
///      A delegatecall module reaches the same layout through `PortfolioVaultLayout.load()`, which is
///      the only coupling between the two contracts: change a field here and both sides move
///      together, and there is no way to read the wrong slot silently.
struct PortfolioVaultStorage {
    bool initialized;
    bool entered;
    PortfolioTypes.Status status;
    uint32 version;
    uint64 createdAt;
    uint32 membershipVersion;
    bytes32 membershipHash;
    uint256 activeRoundId;
    address coordinator;
    IPortfolioRegistry registry;
    PortfolioTypes.Position[] positions;
    address[] childVaults;
    mapping(address => bool) isChildVault;
    PortfolioTypes.Allocation allocation;
    PortfolioTypes.RiskBudget riskBudget;
}

/// @notice Typed access to the vault's storage root.
library PortfolioVaultLayout {
    function load() internal pure returns (PortfolioVaultStorage storage s) {
        assembly {
            s.slot := 0
        }
    }
}
