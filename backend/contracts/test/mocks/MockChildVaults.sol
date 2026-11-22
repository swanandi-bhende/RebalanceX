// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {IPositionVault} from "../../src/interfaces/IPositionVault.sol";

/// @notice Minimal V1-vault surface used by portfolio membership tests.
contract MockChildVault {
    address public owner;
    address public factory;
    IPositionVault.Status private _status;
    PoolKey private _key;

    constructor(address owner_, address factory_, PoolKey memory key_) {
        owner = owner_;
        factory = factory_;
        _key = key_;
        _status = IPositionVault.Status.Active;
    }

    function poolKey() external view returns (PoolKey memory) {
        return _key;
    }

    function status() external view returns (IPositionVault.Status) {
        return _status;
    }

    function setOwner(address owner_) external {
        owner = owner_;
    }

    function setStatus(IPositionVault.Status status_) external {
        _status = status_;
    }
}

/// @notice Registry stub matching `IPositionVaultFactory.isRegisteredVault`.
contract MockChildVaultFactory {
    mapping(address => bool) public isRegisteredVault;

    function setVault(address vault, bool registered) external {
        isRegisteredVault[vault] = registered;
    }
}
