// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IKeeperRegistry} from "./interfaces/IKeeperRegistry.sol";

interface IERC20KeeperStake {
    function balanceOf(address account) external view returns (uint256);

    function transfer(address to, uint256 amount) external returns (bool);

    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title KeeperRegistry
/// @notice Open keeper registration, stake custody, bond locking and objective performance counters.
/// @dev Design boundaries:
///      - registration is permissionless, but a keeper must bond at least `minStake`;
///      - stake is split into available and locked; only available stake can be unstaked, so locked
///        collateral can never leave while commitments are open;
///      - unstaking always waits for `unstakeCooldown` and a second, separate withdrawal call;
///      - reputation is written only by addresses the admin registered as protocol operators, so a
///        keeper cannot inflate its own counters;
///      - there is no subjective slashing. The only penalty is the objective expiry penalty applied
///        to locked bond by `recordExpiry`, which a protocol contract can only call for a commitment
///        that is already open.
contract KeeperRegistry is IKeeperRegistry {
    error Unauthorized();
    error InvalidConfiguration();
    error AlreadyRegistered();
    error NotRegistered();
    error InsufficientStake();
    error InsufficientAvailableStake();
    error InsufficientLockedStake();
    error NoPendingUnstake();
    error UnstakeCooldownActive(uint64 unlockAt);
    error ZeroAmount();

    event KeeperRegistered(address indexed keeper, uint256 stake);
    event KeeperStakeChanged(address indexed keeper, uint256 newStake);
    event UnstakeRequested(address indexed keeper, uint256 amount, uint64 unlockAt);
    event StakeWithdrawn(address indexed keeper, uint256 amount);
    event BondLocked(address indexed keeper, uint256 amount, uint256 lockedStake);
    event BondReleased(address indexed keeper, uint256 amount, uint256 lockedStake);
    event KeeperExecutionRecorded(address indexed keeper, uint256 reward, uint32 successfulExecutions);
    event KeeperCommitmentExpired(address indexed keeper, uint256 indexed roundId, uint256 slashedAmount);
    event KeeperJailed(address indexed keeper, bool jailed);
    event OperatorUpdated(address indexed operator, bool allowed);
    event MinStakeUpdated(uint256 minStake);
    event UnstakeCooldownUpdated(uint32 cooldown);
    event ExpiryPenaltyUpdated(uint16 penaltyBps);
    event PenaltyRecipientUpdated(address indexed recipient);
    event AdminUpdated(address indexed admin);

    /// @dev Caps the objective expiry penalty so a mis-set parameter cannot confiscate a full bond.
    uint16 private constant MAX_EXPIRY_PENALTY_BPS = 5_000;
    uint16 private constant BPS_DENOMINATOR = 10_000;

    address public admin;
    address public penaltyRecipient;

    /// @notice Stake token. One registry, one collateral asset.
    address public immutable stakeToken;

    uint256 public minStake;
    uint32 public unstakeCooldown;
    uint16 public expiryPenaltyBps;
    uint256 public totalStaked;

    mapping(address => Keeper) private _keepers;
    mapping(address => bool) public isOperator;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    modifier onlyOperator() {
        if (!isOperator[msg.sender]) revert Unauthorized();
        _;
    }

    constructor(
        address stakeToken_,
        uint256 minStake_,
        uint32 unstakeCooldown_,
        uint16 expiryPenaltyBps_,
        address penaltyRecipient_
    ) {
        if (
            stakeToken_ == address(0) || penaltyRecipient_ == address(0) || minStake_ == 0
                || expiryPenaltyBps_ > MAX_EXPIRY_PENALTY_BPS
        ) revert InvalidConfiguration();

        admin = msg.sender;
        stakeToken = stakeToken_;
        minStake = minStake_;
        unstakeCooldown = unstakeCooldown_;
        expiryPenaltyBps = expiryPenaltyBps_;
        penaltyRecipient = penaltyRecipient_;
    }

    // ------------------------------------------------------------------ registration and staking

    /// @notice Register as a keeper by bonding at least the current minimum stake.
    function register(uint256 amount) external {
        Keeper storage keeper = _keepers[msg.sender];
        if (keeper.status != KeeperStatus.None) revert AlreadyRegistered();
        if (amount < minStake) revert InsufficientStake();

        keeper.status = KeeperStatus.Active;
        keeper.availableStake = amount;
        keeper.registeredAt = uint64(block.timestamp);
        keeper.lastActivityAt = uint64(block.timestamp);
        totalStaked += amount;

        _safeTransferFrom(stakeToken, msg.sender, address(this), amount);

        emit KeeperRegistered(msg.sender, amount);
        emit KeeperStakeChanged(msg.sender, amount);
    }

    /// @notice Add stake, which always becomes immediately available for bonding.
    function addStake(uint256 amount) external {
        Keeper storage keeper = _requireKeeper(msg.sender);
        if (amount == 0) revert ZeroAmount();

        keeper.availableStake += amount;
        keeper.lastActivityAt = uint64(block.timestamp);
        totalStaked += amount;

        _safeTransferFrom(stakeToken, msg.sender, address(this), amount);

        emit KeeperStakeChanged(msg.sender, keeper.availableStake + keeper.lockedStake);
    }

    /// @notice Start unstaking available stake. The amount leaves the bond immediately and can be
    ///         withdrawn only after the cooldown.
    /// @dev Locked stake is untouchable here: `amount` is bounded by `availableStake` only. A new
    ///      request restarts the cooldown for the combined pending amount.
    function requestUnstake(uint256 amount) external {
        Keeper storage keeper = _requireKeeper(msg.sender);
        if (amount == 0) revert ZeroAmount();
        if (amount > keeper.availableStake) revert InsufficientAvailableStake();

        keeper.availableStake -= amount;
        keeper.pendingUnstake += amount;
        keeper.unstakeUnlockAt = uint64(block.timestamp) + unstakeCooldown;

        emit UnstakeRequested(msg.sender, amount, keeper.unstakeUnlockAt);
        emit KeeperStakeChanged(msg.sender, keeper.availableStake + keeper.lockedStake);
    }

    /// @notice Withdraw a matured unstake request.
    function withdrawUnstaked() external {
        Keeper storage keeper = _requireKeeper(msg.sender);
        uint256 amount = keeper.pendingUnstake;
        if (amount == 0) revert NoPendingUnstake();
        if (block.timestamp < keeper.unstakeUnlockAt) revert UnstakeCooldownActive(keeper.unstakeUnlockAt);

        keeper.pendingUnstake = 0;
        keeper.unstakeUnlockAt = 0;
        totalStaked -= amount;

        _safeTransfer(stakeToken, msg.sender, amount);

        emit StakeWithdrawn(msg.sender, amount);
    }

    // ------------------------------------------------------------------ protocol bond operations

    /// @notice Move available stake into locked collateral for an open commitment.
    function lockBond(address keeperAddress, uint256 amount) external onlyOperator {
        Keeper storage keeper = _requireKeeper(keeperAddress);
        if (amount == 0) revert ZeroAmount();
        if (amount > keeper.availableStake) revert InsufficientAvailableStake();

        keeper.availableStake -= amount;
        keeper.lockedStake += amount;
        keeper.lastActivityAt = uint64(block.timestamp);

        emit BondLocked(keeperAddress, amount, keeper.lockedStake);
    }

    /// @notice Release locked collateral back to available stake after a commitment ends.
    function releaseBond(address keeperAddress, uint256 amount) external onlyOperator {
        Keeper storage keeper = _requireKeeper(keeperAddress);
        if (amount == 0) revert ZeroAmount();
        if (amount > keeper.lockedStake) revert InsufficientLockedStake();

        keeper.lockedStake -= amount;
        keeper.availableStake += amount;
        keeper.lastActivityAt = uint64(block.timestamp);

        emit BondReleased(keeperAddress, amount, keeper.lockedStake);
    }

    /// @notice Record a successful execution and the reward earned for it.
    /// @dev Counters only: paying the keeper belongs to the reward escrow/coordinator.
    function recordExecution(address keeperAddress, uint256 reward) external onlyOperator {
        Keeper storage keeper = _requireKeeper(keeperAddress);

        keeper.successfulExecutions += 1;
        keeper.totalRewardsEarned += reward;
        keeper.lastActivityAt = uint64(block.timestamp);

        emit KeeperExecutionRecorded(keeperAddress, reward, keeper.successfulExecutions);
    }

    /// @notice Record an expired commitment and apply the objective penalty to locked bond.
    /// @dev The only penalty path in the registry. It cannot touch available or pending stake, so a
    ///      misbehaving keeper can never lose more than the bond it actually committed, and the
    ///      penalty is a fixed, published percentage rather than a judgement call.
    function recordExpiry(address keeperAddress, uint256 roundId) external onlyOperator {
        Keeper storage keeper = _requireKeeper(keeperAddress);

        keeper.expiredCommitments += 1;
        keeper.lastActivityAt = uint64(block.timestamp);

        uint256 penalty = (keeper.lockedStake * expiryPenaltyBps) / BPS_DENOMINATOR;
        if (penalty > 0) {
            keeper.lockedStake -= penalty;
            totalStaked -= penalty;
            _safeTransfer(stakeToken, penaltyRecipient, penalty);
        }

        emit KeeperCommitmentExpired(keeperAddress, roundId, penalty);
    }

    // ------------------------------------------------------------------ views

    function getKeeper(address keeperAddress) external view returns (Keeper memory) {
        return _keepers[keeperAddress];
    }

    function bondableStake(address keeperAddress) public view returns (uint256) {
        Keeper storage keeper = _keepers[keeperAddress];
        return keeper.availableStake + keeper.lockedStake;
    }

    function isEligible(address keeperAddress) public view returns (bool) {
        Keeper storage keeper = _keepers[keeperAddress];
        if (keeper.status != KeeperStatus.Active) return false;
        return keeper.availableStake + keeper.lockedStake >= minStake;
    }

    /// @notice Successful executions divided by resolved commitments, in basis points.
    /// @dev Purely objective: derived from counters, never stored or editable.
    function successRateBps(address keeperAddress) external view returns (uint16) {
        Keeper storage keeper = _keepers[keeperAddress];
        uint256 resolved = uint256(keeper.successfulExecutions) + uint256(keeper.expiredCommitments);
        if (resolved == 0) return 0;
        return uint16((uint256(keeper.successfulExecutions) * BPS_DENOMINATOR) / resolved);
    }

    // ------------------------------------------------------------------ administration

    function setMinStake(uint256 minStake_) external onlyAdmin {
        if (minStake_ == 0) revert InvalidConfiguration();
        minStake = minStake_;
        emit MinStakeUpdated(minStake_);
    }

    function setUnstakeCooldown(uint32 cooldown) external onlyAdmin {
        unstakeCooldown = cooldown;
        emit UnstakeCooldownUpdated(cooldown);
    }

    function setExpiryPenaltyBps(uint16 penaltyBps) external onlyAdmin {
        if (penaltyBps > MAX_EXPIRY_PENALTY_BPS) revert InvalidConfiguration();
        expiryPenaltyBps = penaltyBps;
        emit ExpiryPenaltyUpdated(penaltyBps);
    }

    function setPenaltyRecipient(address recipient) external onlyAdmin {
        if (recipient == address(0)) revert InvalidConfiguration();
        penaltyRecipient = recipient;
        emit PenaltyRecipientUpdated(recipient);
    }

    function setOperator(address operator, bool allowed) external onlyAdmin {
        if (operator == address(0)) revert InvalidConfiguration();
        isOperator[operator] = allowed;
        emit OperatorUpdated(operator, allowed);
    }

    /// @notice Emergency suspension. Keeps custody intact and can be reversed.
    function setJailed(address keeperAddress, bool jailed) external onlyAdmin {
        Keeper storage keeper = _requireKeeper(keeperAddress);
        keeper.status = jailed ? KeeperStatus.Jailed : KeeperStatus.Active;
        emit KeeperJailed(keeperAddress, jailed);
    }

    function setAdmin(address admin_) external onlyAdmin {
        if (admin_ == address(0)) revert InvalidConfiguration();
        admin = admin_;
        emit AdminUpdated(admin_);
    }

    // ------------------------------------------------------------------ internals

    function _requireKeeper(address keeperAddress) private view returns (Keeper storage keeper) {
        keeper = _keepers[keeperAddress];
        if (keeper.status == KeeperStatus.None) revert NotRegistered();
    }

    function _safeTransfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20KeeperStake.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert InvalidConfiguration();
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20KeeperStake.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert InvalidConfiguration();
    }
}
