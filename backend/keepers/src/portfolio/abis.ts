import {parseAbi} from "viem";

/** The `PortfolioPlan` tuple, named so viem decodes it into the same shape `types.ts` uses. */
const PLAN_LEG =
  "(uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[]";

export const PLAN_TUPLE =
  `(bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, ${PLAN_LEG} positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline)` as const;

const BREAKDOWN =
  "(uint256 allocationPenalty, uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint256 budgetPenalty, uint32 allocationWeight, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 budgetWeight, uint256 score)";

export const portfolioVaultAbi = parseAbi([
  "function portfolioId() view returns (bytes32)",
  "function mandateId() view returns (bytes32)",
  "function owner() view returns (address)",
  "function status() view returns (uint8)",
  "function version() view returns (uint32)",
  "function membershipVersion() view returns (uint32)",
  "function membershipHash() view returns (bytes32)",
  "function activeRoundId() view returns (uint256)",
  "function coordinator() view returns (address)",
  "function positionCount() view returns (uint8)",
  "function positions() view returns ((bytes32 positionId, address vault, bytes32 mandateId, bytes32 poolId, address currency0, address currency1, uint256 tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity, uint32 epoch, uint16 targetWeightBps)[])",
  "function positionAt(uint8 slot) view returns ((bytes32 positionId, address vault, bytes32 mandateId, bytes32 poolId, address currency0, address currency1, uint256 tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity, uint32 epoch, uint16 targetWeightBps))",
  "function riskBudget() view returns ((uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxTurnoverBps, uint16 maxWeightDeviationBps, uint8 maxPositions))",
  "function allocation() view returns (uint16[] targetWeightBps, uint16 maxWeightDeviationBps, uint32 updatedAt)",
]);

export const portfolioRegistryAbi = parseAbi([
  "event PortfolioRegistered(bytes32 indexed portfolioId, address indexed owner, address indexed vault, bytes32 mandateId)",
  "function vaultOf(bytes32 portfolioId) view returns (address)",
  "function isPortfolio(bytes32 portfolioId) view returns (bool)",
  "function isPoolEnabled(bytes32 poolId) view returns (bool)",
  "function poolConfig(bytes32 poolId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bool supported, bool initialized, uint64 registeredAt, uint64 updatedAt)",
  "function poolIds() view returns (bytes32[])",
  "function poolCount() view returns (uint256)",
]);

export const portfolioMandateRegistryAbi = parseAbi([
  "function mandateOf(bytes32 portfolioId) view returns ((bytes32 portfolioId, address owner, address vault, uint8 status, uint32 version, uint8 maxActivePositions, uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxWeightDeviationBps, uint16[] targetWeightBps, uint256 maxKeeperReward, uint32 proposalWindowSeconds, uint32 executionWindowSeconds, uint32 cooldownSeconds, (uint32 targetWidthTicks, uint32 maxWidthForPenalty, uint32 maxCenterDeviationTicks, uint32 allocationWeight, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 budgetWeight) scoring, uint64 createdAt, uint64 updatedAt, uint64 lastExecutedAt, (bytes32 poolId, uint128 maxAmount0, uint128 maxAmount1)[] poolLimits))",
  "function mandateVersionOf(bytes32 portfolioId) view returns (uint32)",
  "function planHash((bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, (uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[] positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline) plan) pure returns (bytes32)",
  "function validatePlan(bytes32 portfolioId, (bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, (uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[] positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline) plan) view returns (bool, bytes4)",
]);

export const portfolioCoordinatorAbi = parseAbi([
  "function openRound(bytes32 portfolioId) returns (uint256)",
  "function submitProposal(uint256 roundId, (bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, (uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[] positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline) plan) returns (uint256, bool)",
  "function finalizeRound(uint256 roundId) returns (uint256)",
  "function executeRound(uint256 roundId) returns (bytes32)",
  "function expireRound(uint256 roundId)",
  "function cancelRound(uint256 roundId)",
  "function activeRoundOf(bytes32 portfolioId) view returns (uint256)",
  "function isTriggerMet(bytes32 portfolioId) view returns (bool)",
  "function MAX_PROPOSALS_PER_ROUND() view returns (uint32)",
  "function getRound(uint256 roundId) view returns ((uint256 roundId, bytes32 portfolioId, address vault, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, bytes32 membershipHash, uint64 openedAt, uint64 proposalDeadline, uint64 executionDeadline, uint256 selectedProposalId, uint32 proposalCount, uint8 status))",
  "function getProposal(uint256 roundId, uint256 proposalId) view returns ((uint256 proposalId, uint256 roundId, address keeper, uint64 submittedAt, uint8 status, " +
    BREAKDOWN +
    " breakdown, " +
    PLAN_TUPLE +
    " plan))",
  "function getRoundProposals(uint256 roundId) view returns (uint256[])",
]);
