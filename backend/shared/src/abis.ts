import {parseAbi} from "viem";

/** PoolManager pool creation; the only discovery path for pools. */
export const poolManagerEvents = parseAbi([
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
]);

export const factoryEvents = parseAbi([
  "event VaultCreated(bytes32 indexed mandateId, address indexed owner, address vault)",
  "event PoolSupportUpdated(bytes32 indexed poolId, bool supported)",
]);

export const mandateEvents = parseAbi([
  "event MandateCreated(bytes32 indexed mandateId, address indexed owner, address vault, bytes32 poolId)",
  "event MandateUpdated(bytes32 indexed mandateId, uint32 version)",
  "event MandatePaused(bytes32 indexed mandateId)",
  "event MandateResumed(bytes32 indexed mandateId)",
  "event MandateClosed(bytes32 indexed mandateId)",
  "event ExecutionRecorded(bytes32 indexed mandateId, uint64 executedAt)",
]);

export const keeperEvents = parseAbi([
  "event KeeperRegistered(address indexed keeper, uint256 stake)",
  "event KeeperStakeChanged(address indexed keeper, uint256 newStake)",
  "event UnstakeRequested(address indexed keeper, uint256 amount, uint64 unlockAt)",
  "event StakeWithdrawn(address indexed keeper, uint256 amount)",
  "event BondLocked(address indexed keeper, uint256 amount, uint256 lockedStake)",
  "event BondReleased(address indexed keeper, uint256 amount, uint256 lockedStake)",
  "event KeeperExecutionRecorded(address indexed keeper, uint256 reward, uint32 successfulExecutions)",
  "event KeeperCommitmentExpired(address indexed keeper, uint256 indexed roundId, uint256 slashedAmount)",
  "event KeeperJailed(address indexed keeper, bool jailed)",
]);

export const coordinatorEvents = parseAbi([
  "event RoundOpened(uint256 indexed roundId, bytes32 indexed mandateId, int24 referenceTick, uint64 proposalDeadline)",
  "event ProposalSubmitted(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper)",
  "event ProposalRejected(uint256 indexed roundId, uint256 indexed proposalId, bytes32 reasonCode)",
  "event ProposalSelected(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score)",
  "event RebalanceExecuted(bytes32 indexed mandateId, uint256 indexed roundId, address indexed keeper, uint256 oldTokenId, uint256 newTokenId, int24 newTickLower, int24 newTickUpper)",
  "event ProposalExpired(uint256 indexed roundId, uint256 indexed proposalId, uint256 slashedAmount)",
  "event RoundCancelled(uint256 indexed roundId)",
  "event RoundFailed(uint256 indexed roundId)",
]);

export const escrowEvents = parseAbi([
  "event RewardEscrowFunded(bytes32 indexed mandateId, address indexed funder, uint256 amount, uint256 balance)",
  "event KeeperRewardPaid(address indexed keeper, bytes32 indexed mandateId, uint256 amount)",
  "event RewardEscrowRefunded(bytes32 indexed mandateId, address indexed lp, uint256 amount)",
]);

export const vaultEvents = parseAbi([
  "event Deposited(address indexed owner, uint256 amount0, uint256 amount1)",
  "event PositionInitialized(bytes32 indexed mandateId, uint256 indexed tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity, bytes32 executionId)",
  "event RebalanceExecuted(bytes32 indexed mandateId, bytes32 indexed executionId, uint256 oldTokenId, uint256 newTokenId, int24 newTickLower, int24 newTickUpper, uint128 newLiquidity)",
  "event PositionExited(bytes32 indexed mandateId, address indexed owner, uint256 indexed tokenId, bytes32 executionId)",
  "event ManagementPaused(address indexed owner, bytes32 indexed mandateId)",
  "event ManagementResumed(address indexed owner, bytes32 indexed mandateId)",
]);

/** Every event group the indexer watches, keyed by the role of the emitting contract. */
export const eventGroups = {
  poolManager: poolManagerEvents,
  factory: factoryEvents,
  mandateRegistry: mandateEvents,
  keeperRegistry: keeperEvents,
  coordinator: coordinatorEvents,
  rewardEscrow: escrowEvents,
  vault: vaultEvents,
} as const;

export type EventGroup = keyof typeof eventGroups;

// ---------------------------------------------------------------------------- reads

export const mandateRegistryReads = parseAbi([
  "function getMandate(bytes32 mandateId) view returns ((bytes32 mandateId, address owner, address vault, bytes32 poolId, int24 tickSpacing, bool requireTickContainment, uint24 targetWidth, uint24 minWidth, uint24 maxWidth, uint24 maxCenterDeviation, uint24 triggerBufferTicks, uint24 maxTickDrift, uint16 maxSlippageBps, uint128 maxAmount0, uint128 maxAmount1, uint256 maxKeeperReward, uint32 cooldownSeconds, uint32 proposalWindowSeconds, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 version, uint8 status, uint64 createdAt, uint64 updatedAt, uint64 lastExecutedAt))",
  "function mandateForVault(address vault) view returns (bytes32)",
  "function canOpenRound(bytes32 mandateId) view returns (bool)",
  "function isCooldownActive(bytes32 mandateId) view returns (bool)",
]);

export const coordinatorReads = parseAbi([
  "function getRound(uint256 roundId) view returns ((uint256 roundId, bytes32 mandateId, address vault, bytes32 poolId, int24 referenceTick, int24 currentTickAtOpen, uint32 mandateVersion, uint64 openedAt, uint64 proposalDeadline, uint64 selectedAt, uint64 executionDeadline, uint256 selectedProposalId, uint256 bondLocked, uint32 proposalCount, uint8 status))",
  "function getProposal(uint256 roundId, uint256 proposalId) view returns ((uint256 proposalId, uint256 roundId, address keeper, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint256 requestedReward, uint32 mandateVersion, uint64 submittedAt, uint64 deadline, uint256 score, uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint8 status))",
  "function getRoundProposals(uint256 roundId) view returns (uint256[])",
  "function getScoreBreakdown(uint256 roundId, uint256 proposalId) view returns ((uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint256 widthWeight, uint256 centerWeight, uint256 rewardWeight, uint256 weightScale, uint256 score))",
  "function activeRoundOf(bytes32 mandateId) view returns (uint256)",
  "function roundCount() view returns (uint256)",
  "function executionWindow() view returns (uint32)",
]);

export const keeperRegistryReads = parseAbi([
  "function getKeeper(address keeper) view returns ((uint8 status, uint256 availableStake, uint256 lockedStake, uint256 pendingUnstake, uint64 unstakeUnlockAt, uint64 registeredAt, uint64 lastActivityAt, uint32 successfulExecutions, uint32 expiredCommitments, uint256 totalRewardsEarned))",
  "function isEligible(address keeper) view returns (bool)",
  "function successRateBps(address keeper) view returns (uint16)",
  "function minStake() view returns (uint256)",
]);

export const vaultReads = parseAbi([
  "function owner() view returns (address)",
  "function coordinator() view returns (address)",
  "function mandateId() view returns (bytes32)",
  "function poolKey() view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))",
  "function status() view returns (uint8)",
  "function positionTokenId() view returns (uint256)",
  "function positionLiquidity() view returns (uint128)",
  "function currentTickLower() view returns (int24)",
  "function currentTickUpper() view returns (int24)",
]);

export const stateViewReads = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);

export const factoryReads = parseAbi([
  "function isSupportedPool(bytes32 poolId) view returns (bool)",
  "function isRegisteredVault(address vault) view returns (bool)",
  "function hook() view returns (address)",
]);

export const escrowReads = parseAbi([
  "function escrowOf(bytes32 mandateId) view returns (uint256)",
  "function totalRewardsPaid() view returns (uint256)",
]);

export const erc20Reads = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address account) view returns (uint256)",
]);
