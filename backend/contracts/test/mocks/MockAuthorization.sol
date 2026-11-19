// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "v4-core/src/types/PoolId.sol";
import {IRebalanceXAuthorization, LiquidityOperation} from "../../src/interfaces/IRebalanceXAuthorization.sol";

contract MockAuthorization is IRebalanceXAuthorization {
    mapping(bytes32 => bool) private _supportedPools;
    mapping(address => bool) private _registeredVaults;
    mapping(bytes32 => bool) private _authorizedOperations;

    function setSupportedPool(PoolId poolId, bool allowed) external {
        _supportedPools[PoolId.unwrap(poolId)] = allowed;
    }

    function setRegisteredVault(address vault, bool registered) external {
        _registeredVaults[vault] = registered;
    }

    function setOperationAuthorized(LiquidityOperation calldata operation, bool authorized) external {
        _authorizedOperations[operationKey(operation)] = authorized;
    }

    function operationKey(LiquidityOperation calldata operation) public pure returns (bytes32) {
        return keccak256(abi.encode(operation));
    }

    function isSupportedPool(PoolId poolId) external view returns (bool) {
        return _supportedPools[PoolId.unwrap(poolId)];
    }

    function isRegisteredVault(address vault) external view returns (bool) {
        return _registeredVaults[vault];
    }

    function isLiquidityOperationAuthorized(LiquidityOperation calldata operation) external view returns (bool) {
        return _authorizedOperations[operationKey(operation)];
    }
}
