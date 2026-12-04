import {parseAbi} from "viem";

/**
 * V2 portfolio event ABIs, one group per emitting contract.
 *
 * Groups exist because several names repeat with different shapes: the coordinator and the vault
 * both emit `PlanExecuted`, and `Deposited` is `(portfolioId, currency, amount)` here but
 * `(owner, amount0, amount1)` in the V1 vault. Decoding is therefore always address-scoped.
 */
export const portfolioRegistryEvents = parseAbi([
  "event PortfolioRegistered(bytes32 indexed portfolioId, address indexed owner, address indexed vault, bytes32 mandateId)",
  "event PoolRegistered(bytes32 indexed poolId, address currency0, address currency1, uint24 fee, int24 tickSpacing, address hook)",
  "event PoolSupportUpdated(bytes32 indexed poolId, bool supported)",
  "event PortfolioVaultImplementationUpdated(address indexed implementation)",
  "event FactoryUpdated(address indexed factory)",
  "event HookUpdated(address indexed hook)",
  "event AdminUpdated(address indexed admin)",
  "event ExecutionOpened(address indexed portfolio, bytes32 indexed executionId, uint8 action, uint8 legCount)",
  "event ExecutionClosed(address indexed portfolio, bytes32 indexed executionId)",
]);

export const portfolioFactoryEvents = parseAbi([
  "event PortfolioCreated(bytes32 indexed portfolioId, address indexed owner, address indexed vault, bytes32 mandateId, uint32 nonce)",
  "event CreationPausedUpdated(bool paused)",
  "event AdminUpdated(address indexed admin)",
]);

export const portfolioVaultEvents = parseAbi([
  "event PortfolioStatusChanged(bytes32 indexed portfolioId, uint8 status)",
  "event EmergencyExited(bytes32 indexed portfolioId, uint8 positionsClosed)",
  "event CapitalAllocated(bytes32 indexed portfolioId, bytes32 indexed executionId, uint8 indexed sourceSlot, uint8 destinationSlot, uint128 sourceLiquidity, uint128 destinationLiquidity)",
  "event Deposited(bytes32 indexed portfolioId, address indexed currency, uint256 amount)",
  "event Withdrawn(bytes32 indexed portfolioId, address indexed currency, uint256 amount)",
  "event PlanExecuted(bytes32 indexed portfolioId, bytes32 executionId, uint256 activeRoundId)",
  "event PositionAdded(bytes32 indexed portfolioId, uint8 indexed slot, bytes32 positionId, bytes32 indexed poolId, uint256 tokenId, int24 tickLower, int24 tickUpper)",
  "event PositionRemoved(bytes32 indexed portfolioId, uint8 indexed slot, bytes32 positionId, uint256 tokenId)",
  "event PositionUpdated(bytes32 indexed portfolioId, uint8 indexed slot, uint256 tokenId, int24 tickLower, int24 tickUpper)",
  "event ChildVaultAdded(bytes32 indexed portfolioId, address indexed childVault, uint8 index)",
  "event ChildVaultRemoved(bytes32 indexed portfolioId, address indexed childVault, uint8 index)",
  "event AllocationUpdated(bytes32 indexed portfolioId, uint16[] targetWeightBps, uint16 maxWeightDeviationBps)",
  "event RiskBudgetUpdated(bytes32 indexed portfolioId, (uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxTurnoverBps, uint16 maxWeightDeviationBps, uint8 maxPositions) budget)",
  "event ManagementPaused(bytes32 indexed portfolioId, address indexed owner)",
  "event ManagementResumed(bytes32 indexed portfolioId, address indexed owner)",
  "event CoordinatorUpdated(bytes32 indexed portfolioId, address indexed coordinator)",
]);

export const portfolioMandateEvents = parseAbi([
  "event MandateCreated(bytes32 indexed portfolioId, address indexed owner, uint32 version)",
  "event MandateUpdated(bytes32 indexed portfolioId, uint32 version)",
  "event MandatePaused(bytes32 indexed portfolioId)",
  "event MandateResumed(bytes32 indexed portfolioId)",
  "event MandateClosed(bytes32 indexed portfolioId)",
  "event ExecutionRecorded(bytes32 indexed portfolioId, uint64 executedAt)",
]);

export const portfolioCoordinatorEvents = parseAbi([
  "event RoundOpened(uint256 indexed roundId, bytes32 indexed portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint64 proposalDeadline)",
  "event ProposalSubmitted(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score)",
  "event ProposalRejected(uint256 indexed roundId, uint256 indexed proposalId, bytes4 reason)",
  "event ProposalSelected(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score)",
  "event PlanExecuted(bytes32 indexed portfolioId, uint256 indexed roundId, uint256 indexed proposalId, address keeper, bytes32 executionId)",
  "event RoundExpired(uint256 indexed roundId)",
  "event RoundCancelled(uint256 indexed roundId)",
  "event RoundFailed(uint256 indexed roundId)",
  "event AdminUpdated(address indexed admin)",
]);

export const portfolioEscrowEvents = parseAbi([
  "event EscrowFunded(bytes32 indexed portfolioId, address indexed funder, uint256 amount, uint256 balance)",
  "event KeeperRewardPaid(bytes32 indexed portfolioId, uint256 indexed roundId, address indexed keeper, uint256 amount)",
  "event EscrowRefunded(bytes32 indexed portfolioId, address indexed owner, uint256 amount)",
]);

/** Every V2 event group, keyed by the role of the emitting contract. */
export const portfolioEventGroups = {
  portfolioRegistry: portfolioRegistryEvents,
  portfolioFactory: portfolioFactoryEvents,
  portfolioVault: portfolioVaultEvents,
  portfolioMandate: portfolioMandateEvents,
  portfolioCoordinator: portfolioCoordinatorEvents,
  portfolioEscrow: portfolioEscrowEvents,
} as const;

// ---------------------------------------------------------------------------- reads

const SCORING =
  "(uint32 targetWidthTicks, uint32 maxWidthForPenalty, uint32 maxCenterDeviationTicks, uint32 allocationWeight, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 budgetWeight)";
const POOL_LIMIT = "(bytes32 poolId, uint128 maxAmount0, uint128 maxAmount1)[]";
const POSITION =
  "(bytes32 positionId, address vault, bytes32 mandateId, bytes32 poolId, address currency0, address currency1, uint256 tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity, uint32 epoch, uint16 targetWeightBps)[]";
const BREAKDOWN =
  "(uint256 allocationPenalty, uint256 widthPenalty, uint256 centerPenalty, uint256 rewardPenalty, uint256 budgetPenalty, uint32 allocationWeight, uint32 widthWeight, uint32 centerWeight, uint32 rewardWeight, uint32 budgetWeight, uint256 score)";
const PLAN =
  "(bytes32 portfolioId, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, uint256 roundId, address keeper, bytes32 membershipHash, bytes32 planHash, (uint8 slot, address vault, int24 tickLower, int24 tickUpper, int24 referenceTick, uint24 maxTickDrift, uint16 targetWeightBps, uint128 targetLiquidity, uint128 amount0, uint128 amount1)[] positions, uint256 requestedReward, uint64 proposalDeadline, uint64 executionDeadline)";

export const portfolioRegistryReads = parseAbi([
  "function portfolioView(bytes32 portfolioId) view returns ((bytes32 portfolioId, address owner, bytes32 mandateId, uint8 status, uint32 version, uint32 membershipVersion, bytes32 membershipHash, uint64 createdAt, uint64 updatedAt, uint256 activeRoundId, uint8 positionCount))",
  "function vaultOf(bytes32 portfolioId) view returns (address)",
  "function portfolioOf(address vault) view returns (bytes32)",
  "function portfoliosOf(address owner) view returns (bytes32[])",
  "function portfolioCountOf(address owner) view returns (uint256)",
  "function portfolioAt(address owner, uint256 index) view returns (bytes32)",
  "function isPoolEnabled(bytes32 poolId) view returns (bool)",
  "function isSupportedPool(bytes32 poolId) view returns (bool)",
  "function maxPositions() view returns (uint8)",
  "function poolConfig(bytes32 poolId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bool supported, bool initialized, uint64 registeredAt, uint64 updatedAt)",
]);

export const portfolioVaultReads = parseAbi([
  "function portfolioId() view returns (bytes32)",
  "function mandateId() view returns (bytes32)",
  "function owner() view returns (address)",
  "function coordinator() view returns (address)",
  "function status() view returns (uint8)",
  "function version() view returns (uint32)",
  "function createdAt() view returns (uint64)",
  "function membershipVersion() view returns (uint32)",
  "function membershipHash() view returns (bytes32)",
  "function activeRoundId() view returns (uint256)",
  "function positionCount() view returns (uint8)",
  `function positions() view returns (${POSITION})`,
  "function childVaults() view returns (address[])",
  "function allocation() view returns ((uint16[] targetWeightBps, uint16 maxWeightDeviationBps, uint32 updatedAt))",
  "function riskBudget() view returns ((uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxTurnoverBps, uint16 maxWeightDeviationBps, uint8 maxPositions))",
]);

export const portfolioMandateReads = parseAbi([
  `function mandateOf(bytes32 portfolioId) view returns ((bytes32 portfolioId, address owner, address vault, uint8 status, uint32 version, uint8 maxActivePositions, uint128 maxAmount0PerPosition, uint128 maxAmount1PerPosition, uint256 maxPortfolioAmount0, uint256 maxPortfolioAmount1, uint16 maxWeightDeviationBps, uint16[] targetWeightBps, uint256 maxKeeperReward, uint32 proposalWindowSeconds, uint32 executionWindowSeconds, uint32 cooldownSeconds, ${SCORING} scoring, uint64 createdAt, uint64 updatedAt, uint64 lastExecutedAt, ${POOL_LIMIT} poolLimits))`,
  "function mandateVersionOf(bytes32 portfolioId) view returns (uint32)",
]);

export const portfolioCoordinatorReads = parseAbi([
  "function getRound(uint256 roundId) view returns ((uint256 roundId, bytes32 portfolioId, address vault, uint32 mandateVersion, uint32 portfolioVersion, uint32 membershipVersion, bytes32 membershipHash, uint64 openedAt, uint64 proposalDeadline, uint64 executionDeadline, uint256 selectedProposalId, uint32 proposalCount, uint8 status))",
  `function getProposal(uint256 roundId, uint256 proposalId) view returns ((uint256 proposalId, uint256 roundId, address keeper, uint64 submittedAt, uint8 status, ${BREAKDOWN} breakdown, ${PLAN} plan))`,
  "function getRoundProposals(uint256 roundId) view returns (uint256[])",
  "function activeRoundOf(bytes32 portfolioId) view returns (uint256)",
  "function isTriggerMet(bytes32 portfolioId) view returns (bool)",
  "function roundCount() view returns (uint256)",
]);

export const portfolioEscrowReads = parseAbi([
  "function escrowOf(bytes32 portfolioId) view returns (uint256)",
  "function accountOf(bytes32 portfolioId) view returns ((uint256 balance, uint256 totalDeposited, uint256 totalPaid))",
]);

export const portfolioFactoryReads = parseAbi([
  "function portfolioCountOf(address owner) view returns (uint256)",
  "function portfolioAt(address owner, uint256 index) view returns (bytes32)",
  "function creationPaused() view returns (bool)",
]);
