// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IMandateRegistry} from "./interfaces/IMandateRegistry.sol";
import {IPositionVault} from "./interfaces/IPositionVault.sol";
import {IRewardEscrow} from "./interfaces/IRewardEscrow.sol";

interface IERC20Reward {
    function transfer(address to, uint256 amount) external returns (bool);

    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title RewardEscrow
/// @notice Holds LP-funded keeper rewards per mandate and pays them only for a successful execution.
/// @dev Design boundaries:
///      - the LP (or anyone acting for it) funds a mandate's escrow before a round opens; the
///        coordinator checks the balance against the mandate's maximum reward at that point;
///      - only the mandate's coordinator can pay, only up to the mandate's reward cap, and only once
///        per round id, so a reward can never be claimed twice or by a foreign caller;
///      - no payout path exists for failed, expired or cancelled rounds: they simply never call here;
///      - the unused balance is refundable to the mandate owner after the mandate closes;
///      - accounting is per mandate, so one mandate can never spend another's rewards.
contract RewardEscrow is IRewardEscrow {
    struct Account {
        uint256 balance;
        uint256 totalDeposited;
        uint256 totalPaid;
        uint256 totalRefunded;
    }

    error Unauthorized();
    error InvalidConfiguration();
    error ZeroAmount();
    error InsufficientEscrow(uint256 available, uint256 required);
    error RewardAlreadyPaid(uint256 roundId);
    error RewardAboveMandateCap(uint256 amount, uint256 maximum);
    error MandateNotClosed(bytes32 mandateId);
    error MandateClosed(bytes32 mandateId);
    error TransferFailed();

    event RewardEscrowFunded(bytes32 indexed mandateId, address indexed funder, uint256 amount, uint256 balance);
    event KeeperRewardPaid(address indexed keeper, bytes32 indexed mandateId, uint256 amount);
    event RewardEscrowRefunded(bytes32 indexed mandateId, address indexed lp, uint256 amount);

    address public immutable rewardToken;
    IMandateRegistry public immutable MANDATE_REGISTRY;

    uint256 public totalEscrowed;
    uint256 public totalRewardsPaid;

    mapping(bytes32 => Account) private _accounts;
    mapping(uint256 => bool) public rewardPaid;

    constructor(address rewardToken_, address mandateRegistry_) {
        if (rewardToken_ == address(0) || mandateRegistry_ == address(0)) revert InvalidConfiguration();
        rewardToken = rewardToken_;
        MANDATE_REGISTRY = IMandateRegistry(mandateRegistry_);
    }

    // ------------------------------------------------------------------ funding

    /// @notice Fund a mandate's reward escrow. Permissionless: any address may top it up, but only
    ///         the mandate owner can ever claim the unused remainder.
    function deposit(bytes32 mandateId, uint256 amount) external {
        IMandateRegistry.Mandate memory mandate = MANDATE_REGISTRY.getMandate(mandateId);
        if (mandate.status == IMandateRegistry.MandateStatus.Closed) revert MandateClosed(mandateId);
        if (amount == 0) revert ZeroAmount();

        _safeTransferFrom(msg.sender, address(this), amount);

        Account storage account = _accounts[mandateId];
        account.balance += amount;
        account.totalDeposited += amount;
        totalEscrowed += amount;

        emit RewardEscrowFunded(mandateId, msg.sender, amount, account.balance);
    }

    // ------------------------------------------------------------------ payouts

    /// @notice Pay the selected keeper after a successful rebalance. Coordinator-only.
    /// @dev Effects precede the transfer, and `rewardPaid[roundId]` makes a repeated claim revert, so
    ///      neither a reentrant token nor a retried coordinator call can pay the same round twice.
    function payKeeper(bytes32 mandateId, uint256 roundId, address keeper, uint256 amount) external {
        IMandateRegistry.Mandate memory mandate = _requireCoordinator(mandateId);
        if (rewardPaid[roundId]) revert RewardAlreadyPaid(roundId);
        if (amount > mandate.maxKeeperReward) revert RewardAboveMandateCap(amount, mandate.maxKeeperReward);

        rewardPaid[roundId] = true;
        if (amount == 0) return;

        Account storage account = _accounts[mandateId];
        if (account.balance < amount) revert InsufficientEscrow(account.balance, amount);

        account.balance -= amount;
        account.totalPaid += amount;
        totalEscrowed -= amount;
        totalRewardsPaid += amount;

        _safeTransfer(keeper, amount);

        emit KeeperRewardPaid(keeper, mandateId, amount);
    }

    /// @notice Return the unused escrow to the LP after the mandate is closed.
    function refund(bytes32 mandateId) external returns (uint256 amount) {
        IMandateRegistry.Mandate memory mandate = MANDATE_REGISTRY.getMandate(mandateId);
        if (msg.sender != mandate.owner) revert Unauthorized();
        if (mandate.status != IMandateRegistry.MandateStatus.Closed) revert MandateNotClosed(mandateId);

        Account storage account = _accounts[mandateId];
        amount = account.balance;
        if (amount == 0) revert ZeroAmount();

        account.balance = 0;
        account.totalRefunded += amount;
        totalEscrowed -= amount;

        _safeTransfer(mandate.owner, amount);

        emit RewardEscrowRefunded(mandateId, mandate.owner, amount);
    }

    // ------------------------------------------------------------------ views

    function escrowOf(bytes32 mandateId) public view returns (uint256) {
        return _accounts[mandateId].balance;
    }

    function accountOf(bytes32 mandateId) external view returns (Account memory) {
        return _accounts[mandateId];
    }

    // ------------------------------------------------------------------ internals

    function _requireCoordinator(bytes32 mandateId) private view returns (IMandateRegistry.Mandate memory mandate) {
        mandate = MANDATE_REGISTRY.getMandate(mandateId);
        if (msg.sender != IPositionVault(mandate.vault).coordinator()) revert Unauthorized();
    }

    function _safeTransfer(address to, uint256 amount) private {
        (bool ok, bytes memory data) = rewardToken.call(abi.encodeCall(IERC20Reward.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _safeTransferFrom(address from, address to, uint256 amount) private {
        (bool ok, bytes memory data) = rewardToken.call(abi.encodeCall(IERC20Reward.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
