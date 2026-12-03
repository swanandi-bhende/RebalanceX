import {parseAbi} from "viem";

/**
 * ABIs for what the LP journey reads and writes.
 *
 * The LP side deliberately reads enforceable state directly from contracts — the mandate registry
 * and the vault — rather than trusting the index. The read API only supplies round/proposal history.
 */

const mandateParams =
  "(bool requireTickContainment, uint24 targetWidth, uint24 minWidth, uint24 maxWidth, uint24 maxCenterDeviation, uint24 triggerBufferTicks, uint24 maxTickDrift, uint16 maxSlippageBps, uint128 maxAmount0, uint128 maxAmount1, uint256 maxKeeperReward, uint32 cooldownSeconds, uint32 proposalWindowSeconds, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight)";

export const mandateRegistryAbi = parseAbi([
  `struct MandateParams { bool requireTickContainment; uint24 targetWidth; uint24 minWidth; uint24 maxWidth; uint24 maxCenterDeviation; uint24 triggerBufferTicks; uint24 maxTickDrift; uint16 maxSlippageBps; uint128 maxAmount0; uint128 maxAmount1; uint256 maxKeeperReward; uint32 cooldownSeconds; uint32 proposalWindowSeconds; uint32 widthWeight; uint32 centerWeight; uint32 rewardWeight; }`,
  `function createMandate(address vault, MandateParams params) returns (bytes32 mandateId)`,
  `function updateMandate(bytes32 mandateId, MandateParams params)`,
  `function pauseMandate(bytes32 mandateId)`,
  `function resumeMandate(bytes32 mandateId)`,
  `function closeMandate(bytes32 mandateId)`,
  `function isCooldownActive(bytes32 mandateId) view returns (bool)`,
  `function isInitialRangeAllowed(bytes32 mandateId, int24 tickLower, int24 tickUpper) view returns (bool)`,
  `function mandateForVault(address vault) view returns (bytes32)`,
  `function getMandate(bytes32 mandateId) view returns ((bytes32 mandateId, address owner, address vault, bytes32 poolId, int24 tickSpacing, bool requireTickContainment, uint24 targetWidth, uint24 minWidth, uint24 maxWidth, uint24 maxCenterDeviation, uint24 triggerBufferTicks, uint24 maxTickDrift, uint16 maxSlippageBps, uint128 maxAmount0, uint128 maxAmount1, uint256 maxKeeperReward, uint32 cooldownSeconds, uint32 proposalWindowSeconds, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 version, uint8 status, uint64 createdAt, uint64 updatedAt, uint64 lastExecutedAt))`,
]);

export const vaultAbi = parseAbi([
  "function owner() view returns (address)",
  "function coordinator() view returns (address)",
  "function factory() view returns (address)",
  "function positionManager() view returns (address)",
  "function mandateId() view returns (bytes32)",
  "function poolId() view returns (bytes32)",
  "function poolKey() view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))",
  "function status() view returns (uint8)",
  "function currentTickLower() view returns (int24)",
  "function currentTickUpper() view returns (int24)",
  "function positionLiquidity() view returns (uint128)",
  "function positionTokenId() view returns (uint256)",
  "function activeExecutionId() view returns (bytes32)",
  "function deposit(uint256 amount0, uint256 amount1)",
  "function initializePosition(int24 tickLower, int24 tickUpper, uint128 liquidity, uint128 amount0Max, uint128 amount1Max, uint64 deadline) returns (uint256 tokenId)",
  "function pauseManagement()",
  "function resumeManagement()",
  "function exitPosition(uint128 amount0Min, uint128 amount1Min, uint64 deadline) returns (uint256 tokenId)",
  "function withdrawAll()",
]);

export const factoryAbi = parseAbi([
  "function createVault((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bytes32 mandateId, address coordinator) returns (address vault)",
  "function getVault(address owner, bytes32 mandateId) view returns (address)",
  "function vaultsOf(address owner) view returns (address[])",
  "function vaultCount() view returns (uint256)",
  "function vaultAt(uint256 index) view returns (address)",
  "function isRegisteredVault(address vault) view returns (bool)",
  "function mandateRegistry() view returns (address)",
  "function hook() view returns (address)",
]);

export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
]);

export const rewardEscrowAbi = parseAbi([
  "function deposit(bytes32 mandateId, uint256 amount)",
  "function escrowOf(bytes32 mandateId) view returns (uint256)",
]);

export const positionManagerAbi = parseAbi([
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getPositionLiquidity(uint256 tokenId) view returns (uint128)",
  "function nextTokenId() view returns (uint256)",
]);

export const keeperRegistryAbi = parseAbi([
  "function register(uint256 amount)",
  "function addStake(uint256 amount)",
  "function requestUnstake(uint256 amount)",
  "function withdrawUnstaked()",
  "function minStake() view returns (uint256)",
  "function unstakeCooldown() view returns (uint32)",
  "function stakeToken() view returns (address)",
  "function successRateBps(address keeper) view returns (uint16)",
  "function isEligible(address keeper) view returns (bool)",
  "function getKeeper(address keeper) view returns ((uint8 status, uint256 availableStake, uint256 lockedStake, uint256 pendingUnstake, uint64 unstakeUnlockAt, uint64 registeredAt, uint64 lastActivityAt, uint32 successfulExecutions, uint32 expiredCommitments, uint256 totalRewardsEarned))",
]);

export const coordinatorAbi = parseAbi([
  "function activeRoundOf(bytes32 mandateId) view returns (uint256)",
  "function roundCount() view returns (uint256)",
  "function openRound(bytes32 mandateId, int24 referenceTick) returns (uint256)",
  "function executeProposal(uint256 roundId) returns (uint256)",
  "function finalizeRound(uint256 roundId) returns (uint256)",
  "function submitProposal(uint256 roundId, (int24 tickLower, int24 tickUpper, uint24 maxTickDrift, uint256 requestedReward, uint64 deadline) data) returns (uint256 proposalId, bool accepted)",
  "function getRound(uint256 roundId) view returns ((uint256 roundId, bytes32 mandateId, address vault, bytes32 poolId, int24 referenceTick, int24 currentTickAtOpen, uint32 mandateVersion, uint64 openedAt, uint64 proposalDeadline, uint64 selectedAt, uint64 executionDeadline, uint256 selectedProposalId, uint256 bondLocked, uint32 proposalCount, uint8 status))",
  "function getProposal(uint256 roundId, uint256 proposalId) view returns ((uint256 proposalId, uint256 roundId, address keeper, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint256 requestedReward, uint32 mandateVersion, uint64 submittedAt, uint64 deadline, uint256 score, uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint8 status))",
  "function getRoundProposals(uint256 roundId) view returns (uint256[])",
  "function executionWindow() view returns (uint32)",
  "event RoundOpened(uint256 indexed roundId, bytes32 indexed mandateId, int24 referenceTick, uint64 proposalDeadline)",
  "event ProposalSubmitted(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper)",
  "event ProposalRejected(uint256 indexed roundId, uint256 indexed proposalId, bytes32 reasonCode)",
  "event ProposalSelected(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score)",
  "function getScoreBreakdown(uint256 roundId, uint256 proposalId) view returns ((uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint256 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint256 weightScale, uint256 score))",
]);

export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);
