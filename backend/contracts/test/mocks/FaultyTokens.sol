// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @dev ERC20 whose `transfer`/`transferFrom` report failure instead of moving tokens. Used to check
///      that the vault treats a false return value as a hard failure.
contract FalseReturnToken {
    string public name = "False Return Token";
    string public symbol = "FLS";
    uint8 public decimals = 18;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address, uint256) external pure returns (bool) {
        return false;
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }
}

/// @dev ERC20 that reverts on every transfer, modelling a paused or malicious token.
contract RevertingTransferToken {
    string public name = "Reverting Transfer Token";
    string public symbol = "REV";
    uint8 public decimals = 18;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    error TransfersDisabled();

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address, uint256) external pure returns (bool) {
        revert TransfersDisabled();
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        revert TransfersDisabled();
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }
}

/// @dev ERC20 that calls a pre-armed target during `transfer` and `transferFrom`, recording whether
///      the callback succeeded. Used to prove the vault's reentrancy guard rejects nested entry.
contract ReentrantToken {
    string public name = "Reentrant Token";
    string public symbol = "RENT";
    uint8 public decimals = 18;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    address public target;
    bytes public payload;
    bool public armed;
    bool public reentrySucceeded;

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    /// @notice Arms a single callback fired by the next transfer.
    function arm(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
        armed = true;
        reentrySucceeded = false;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _attemptReentry();
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        _attemptReentry();
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function _attemptReentry() private {
        if (!armed) return;
        armed = false;
        (bool ok,) = target.call(payload);
        reentrySucceeded = ok;
        armed = true;
    }
}
