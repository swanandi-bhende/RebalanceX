import {parseAbi} from "viem";

/**
 * V2 portfolio ABIs, transcribed from `backend/contracts` (`PortfolioTypes`, `IPortfolioFactory`,
 * `IPortfolioRegistry`, `IPortfolioVault`, `IPortfolioMandate`, `IPortfolioExecution`,
 * `IPortfolioRiskBudget`, `IPortfolioRewardEscrow`).
 *
 * V1 lives in `lib/abis.ts` and is untouched: the two generations share no function names on the
 * same contract, so importing both is safe.
 */

export const poolKeyComponents = [
  {name: "currency0", type: "address"},
  {name: "currency1", type: "address"},
  {name: "fee", type: "uint24"},
  {name: "tickSpacing", type: "int24"},
  {name: "hooks", type: "address"},
] as const;

export const scoringComponents = [
  {name: "targetWidthTicks", type: "uint32"},
  {name: "maxWidthForPenalty", type: "uint32"},
  {name: "maxCenterDeviationTicks", type: "uint32"},
  {name: "allocationWeight", type: "uint32"},
  {name: "widthWeight", type: "uint32"},
  {name: "centerWeight", type: "uint32"},
  {name: "rewardWeight", type: "uint32"},
  {name: "budgetWeight", type: "uint32"},
] as const;

export const mandateParamsComponents = [
  {name: "maxActivePositions", type: "uint8"},
  {name: "maxAmount0PerPosition", type: "uint128"},
  {name: "maxAmount1PerPosition", type: "uint128"},
  {name: "maxPortfolioAmount0", type: "uint256"},
  {name: "maxPortfolioAmount1", type: "uint256"},
  {name: "maxWeightDeviationBps", type: "uint16"},
  {name: "targetWeightBps", type: "uint16[]"},
  {name: "maxKeeperReward", type: "uint256"},
  {name: "proposalWindowSeconds", type: "uint32"},
  {name: "executionWindowSeconds", type: "uint32"},
  {name: "cooldownSeconds", type: "uint32"},
  {name: "scoring", type: "tuple", components: scoringComponents},
  {name: "permittedPools", type: "bytes32[]"},
  {name: "poolMaxAmount0", type: "uint128[]"},
  {name: "poolMaxAmount1", type: "uint128[]"},
] as const;

export const riskBudgetComponents = [
  {name: "maxAmount0PerPosition", type: "uint128"},
  {name: "maxAmount1PerPosition", type: "uint128"},
  {name: "maxPortfolioAmount0", type: "uint256"},
  {name: "maxPortfolioAmount1", type: "uint256"},
  {name: "maxTurnoverBps", type: "uint16"},
  {name: "maxWeightDeviationBps", type: "uint16"},
  {name: "maxPositions", type: "uint8"},
] as const;

export const mintRequestComponents = [
  {name: "keys", type: "tuple[]", components: poolKeyComponents},
  {name: "tickLower", type: "int24[]"},
  {name: "tickUpper", type: "int24[]"},
  {name: "liquidity", type: "uint128[]"},
  {name: "amount0Max", type: "uint128[]"},
  {name: "amount1Max", type: "uint128[]"},
] as const;

export const portfolioPositionComponents = [
  {name: "positionId", type: "bytes32"},
  {name: "vault", type: "address"},
  {name: "mandateId", type: "bytes32"},
  {name: "poolId", type: "bytes32"},
  {name: "currency0", type: "address"},
  {name: "currency1", type: "address"},
  {name: "tokenId", type: "uint256"},
  {name: "tickLower", type: "int24"},
  {name: "tickUpper", type: "int24"},
  {name: "liquidity", type: "uint128"},
  {name: "epoch", type: "uint32"},
  {name: "targetWeightBps", type: "uint16"},
] as const;

export const portfolioRegistryAbi = parseAbi([
  "event PortfolioRegistered(bytes32 indexed portfolioId, address indexed vault, address indexed owner, bytes32 mandateId)",
  "event PoolRegistered(bytes32 indexed poolId, (address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key)",
  "function isPortfolio(bytes32 portfolioId) view returns (bool)",
  "function vaultOf(bytes32 portfolioId) view returns (address)",
  "function portfolioOf(address vault) view returns (bytes32)",
  "function isSupportedPool(bytes32 poolId) view returns (bool)",
  "function isPoolEnabled(bytes32 poolId) view returns (bool)",
  "function hook() view returns (address)",
  "function maxPositions() view returns (uint8)",
  "function factory() view returns (address)",
  "function portfolioCountOf(address owner) view returns (uint256)",
  "function portfolioAt(address owner, uint256 index) view returns (bytes32)",
  "function portfoliosOf(address owner) view returns (bytes32[])",
  "function poolCount() view returns (uint256)",
  "function poolConfig(bytes32 poolId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bool supported, bool initialized, uint64 registeredAt, uint64 updatedAt)",
  "function portfolioView(bytes32 portfolioId) view returns ((bytes32 portfolioId, address owner, bytes32 mandateId, uint8 status, uint32 version, uint32 membershipVersion, bytes32 membershipHash, uint64 createdAt, uint64 updatedAt, uint256 activeRoundId, uint8 positionCount))",
]);

export const portfolioFactoryAbi = parseAbi([
  "event PortfolioCreated(bytes32 indexed portfolioId, address indexed owner, address indexed vault, bytes32 mandateId, uint32 nonce)",
  "function createPortfolio(bytes32 mandateId) returns (address vault, bytes32 portfolioId)",
  "function creationPaused() view returns (bool)",
  "function portfolioCountOf(address owner) view returns (uint256)",
  "function portfolioAt(address owner, uint256 index) view returns (bytes32)",
  "function registry() view returns (address)",
]);

export const portfolioVaultAbi = parseAbi([
  "event Deposited(bytes32 indexed portfolioId, address indexed currency, uint256 amount)",
  "event Withdrawn(bytes32 indexed portfolioId, address indexed currency, uint256 amount)",
  "event EmergencyExited(bytes32 indexed portfolioId, uint8 positionsClosed)",
  "event AllocationUpdated(bytes32 indexed portfolioId, uint16[] targetWeightBps, uint16 maxWeightDeviationBps)",
  "event RiskBudgetUpdated(bytes32 indexed portfolioId, (uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxTurnoverBps, uint16 maxWeightDeviationBps, uint8 maxPositions) budget)",
  "event CoordinatorUpdated(bytes32 indexed portfolioId, address indexed coordinator)",
  "function owner() view returns (address)",
  "function coordinator() view returns (address)",
  "function status() view returns (uint8)",
  "function version() view returns (uint32)",
  "function positionCount() view returns (uint8)",
  "function positions() view returns ((bytes32 positionId, address vault, bytes32 mandateId, bytes32 poolId, address currency0, address currency1, uint256 tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity, uint32 epoch, uint16 targetWeightBps)[])",
  "function allocation() view returns ((uint16[] targetWeightBps, uint16 maxWeightDeviationBps, uint32 updatedAt))",
  "function riskBudget() view returns ((uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxTurnoverBps, uint16 maxWeightDeviationBps, uint8 maxPositions))",
  "function setCoordinator(address coordinator)",
  "function setAllocation(uint16[] targetWeightBps, uint16 maxWeightDeviationBps)",
  "function setRiskBudget((uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxTurnoverBps, uint16 maxWeightDeviationBps, uint8 maxPositions) budget)",
  "function deposit(address currency, uint256 amount)",
  "function withdraw(address currency, uint256 amount)",
  "function addPositions(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)[] keys, int24[] tickLower, int24[] tickUpper, uint128[] liquidity, uint128[] amount0Max, uint128[] amount1Max) request, uint64 deadline) returns (uint256[] tokenIds)",
  "function exitAll(uint128[] amount0Min, uint128[] amount1Min, uint64 deadline)",
  "function activeRoundId() view returns (uint256)",
  "function childVaults() view returns (address[])",
  "function childVaultCount() view returns (uint8)",
  "function isChildVault(address vault) view returns (bool)",
  "function tokenPair() view returns (address currency0, address currency1)",
  "function targetWeightBps(uint8 slot) view returns (uint16)",
  "function pauseManagement()",
  "function resumeManagement()",
  "function addChildVault(address childVault)",
  "function removeChildVault(address childVault)",
]);

export const portfolioMandateAbi = parseAbi([
  "function createMandate(bytes32 portfolioId, (uint8 maxActivePositions, uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxWeightDeviationBps, uint16[] targetWeightBps, uint256 maxKeeperReward, uint32 proposalWindowSeconds, uint32 executionWindowSeconds, uint32 cooldownSeconds, (uint32 targetWidthTicks, uint32 maxWidthForPenalty, uint32 maxCenterDeviationTicks, uint32 allocationWeight, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 budgetWeight) scoring, bytes32[] permittedPools, uint128[] poolMaxAmount0, uint128[] poolMaxAmount1) params)",
  "function updateMandate(bytes32 portfolioId, (uint8 maxActivePositions, uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxWeightDeviationBps, uint16[] targetWeightBps, uint256 maxKeeperReward, uint32 proposalWindowSeconds, uint32 executionWindowSeconds, uint32 cooldownSeconds, (uint32 targetWidthTicks, uint32 maxWidthForPenalty, uint32 maxCenterDeviationTicks, uint32 allocationWeight, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 budgetWeight) scoring, bytes32[] permittedPools, uint128[] poolMaxAmount0, uint128[] poolMaxAmount1) params)",
  "function mandateVersionOf(bytes32 portfolioId) view returns (uint32)",
  "function planHash((bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, (uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[] positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline) plan) pure returns (bytes32)",
  "function validatePlan(bytes32 portfolioId, (bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, (uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[] positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline) plan) view returns (bool ok, bytes4 reason)",
  "function mandateOf(bytes32 portfolioId) view returns ((bytes32 portfolioId, address owner, address vault, uint8 status, uint32 version, uint8 maxActivePositions, uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxWeightDeviationBps, uint16[] targetWeightBps, uint256 maxKeeperReward, uint32 proposalWindowSeconds, uint32 executionWindowSeconds, uint32 cooldownSeconds, (uint32 targetWidthTicks, uint32 maxWidthForPenalty, uint32 maxCenterDeviationTicks, uint32 allocationWeight, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 budgetWeight) scoring, uint64 createdAt, uint64 updatedAt, uint64 lastExecutedAt, (bytes32 poolId, uint128 maxAmount0, uint128 maxAmount1)[] poolLimits))",
]);

export const portfolioEscrowAbi = parseAbi([
  "function deposit(bytes32 portfolioId, uint256 amount)",
  "function escrowOf(bytes32 portfolioId) view returns (uint256)",
]);

export const portfolioCoordinatorAbi = parseAbi([
  "event RoundOpened(uint256 indexed roundId, bytes32 indexed portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint64 proposalDeadline)",
  "event ProposalSubmitted(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score)",
  "event ProposalRejected(uint256 indexed roundId, uint256 indexed proposalId, bytes4 reason)",
  "event ProposalSelected(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score)",
  "event PlanExecuted(bytes32 indexed portfolioId, uint256 indexed roundId, uint256 indexed proposalId, address keeper, bytes32 executionId)",
  "event RoundExpired(uint256 indexed roundId)",
  "event RoundCancelled(uint256 indexed roundId)",
  "event RoundFailed(uint256 indexed roundId)",
  "function openRound(bytes32 portfolioId) returns (uint256)",
  "function submitProposal(uint256 roundId, (bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, (uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[] positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline) plan) returns (uint256 proposalId, bool accepted)",
  "function finalizeRound(uint256 roundId) returns (uint256)",
  "function executeRound(uint256 roundId) returns (bytes32)",
  "function expireRound(uint256 roundId)",
  "function cancelRound(uint256 roundId)",
  "function getRound(uint256 roundId) view returns ((uint256 roundId, bytes32 portfolioId, address vault, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, bytes32 membershipHash, uint64 openedAt, uint64 proposalDeadline, uint64 executionDeadline, uint256 selectedProposalId, uint32 proposalCount, uint8 status))",
  "function getProposal(uint256 roundId, uint256 proposalId) view returns ((uint256 proposalId, uint256 roundId, address keeper, uint64 submittedAt, uint8 status, (uint256 allocationPenalty, uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint256 budgetPenalty, uint32 allocationWeight, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 budgetWeight, uint256 score) breakdown, (bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, (uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[] positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline) plan))",
  "function getRoundProposals(uint256 roundId) view returns (uint256[])",
  "function roundCount() view returns (uint256)",
  "function activeRoundOf(bytes32 portfolioId) view returns (uint256)",
  "function isTriggerMet(bytes32 portfolioId) view returns (bool)",
]);

/** Round status names, index = `PortfolioCoordinator.RoundStatus`. */
export const PORTFOLIO_ROUND_STATUS = ["None", "Open", "Selected", "Executed", "Expired", "Cancelled", "Failed"] as const;

/** Proposal status names, index = `PortfolioCoordinator.ProposalStatus`. */
export const PORTFOLIO_PROPOSAL_STATUS = [
  "None",
  "Submitted",
  "Selected",
  "Executed",
  "Rejected",
  "Cancelled",
  "Expired",
  "Failed",
] as const;

/** Status names, index = `PortfolioTypes.Status`. `None` is the zero value. */
export const PORTFOLIO_STATUS = ["None", "Active", "Paused", "Exiting", "Closed"] as const;

export const portfolioStatusName = (code?: number): string =>
  code === undefined ? "Unknown" : (PORTFOLIO_STATUS[code] ?? "Unknown");
