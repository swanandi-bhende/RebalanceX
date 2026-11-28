// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPortfolioMandate} from "./interfaces/IPortfolioMandate.sol";
import {IPortfolioRegistry} from "./interfaces/IPortfolioRegistry.sol";
import {IPortfolioRewardEscrow} from "./interfaces/IPortfolioRewardEscrow.sol";
import {PortfolioTypes} from "./portfolio/PortfolioTypes.sol";

/// @dev Minimal custody surface the escrow needs: who owns the portfolio, who executes for it.
interface IPortfolioEscrowVault {
    function owner() external view returns (address);
    function coordinator() external view returns (address);
}

interface IERC20Escrow {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title PortfolioRewardEscrow
/// @notice Holds LP-funded keeper rewards per portfolio and pays them only for an executed round.
/// @dev Boundaries:
///      - the LP (or anyone) funds a portfolio's escrow before a round opens; the coordinator checks
///        the balance against the mandate's reward cap at open and again immediately before execution;
///      - only the portfolio's coordinator can pay, only up to the mandate cap, and only once per
///        round id, so a reward can never be claimed twice or by a foreign caller;
///      - expired, cancelled and failed rounds never call here, so they pay nothing;
///      - accounting is per portfolio, so one portfolio can never spend another's rewards.
contract PortfolioRewardEscrow is IPortfolioRewardEscrow {
    struct Account {
        uint256 balance;
        uint256 totalDeposited;
        uint256 totalPaid;
    }

    address public immutable rewardToken;
    IPortfolioRegistry public immutable PORTFOLIO_REGISTRY;
    IPortfolioMandate public immutable MANDATE_REGISTRY;

    uint256 public totalEscrowed;
    uint256 public totalRewardsPaid;

    mapping(bytes32 => Account) private _accounts;
    mapping(uint256 => bool) public rewardPaid;

    constructor(address rewardToken_, address portfolioRegistry_, address mandateRegistry_) {
        if (rewardToken_ == address(0) || portfolioRegistry_ == address(0) || mandateRegistry_ == address(0)) {
            revert InvalidConfiguration();
        }
        rewardToken = rewardToken_;
        PORTFOLIO_REGISTRY = IPortfolioRegistry(portfolioRegistry_);
        MANDATE_REGISTRY = IPortfolioMandate(mandateRegistry_);
    }

    // ------------------------------------------------------------------ funding

    /// @notice Fund a portfolio's reward escrow. Permissionless.
    function deposit(bytes32 portfolioId, uint256 amount) external {
        if (PORTFOLIO_REGISTRY.vaultOf(portfolioId) == address(0)) revert PortfolioNotRegistered(portfolioId);
        if (MANDATE_REGISTRY.mandateOf(portfolioId).status == PortfolioTypes.Status.Closed) {
            revert MandateClosed(portfolioId);
        }
        if (amount == 0) revert ZeroAmount();

        _safeTransferFrom(msg.sender, address(this), amount);

        Account storage account = _accounts[portfolioId];
        account.balance += amount;
        account.totalDeposited += amount;
        totalEscrowed += amount;

        emit EscrowFunded(portfolioId, msg.sender, amount, account.balance);
    }

    // ------------------------------------------------------------------ payouts

    /// @notice Pay the selected keeper for one executed round. Coordinator-only.
    /// @dev Effects precede the transfer, and `rewardPaid[roundId]` makes a repeated claim revert, so
    ///      neither a reentrant token nor a retried coordinator call can pay the same round twice.
    function payKeeper(bytes32 portfolioId, uint256 roundId, address keeper, uint256 amount) external {
        address vault = _vaultOf(portfolioId);
        if (msg.sender != IPortfolioEscrowVault(vault).coordinator()) revert Unauthorized();
        if (rewardPaid[roundId]) revert RewardAlreadyPaid(roundId);

        uint256 maximum = MANDATE_REGISTRY.mandateOf(portfolioId).maxKeeperReward;
        if (amount > maximum) revert RewardAboveMandateCap(amount, maximum);

        Account storage account = _accounts[portfolioId];
        if (account.balance < amount) revert InsufficientEscrow(account.balance, amount);

        rewardPaid[roundId] = true;
        account.balance -= amount;
        account.totalPaid += amount;
        totalEscrowed -= amount;
        totalRewardsPaid += amount;

        _safeTransfer(keeper, amount);
        emit KeeperRewardPaid(portfolioId, roundId, keeper, amount);
    }

    /// @notice Return the unused balance to the portfolio's LP after the mandate is closed.
    function refund(bytes32 portfolioId) external returns (uint256 amount) {
        address vault = _vaultOf(portfolioId);
        if (msg.sender != IPortfolioEscrowVault(vault).owner()) revert Unauthorized();
        if (MANDATE_REGISTRY.mandateOf(portfolioId).status != PortfolioTypes.Status.Closed) {
            revert MandateNotClosed(portfolioId);
        }

        Account storage account = _accounts[portfolioId];
        amount = account.balance;
        if (amount == 0) revert ZeroAmount();

        account.balance = 0;
        totalEscrowed -= amount;

        address owner = IPortfolioEscrowVault(vault).owner();
        _safeTransfer(owner, amount);
        emit EscrowRefunded(portfolioId, owner, amount);
    }

    // ------------------------------------------------------------------ views

    function escrowOf(bytes32 portfolioId) external view returns (uint256) {
        return _accounts[portfolioId].balance;
    }

    function accountOf(bytes32 portfolioId) external view returns (Account memory) {
        return _accounts[portfolioId];
    }

    // ------------------------------------------------------------------ internals

    function _vaultOf(bytes32 portfolioId) private view returns (address vault) {
        vault = PORTFOLIO_REGISTRY.vaultOf(portfolioId);
        if (vault == address(0)) revert PortfolioNotRegistered(portfolioId);
    }

    function _safeTransfer(address to, uint256 amount) private {
        (bool ok, bytes memory data) = rewardToken.call(abi.encodeCall(IERC20Escrow.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _safeTransferFrom(address from, address to, uint256 amount) private {
        (bool ok, bytes memory data) = rewardToken.call(abi.encodeCall(IERC20Escrow.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
