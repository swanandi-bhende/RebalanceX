import {parseAbi} from "viem";

/** ABIs for the calls the UI reads and writes. Kept minimal on purpose: the API serves the rich reads. */

export const mandateRegistryAbi = parseAbi([
  "struct MandateParams { bool requireTickContainment; uint24 targetWidth; uint24 minWidth; uint24 maxWidth; uint24 maxCenterDeviation; uint24 triggerBufferTicks; uint24 maxTickDrift; uint16 maxSlippageBps; uint128 maxAmount0; uint128 maxAmount1; uint256 maxKeeperReward; uint32 cooldownSeconds; uint32 proposalWindowSeconds; uint32 widthWeight; uint32 centerWeight; uint32 rewardWeight; }",
  "function createMandate(address vault, MandateParams params) returns (bytes32 mandateId)",
  "function updateMandate(bytes32 mandateId, MandateParams params)",
  "function pauseMandate(bytes32 mandateId)",
  "function resumeMandate(bytes32 mandateId)",
  "function isCooldownActive(bytes32 mandateId) view returns (bool)",
  "function getMandate(bytes32 mandateId) view returns ((bytes32 mandateId, address owner, address vault, bytes32 poolId, int24 tickSpacing, bool requireTickContainment, uint24 targetWidth, uint24 minWidth, uint24 maxWidth, uint24 maxCenterDeviation, uint24 triggerBufferTicks, uint24 maxTickDrift, uint16 maxSlippageBps, uint128 maxAmount0, uint128 maxAmount1, uint256 maxKeeperReward, uint32 cooldownSeconds, uint32 proposalWindowSeconds, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 version, uint8 status, uint64 createdAt, uint64 updatedAt, uint64 lastExecutedAt))",
]);

export const keeperRegistryAbi = parseAbi([
  "function register(uint256 amount)",
  "function minStake() view returns (uint256)",
  "function isEligible(address keeper) view returns (bool)",
  "function getKeeper(address keeper) view returns ((uint8 status, uint256 availableStake, uint256 lockedStake, uint256 pendingUnstake, uint64 unstakeUnlockAt, uint64 registeredAt, uint64 lastActivityAt, uint32 successfulExecutions, uint32 expiredCommitments, uint256 totalRewardsEarned))",
]);

export const coordinatorAbi = parseAbi([
  "function activeRoundOf(bytes32 mandateId) view returns (uint256)",
  "function openRound(bytes32 mandateId, int24 referenceTick) returns (uint256)",
  "function executeProposal(uint256 roundId) returns (uint256)",
  "function finalizeRound(uint256 roundId) returns (uint256)",
]);

export const vaultAbi = parseAbi([
  "function owner() view returns (address)",
  "function status() view returns (uint8)",
  "function currentTickLower() view returns (int24)",
  "function currentTickUpper() view returns (int24)",
  "function positionLiquidity() view returns (uint128)",
  "function mandateId() view returns (bytes32)",
]);

export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
]);
