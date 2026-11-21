import {parseAbi} from "viem";

export const mandateRegistryAbi = parseAbi([
  "event MandateCreated(bytes32 indexed mandateId, address indexed owner, address vault, bytes32 poolId)",
  "function getMandate(bytes32 mandateId) view returns ((bytes32 mandateId, address owner, address vault, bytes32 poolId, int24 tickSpacing, bool requireTickContainment, uint24 targetWidth, uint24 minWidth, uint24 maxWidth, uint24 maxCenterDeviation, uint24 triggerBufferTicks, uint24 maxTickDrift, uint16 maxSlippageBps, uint128 maxAmount0, uint128 maxAmount1, uint256 maxKeeperReward, uint32 cooldownSeconds, uint32 proposalWindowSeconds, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 version, uint8 status, uint64 createdAt, uint64 updatedAt, uint64 lastExecutedAt))",
  "function isCooldownActive(bytes32 mandateId) view returns (bool)",
]);

export const vaultAbi = parseAbi([
  "function status() view returns (uint8)",
  "function positionTokenId() view returns (uint256)",
  "function positionLiquidity() view returns (uint128)",
  "function currentTickLower() view returns (int24)",
  "function currentTickUpper() view returns (int24)",
  "function coordinator() view returns (address)",
  "function poolKey() view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))",
]);

export const coordinatorAbi = parseAbi([
  "function activeRoundOf(bytes32 mandateId) view returns (uint256)",
  "function executionWindow() view returns (uint32)",
  "function openRound(bytes32 mandateId, int24 referenceTick) returns (uint256)",
  "function submitProposal(uint256 roundId, (int24 tickLower, int24 tickUpper, uint24 maxTickDrift, uint256 requestedReward, uint64 deadline) data) returns (uint256, bool)",
  "function finalizeRound(uint256 roundId) returns (uint256)",
  "function executeProposal(uint256 roundId) returns (uint256)",
  "function expireSelectedProposal(uint256 roundId) returns (uint256)",
  "function getRound(uint256 roundId) view returns ((uint256 roundId, bytes32 mandateId, address vault, bytes32 poolId, int24 referenceTick, int24 currentTickAtOpen, uint32 mandateVersion, uint64 openedAt, uint64 proposalDeadline, uint64 selectedAt, uint64 executionDeadline, uint256 selectedProposalId, uint256 bondLocked, uint32 proposalCount, uint8 status))",
  "function getProposal(uint256 roundId, uint256 proposalId) view returns ((uint256 proposalId, uint256 roundId, address keeper, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint256 requestedReward, uint32 mandateVersion, uint64 submittedAt, uint64 deadline, uint256 score, uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint8 status))",
]);

export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
]);

export const keeperRegistryAbi = parseAbi(["function isEligible(address keeper) view returns (bool)"]);
