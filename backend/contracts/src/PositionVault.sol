// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {Actions} from "v4-periphery/src/libraries/Actions.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";

import {LiquidityAction, LiquidityOperation} from "./interfaces/IRebalanceXAuthorization.sol";
import {IPositionVault, IPositionVaultFactory} from "./interfaces/IPositionVault.sol";
import {IMandateRegistry} from "./interfaces/IMandateRegistry.sol";

/// @dev The only PositionManager surface this vault uses. Kept minimal so the vault cannot reach
///      unrelated periphery entrypoints.
interface IPositionManagerVaultCalls {
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;

    function nextTokenId() external view returns (uint256);

    function ownerOf(uint256 tokenId) external view returns (address);

    function getPositionLiquidity(uint256 tokenId) external view returns (uint128);
}

interface IERC20VaultCalls {
    function balanceOf(address account) external view returns (uint256);

    function transfer(address to, uint256 amount) external returns (bool);

    function transferFrom(address from, address to, uint256 amount) external returns (bool);

    function approve(address spender, uint256 amount) external returns (bool);
}

/// @title PositionVault
/// @notice Custody contract for exactly one LP mandate: one supported v4 pool, one PositionManager
///         NFT, one owner and one coordinator.
/// @dev Authority model:
///      - the LP owns the deposits, can pause/resume management, and can exit at any time;
///      - the coordinator can only request a range migration, never name a recipient;
///      - the vault is the only address that calls PositionManager, and only from
///        `initializePosition`, `executeRebalance` and `exitPosition`;
///      - every PositionManager call opens a short-lived execution context listing the exact
///        liquidity legs (ticks + signed delta) that call may touch. RebalanceXHook asks the
///        factory, which asks this vault, so any other liquidity modification is rejected.
///      No entrypoint accepts a caller-chosen target or recipient except `withdrawTokens`, which is
///      owner-only, limited to the pool's two currencies, and always pays the LP.
contract PositionVault is IPositionVault {
    error Unauthorized();
    error InvalidConfiguration();
    error InvalidStatus();
    error NotInitialized();
    error AlreadyInitialized();
    error InvalidTickRange();
    error TickSpacingMismatch();
    error ZeroAmount();
    error InsufficientDeposit();
    error UnsupportedToken();
    error DeadlineTooLong();
    error PositionManagerCallFailed();
    error RangeOutsideMandate();
    error Reentrancy();

    event Deposited(address indexed owner, uint256 amount0, uint256 amount1);
    event PositionInitialized(
        bytes32 indexed mandateId,
        uint256 indexed tokenId,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity,
        bytes32 executionId
    );
    event RebalanceExecuted(
        bytes32 indexed mandateId,
        bytes32 indexed executionId,
        uint256 oldTokenId,
        uint256 newTokenId,
        int24 newTickLower,
        int24 newTickUpper,
        uint128 newLiquidity
    );
    event ManagementPaused(address indexed owner, bytes32 indexed mandateId);
    event ManagementResumed(address indexed owner, bytes32 indexed mandateId);
    event PositionExited(
        bytes32 indexed mandateId, address indexed owner, uint256 indexed tokenId, bytes32 executionId
    );
    event TokensWithdrawn(address indexed owner, address indexed token, uint256 amount);

    /// @dev PositionManager rejects stale deadlines itself; this only bounds how far ahead a caller
    ///      may push one.
    uint256 private constant MAX_DEADLINE = 1 hours;

    /// @dev A rebalance authorizes at most two legs (remove old range, add new range).
    uint256 private constant MAX_LEGS = 2;

    address public immutable override factory;
    address public immutable override positionManager;
    address public immutable override owner;
    address public immutable override coordinator;
    bytes32 public immutable override mandateId;
    address public immutable permit2;

    PoolKey private _poolKey;

    Status public override status;
    uint256 public override positionTokenId;
    int24 public override currentTickLower;
    int24 public override currentTickUpper;
    uint128 public override positionLiquidity;

    bytes32 public override activeExecutionId;
    LiquidityAction public activeAction;

    Leg[MAX_LEGS] private _legs;
    uint256 private _legCount;

    uint256 private _executionNonce;
    bool private _executing;
    bool private _entered;

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyCoordinator() {
        if (msg.sender != coordinator) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (_entered) revert Reentrancy();
        _entered = true;
        _;
        _entered = false;
    }

    /// @param factory_ RebalanceX factory that registers this vault and answers the hook.
    /// @param positionManager_ Uniswap v4 PositionManager used for every position action.
    /// @param permit2_ Canonical Permit2 the PositionManager settles through.
    /// @param owner_ The LP. Sole deposit, pause, exit and withdrawal authority.
    /// @param coordinator_ The only address allowed to request a rebalance.
    /// @param mandateId_ Globally unique mandate identifier.
    /// @param key_ The single supported v4 pool this vault manages a position in.
    constructor(
        address factory_,
        address positionManager_,
        address permit2_,
        address owner_,
        address coordinator_,
        bytes32 mandateId_,
        PoolKey memory key_
    ) {
        if (
            factory_ == address(0) || positionManager_ == address(0) || permit2_ == address(0) || owner_ == address(0)
                || coordinator_ == address(0) || mandateId_ == bytes32(0)
        ) revert InvalidConfiguration();
        if (msg.sender != factory_) revert Unauthorized();
        if (Currency.unwrap(key_.currency0) == address(0) || Currency.unwrap(key_.currency1) == address(0)) {
            revert InvalidConfiguration();
        }
        if (Currency.unwrap(key_.currency0) >= Currency.unwrap(key_.currency1)) revert InvalidConfiguration();
        if (key_.tickSpacing <= 0) revert InvalidConfiguration();
        if (!IPositionVaultFactory(factory_).isSupportedPool(key_.toId())) revert InvalidConfiguration();
        if (address(key_.hooks) != IPositionVaultFactory(factory_).hook()) revert InvalidConfiguration();

        factory = factory_;
        positionManager = positionManager_;
        permit2 = permit2_;
        owner = owner_;
        coordinator = coordinator_;
        mandateId = mandateId_;

        _poolKey = key_;
        status = Status.Initializing;

        // PositionManager settles through Permit2 with this vault as the payer, so both approvals
        // are established once, for the pool's two currencies only.
        _approveSettlement(Currency.unwrap(key_.currency0));
        _approveSettlement(Currency.unwrap(key_.currency1));
    }

    // ------------------------------------------------------------------ LP custody

    /// @notice Deposit the pool's two tokens into vault custody before minting the position.
    /// @dev Only the LP can deposit, and tokens can only land in this vault.
    function deposit(uint256 amount0, uint256 amount1) external onlyOwner nonReentrant {
        if (status == Status.Exiting || status == Status.Closed) revert InvalidStatus();
        if (amount0 == 0 && amount1 == 0) revert ZeroAmount();

        if (amount0 > 0) _safeTransferFrom(Currency.unwrap(_poolKey.currency0), owner, address(this), amount0);
        if (amount1 > 0) _safeTransferFrom(Currency.unwrap(_poolKey.currency1), owner, address(this), amount1);

        emit Deposited(owner, amount0, amount1);
    }

    /// @notice Mint the vault's single v4 position from already-deposited balances.
    function initializePosition(
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity,
        uint128 amount0Max,
        uint128 amount1Max,
        uint64 deadline
    ) external onlyOwner nonReentrant returns (uint256 tokenId) {
        if (status != Status.Initializing || positionTokenId != 0) revert AlreadyInitialized();
        if (liquidity == 0) revert ZeroAmount();
        _validateRange(tickLower, tickUpper);
        _requireBalance(_poolKey.currency0, amount0Max);
        _requireBalance(_poolKey.currency1, amount1Max);
        _requireMandateRange(tickLower, tickUpper);

        bytes32 executionId = _openExecution(LiquidityAction.InitialMint);
        _addLeg(tickLower, tickUpper, int256(uint256(liquidity)));

        uint256 nextId = IPositionManagerVaultCalls(positionManager).nextTokenId();
        _modifyLiquidities(
            _initialMintCalldata(tickLower, tickUpper, liquidity, amount0Max, amount1Max, executionId),
            _checkedDeadline(deadline)
        );

        tokenId = nextId;
        _requireVaultOwns(tokenId);
        if (IPositionManagerVaultCalls(positionManager).getPositionLiquidity(tokenId) != liquidity) {
            revert PositionManagerCallFailed();
        }

        positionTokenId = tokenId;
        currentTickLower = tickLower;
        currentTickUpper = tickUpper;
        positionLiquidity = liquidity;
        status = Status.Active;
        _closeExecution();

        emit PositionInitialized(mandateId, tokenId, tickLower, tickUpper, liquidity, executionId);
    }

    // ------------------------------------------------------------------ management

    /// @notice Replace the managed range. Coordinator-only; the LP cannot be paid by this path.
    /// @dev Decrease of the old position and mint of the new one are batched in a single
    ///      PositionManager call, so assets never sit unmanaged between two transactions.
    function executeRebalance(RebalanceRequest calldata request, uint64 deadline)
        external
        onlyCoordinator
        nonReentrant
        returns (uint256 newTokenId)
    {
        if (status != Status.Active) revert InvalidStatus();
        if (positionTokenId == 0 || positionLiquidity == 0) revert NotInitialized();
        if (request.liquidity == 0) revert ZeroAmount();
        _validateRange(request.tickLower, request.tickUpper);

        uint256 oldTokenId = positionTokenId;
        uint128 oldLiquidity = positionLiquidity;
        int24 oldLower = currentTickLower;
        int24 oldUpper = currentTickUpper;

        bytes32 executionId = _openExecution(LiquidityAction.Rebalance);
        _addLeg(oldLower, oldUpper, -int256(uint256(oldLiquidity)));
        _addLeg(request.tickLower, request.tickUpper, int256(uint256(request.liquidity)));

        uint256 nextId = IPositionManagerVaultCalls(positionManager).nextTokenId();
        _modifyLiquidities(
            _rebalanceCalldata(oldTokenId, oldLiquidity, request, executionId), _checkedDeadline(deadline)
        );

        newTokenId = nextId;
        _requireVaultOwns(newTokenId);
        if (IPositionManagerVaultCalls(positionManager).getPositionLiquidity(newTokenId) != request.liquidity) {
            revert PositionManagerCallFailed();
        }

        positionTokenId = newTokenId;
        currentTickLower = request.tickLower;
        currentTickUpper = request.tickUpper;
        positionLiquidity = request.liquidity;
        _closeExecution();

        emit RebalanceExecuted(
            mandateId, executionId, oldTokenId, newTokenId, request.tickLower, request.tickUpper, request.liquidity
        );
    }

    /// @notice Stop new coordinator-driven rebalances. Funds stay in vault custody.
    function pauseManagement() external onlyOwner {
        if (status != Status.Active) revert InvalidStatus();
        status = Status.Paused;
        emit ManagementPaused(owner, mandateId);
    }

    /// @notice Re-enable rebalances after a pause.
    function resumeManagement() external onlyOwner {
        if (status != Status.Paused) revert InvalidStatus();
        status = Status.Active;
        emit ManagementResumed(owner, mandateId);
    }

    // ------------------------------------------------------------------ exit

    /// @notice Withdraw the position and close the mandate. Owner-only and deliberately
    ///         coordinator-free, so it works while management is paused, while the coordinator is
    ///         unavailable, and with no keeper involvement.
    function exitPosition(uint128 amount0Min, uint128 amount1Min, uint64 deadline)
        external
        onlyOwner
        nonReentrant
        returns (uint256 tokenId)
    {
        if (status != Status.Active && status != Status.Paused) revert InvalidStatus();
        tokenId = positionTokenId;
        uint128 liquidity = positionLiquidity;
        if (tokenId == 0 || liquidity == 0) revert NotInitialized();

        status = Status.Exiting;

        bytes32 executionId = _openExecution(LiquidityAction.Exit);
        _addLeg(currentTickLower, currentTickUpper, -int256(uint256(liquidity)));

        _modifyLiquidities(
            _exitCalldata(tokenId, liquidity, amount0Min, amount1Min, executionId), _checkedDeadline(deadline)
        );

        positionLiquidity = 0;
        status = Status.Closed;
        _closeExecution();

        emit PositionExited(mandateId, owner, tokenId, executionId);
    }

    /// @notice Withdraw one of the pool's tokens after the position has been closed.
    /// @dev The recipient is always the LP; callers cannot redirect assets.
    function withdrawTokens(address token, uint256 amount) external onlyOwner nonReentrant {
        if (status != Status.Closed) revert InvalidStatus();
        if (!_isPoolCurrency(token)) revert UnsupportedToken();
        if (amount == 0) revert ZeroAmount();

        _safeTransfer(token, owner, amount);
        emit TokensWithdrawn(owner, token, amount);
    }

    /// @notice Withdraw the vault's full balance of both pool currencies after exit.
    function withdrawAll() external onlyOwner nonReentrant {
        if (status != Status.Closed) revert InvalidStatus();

        _withdrawCurrency(Currency.unwrap(_poolKey.currency0));
        _withdrawCurrency(Currency.unwrap(_poolKey.currency1));
    }

    // ------------------------------------------------------------------ views

    function poolKey() external view override returns (PoolKey memory) {
        return _poolKey;
    }

    function poolId() external view override returns (PoolId) {
        return _poolKey.toId();
    }

    /// @notice Exact-match check used by the factory and therefore by RebalanceXHook.
    function isOperationAuthorized(LiquidityOperation calldata operation) external view override returns (bool) {
        if (!_executing || operation.executionId != activeExecutionId) return false;
        if (operation.action != activeAction) return false;
        if (PoolId.unwrap(operation.poolId) != PoolId.unwrap(_poolKey.toId())) return false;

        uint256 count = _legCount;
        for (uint256 i; i < count; ++i) {
            Leg storage leg = _legs[i];
            if (
                leg.tickLower == operation.tickLower && leg.tickUpper == operation.tickUpper
                    && leg.liquidityDelta == operation.liquidityDelta
            ) {
                return true;
            }
        }
        return false;
    }

    /// @notice The liquidity legs of the in-flight execution; empty when idle.
    function activeLegs() external view returns (Leg[] memory legs) {
        legs = new Leg[](_legCount);
        for (uint256 i; i < _legCount; ++i) {
            legs[i] = _legs[i];
        }
    }

    // ------------------------------------------------------------------ execution context

    function _openExecution(LiquidityAction action) private returns (bytes32 executionId) {
        executionId = keccak256(abi.encode(address(this), action, _executionNonce++));
        activeExecutionId = executionId;
        activeAction = action;
        _legCount = 0;
        _executing = true;
    }

    function _addLeg(int24 tickLower, int24 tickUpper, int256 liquidityDelta) private {
        uint256 index = _legCount;
        if (index >= MAX_LEGS) revert InvalidStatus();
        _legs[index] = Leg({tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: liquidityDelta});
        _legCount = index + 1;
    }

    function _closeExecution() private {
        delete activeExecutionId;
        delete activeAction;
        for (uint256 i; i < MAX_LEGS; ++i) {
            delete _legs[i];
        }
        _legCount = 0;
        _executing = false;
    }

    // ------------------------------------------------------------------ PositionManager calls

    /// @dev Single choke point for PositionManager interaction.
    function _modifyLiquidities(bytes memory unlockData, uint256 deadline) private {
        IPositionManagerVaultCalls(positionManager).modifyLiquidities(unlockData, deadline);
    }

    /// @dev MINT_POSITION + CLOSE_CURRENCY per currency. CLOSE_CURRENCY settles a debit and takes a
    ///      credit, both against this vault, so no recipient is ever supplied by a caller.
    function _initialMintCalldata(
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity,
        uint128 amount0Max,
        uint128 amount1Max,
        bytes32 executionId
    ) private view returns (bytes memory) {
        bytes memory hookData = _hookData(executionId, LiquidityAction.InitialMint);
        bytes memory actions = abi.encodePacked(
            uint8(Actions.MINT_POSITION), uint8(Actions.CLOSE_CURRENCY), uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(
            _poolKey, tickLower, tickUpper, uint256(liquidity), amount0Max, amount1Max, address(this), hookData
        );
        params[1] = abi.encode(_poolKey.currency0);
        params[2] = abi.encode(_poolKey.currency1);
        return abi.encode(actions, params);
    }

    /// @dev DECREASE_LIQUIDITY(old) + MINT_POSITION(new) + BURN_POSITION(old) + CLOSE_CURRENCY x2.
    ///      The burn is hook-free because the old position's liquidity is already zero.
    function _rebalanceCalldata(
        uint256 oldTokenId,
        uint128 oldLiquidity,
        RebalanceRequest calldata request,
        bytes32 executionId
    ) private view returns (bytes memory) {
        bytes memory hookData = _hookData(executionId, LiquidityAction.Rebalance);
        bytes memory actions = abi.encodePacked(
            uint8(Actions.DECREASE_LIQUIDITY),
            uint8(Actions.MINT_POSITION),
            uint8(Actions.BURN_POSITION),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](5);
        params[0] = abi.encode(oldTokenId, uint256(oldLiquidity), request.amount0Min, request.amount1Min, hookData);
        params[1] = abi.encode(
            _poolKey,
            request.tickLower,
            request.tickUpper,
            uint256(request.liquidity),
            request.amount0Max,
            request.amount1Max,
            address(this),
            hookData
        );
        params[2] = abi.encode(oldTokenId, uint128(0), uint128(0), bytes(""));
        params[3] = abi.encode(_poolKey.currency0);
        params[4] = abi.encode(_poolKey.currency1);
        return abi.encode(actions, params);
    }

    /// @dev DECREASE_LIQUIDITY(all) + BURN_POSITION + CLOSE_CURRENCY x2.
    function _exitCalldata(
        uint256 tokenId,
        uint128 liquidity,
        uint128 amount0Min,
        uint128 amount1Min,
        bytes32 executionId
    ) private view returns (bytes memory) {
        bytes memory hookData = _hookData(executionId, LiquidityAction.Exit);
        bytes memory actions = abi.encodePacked(
            uint8(Actions.DECREASE_LIQUIDITY),
            uint8(Actions.BURN_POSITION),
            uint8(Actions.CLOSE_CURRENCY),
            uint8(Actions.CLOSE_CURRENCY)
        );
        bytes[] memory params = new bytes[](4);
        params[0] = abi.encode(tokenId, uint256(liquidity), amount0Min, amount1Min, hookData);
        params[1] = abi.encode(tokenId, uint128(0), uint128(0), bytes(""));
        params[2] = abi.encode(_poolKey.currency0);
        params[3] = abi.encode(_poolKey.currency1);
        return abi.encode(actions, params);
    }

    function _hookData(bytes32 executionId, LiquidityAction action) private view returns (bytes memory) {
        return abi.encode(address(this), executionId, uint8(action));
    }

    // ------------------------------------------------------------------ validation and asset movement

    /// @dev The first range must fit the mandate's static rules: an active mandate for this vault,
    ///      in-bounds and spacing-aligned ticks, and a width inside `[minWidth, maxWidth]`. Centre
    ///      deviation and containment need a round reference tick, so they apply to proposals rather
    ///      than to the position that establishes the starting range.
    ///      The factory refuses to create a vault until its mandate registry is set, so the check is
    ///      always performed and cannot be skipped by a zero-registry deployment.
    function _requireMandateRange(int24 tickLower, int24 tickUpper) private view {
        if (!IMandateRegistry(IPositionVaultFactory(factory).mandateRegistry())
                .isInitialRangeAllowed(mandateId, tickLower, tickUpper)) {
            revert RangeOutsideMandate();
        }
    }

    function _validateRange(int24 tickLower, int24 tickUpper) private view {
        if (tickLower >= tickUpper) revert InvalidTickRange();
        if (tickLower < TickMath.MIN_TICK || tickUpper > TickMath.MAX_TICK) revert InvalidTickRange();
        int24 spacing = _poolKey.tickSpacing;
        if (tickLower % spacing != 0 || tickUpper % spacing != 0) revert TickSpacingMismatch();
    }

    function _checkedDeadline(uint64 deadline) private view returns (uint256) {
        if (deadline > block.timestamp + MAX_DEADLINE) revert DeadlineTooLong();
        return uint256(deadline);
    }

    function _requireBalance(Currency currency, uint256 amount) private view {
        if (IERC20VaultCalls(Currency.unwrap(currency)).balanceOf(address(this)) < amount) {
            revert InsufficientDeposit();
        }
    }

    function _requireVaultOwns(uint256 tokenId) private view {
        if (IPositionManagerVaultCalls(positionManager).ownerOf(tokenId) != address(this)) {
            revert PositionManagerCallFailed();
        }
    }

    function _isPoolCurrency(address token) private view returns (bool) {
        return token == Currency.unwrap(_poolKey.currency0) || token == Currency.unwrap(_poolKey.currency1);
    }

    function _approveSettlement(address token) private {
        _safeApprove(token, permit2, type(uint256).max);
        IAllowanceTransfer(permit2).approve(token, positionManager, type(uint160).max, type(uint48).max);
    }

    function _withdrawCurrency(address token) private {
        uint256 balance = IERC20VaultCalls(token).balanceOf(address(this));
        if (balance == 0) return;
        _safeTransfer(token, owner, balance);
        emit TokensWithdrawn(owner, token, balance);
    }

    function _safeTransfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20VaultCalls.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert PositionManagerCallFailed();
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20VaultCalls.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert PositionManagerCallFailed();
    }

    function _safeApprove(address token, address spender, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20VaultCalls.approve, (spender, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert InvalidConfiguration();
    }
}
