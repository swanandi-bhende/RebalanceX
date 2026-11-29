import type {Address, Hex} from "./types.js";
import type {IndexerState} from "./types.js";
import type {DecodedLog} from "./apply.js";
import {
  PORTFOLIO_PROPOSAL_STATUS,
  PORTFOLIO_ROUND_STATUS,
  PORTFOLIO_STATUS,
  emptyScoringRecord,
  logKey,
  positionKey,
  proposalKey,
  type PortfolioGroup,
  type PortfolioIndex,
  type PortfolioMandateRecord,
  type PortfolioPositionRecord,
  type PortfolioProposalRecord,
  type PortfolioRecord,
  type PortfolioRiskBudgetRecord,
  type PortfolioRoundRecord,
} from "./portfolio-types.js";

/** A V2 log, tagged with the contract group its ABI came from. */
export interface PortfolioLog extends DecodedLog {
  group: PortfolioGroup;
}

const num = (value: unknown): number => Number(value ?? 0);
const str = (value: unknown): string => String(value ?? "0");
const big = (value: unknown): bigint => BigInt(String(value ?? 0));
const addr = (value: unknown): Address => String(value).toLowerCase() as Address;
const hexOf = (value: unknown): Hex => String(value).toLowerCase() as Hex;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

const sortLogs = (left: DecodedLog, right: DecodedLog): number =>
  left.blockNumber - right.blockNumber || left.logIndex - right.logIndex;

/**
 * Monotonic status: an event that lost its race (a replay that delivers `RoundOpened` after a
 * later selection, or a duplicate submission after execution) can fill fields but never move a
 * round backwards. Terminal statuses share one rank, so "Expired" is not overwritten by "Failed"
 * just because it arrived first.
 */
const ROUND_RANK: Record<number, number> = {
  [PORTFOLIO_ROUND_STATUS.None]: 0,
  [PORTFOLIO_ROUND_STATUS.Open]: 1,
  [PORTFOLIO_ROUND_STATUS.Selected]: 2,
  [PORTFOLIO_ROUND_STATUS.Executed]: 3,
  [PORTFOLIO_ROUND_STATUS.Expired]: 3,
  [PORTFOLIO_ROUND_STATUS.Cancelled]: 3,
  [PORTFOLIO_ROUND_STATUS.Failed]: 3,
};
const PROPOSAL_RANK: Record<number, number> = {
  [PORTFOLIO_PROPOSAL_STATUS.None]: 0,
  [PORTFOLIO_PROPOSAL_STATUS.Submitted]: 1,
  [PORTFOLIO_PROPOSAL_STATUS.Selected]: 2,
  [PORTFOLIO_PROPOSAL_STATUS.Executed]: 3,
  [PORTFOLIO_PROPOSAL_STATUS.Rejected]: 3,
  [PORTFOLIO_PROPOSAL_STATUS.Cancelled]: 3,
  [PORTFOLIO_PROPOSAL_STATUS.Expired]: 3,
  [PORTFOLIO_PROPOSAL_STATUS.Failed]: 3,
};

const advanceRound = (current: number, next: number): number =>
  (ROUND_RANK[next] ?? 0) >= (ROUND_RANK[current] ?? 0) ? next : current;
const advanceProposal = (current: number, next: number): number =>
  (PROPOSAL_RANK[next] ?? 0) >= (PROPOSAL_RANK[current] ?? 0) ? next : current;

function touch(record: {lastEventBlock: number; lastEventLogIndex: number}, log: DecodedLog): void {
  record.lastEventBlock = log.blockNumber;
  record.lastEventLogIndex = log.logIndex;
}

function portfolioOf(state: IndexerState, portfolioId: Hex, log: DecodedLog): PortfolioRecord {
  const key = portfolioId.toLowerCase();
  state.portfolio.portfolios[key] ??= {
    portfolioId: key as Hex,
    owner: ZERO,
    vault: ZERO,
    mandateId: "0x",
    nonce: 0,
    status: PORTFOLIO_STATUS.None,
    version: 0,
    membershipVersion: 0,
    membershipHash: null,
    coordinator: null,
    activeRoundId: null,
    targetWeightBps: [],
    allocationDeviationBps: 0,
    allocationUpdatedAt: 0,
    createdAt: log.blockTimestamp,
    createdAtBlock: log.blockNumber,
    createdAtTx: log.txHash,
    lastEventBlock: log.blockNumber,
    lastEventLogIndex: log.logIndex,
    lastEventTx: log.txHash,
  };
  return state.portfolio.portfolios[key]!;
}

function mandateOf(state: IndexerState, portfolioId: Hex, log: DecodedLog): PortfolioMandateRecord {
  const key = portfolioId.toLowerCase();
  state.portfolio.mandates[key] ??= {
    portfolioId: key as Hex,
    owner: null,
    vault: null,
    status: PORTFOLIO_STATUS.None,
    version: 0,
    maxActivePositions: 0,
    maxAmount0PerPosition: "0",
    maxAmount1PerPosition: "0",
    maxPortfolioAmount0: "0",
    maxPortfolioAmount1: "0",
    maxWeightDeviationBps: 0,
    targetWeightBps: [],
    maxKeeperReward: "0",
    proposalWindowSeconds: 0,
    executionWindowSeconds: 0,
    cooldownSeconds: 0,
    scoring: emptyScoringRecord(),
    poolLimits: [],
    createdAt: 0,
    updatedAt: 0,
    lastExecutedAt: 0,
    lastEventBlock: log.blockNumber,
    lastEventLogIndex: log.logIndex,
  };
  return state.portfolio.mandates[key]!;
}

function roundOf(state: IndexerState, roundId: string): PortfolioRoundRecord {
  state.portfolio.rounds[roundId] ??= {
    roundId,
    portfolioId: null,
    vault: null,
    mandateVersion: 0,
    portfolioVersion: 0,
    membershipVersion: 0,
    membershipHash: null,
    openedAt: 0,
    proposalDeadline: 0,
    executionDeadline: 0,
    selectedProposalId: null,
    proposalCount: 0,
    status: PORTFOLIO_ROUND_STATUS.None,
    openedAtBlock: 0,
    openedTx: null,
    lastEventBlock: 0,
    lastEventLogIndex: 0,
  };
  return state.portfolio.rounds[roundId]!;
}

function proposalOf(state: IndexerState, roundId: string, proposalId: string, log: DecodedLog): PortfolioProposalRecord {
  const key = proposalKey(roundId, proposalId);
  state.portfolio.proposals[key] ??= {
    proposalId,
    roundId,
    portfolioId: state.portfolio.rounds[roundId]?.portfolioId ?? null,
    keeper: ZERO,
    submittedAt: 0,
    status: PORTFOLIO_PROPOSAL_STATUS.None,
    score: null,
    allocationPenalty: null,
    widthPenalty: null,
    centerPenalty: null,
    rewardPenalty: null,
    budgetPenalty: null,
    rejectionReason: null,
    requestedReward: "0",
    proposalDeadline: 0,
    executionDeadline: 0,
    legs: [],
    submittedAtBlock: log.blockNumber,
    submittedTx: log.txHash,
    lastEventBlock: log.blockNumber,
    lastEventLogIndex: log.logIndex,
  };
  return state.portfolio.proposals[key]!;
}

function countProposals(index: PortfolioIndex, roundId: string): number {
  let count = 0;
  for (const proposal of Object.values(index.proposals)) {
    if (proposal.roundId === roundId) count += 1;
  }
  return count;
}

function setProposalStatus(state: IndexerState, roundId: string, proposalId: string | null, status: number): void {
  if (!proposalId) return;
  const proposal = state.portfolio.proposals[proposalKey(roundId, proposalId)];
  if (proposal) proposal.status = advanceProposal(proposal.status, status);
}

/** Applies one V2 log. Returns false when this exact log was already folded. */
export function applyPortfolioLog(state: IndexerState, log: PortfolioLog): boolean {
  const key = logKey(log);
  if (state.portfolio.applied[key] !== undefined) return false;

  const a = log.args;
  const switchKey = `${log.group}:${log.eventName}`;

  switch (switchKey) {
    // ------------------------------------------------------------------ creation / identity
    case "portfolioFactory:PortfolioCreated":
    case "portfolioRegistry:PortfolioRegistered": {
      const portfolioId = hexOf(a.portfolioId);
      const record = portfolioOf(state, portfolioId, log);
      record.owner = addr(a.owner);
      record.vault = addr(a.vault);
      record.mandateId = hexOf(a.mandateId);
      record.nonce = num(a.nonce);
      record.status = PORTFOLIO_STATUS.Active;
      record.version = record.version || 1;
      record.membershipVersion = record.membershipVersion || 1;
      record.createdAt = record.createdAtBlock === log.blockNumber ? log.blockTimestamp : record.createdAt;
      state.portfolio.vaultIndex[record.vault] = portfolioId;
      touch(record, log);
      break;
    }
    case "portfolioRegistry:ExecutionOpened":
    case "portfolioRegistry:ExecutionClosed":
    case "portfolioRegistry:PoolRegistered":
    case "portfolioRegistry:PoolSupportUpdated":
    case "portfolioRegistry:PortfolioVaultImplementationUpdated":
    case "portfolioRegistry:FactoryUpdated":
    case "portfolioRegistry:HookUpdated":
    case "portfolioRegistry:AdminUpdated":
    case "portfolioFactory:CreationPausedUpdated":
    case "portfolioFactory:AdminUpdated":
    case "portfolioCoordinator:AdminUpdated":
      // Recorded in the shared event feed; no indexed portfolio field changes.
      break;

    // ------------------------------------------------------------------ vault lifecycle
    case "portfolioVault:PortfolioStatusChanged": {
      const record = portfolioOf(state, hexOf(a.portfolioId), log);
      record.status = num(a.status);
      touch(record, log);
      break;
    }
    case "portfolioVault:ManagementPaused": {
      const record = portfolioOf(state, hexOf(a.portfolioId), log);
      record.status = PORTFOLIO_STATUS.Paused;
      touch(record, log);
      break;
    }
    case "portfolioVault:ManagementResumed": {
      const record = portfolioOf(state, hexOf(a.portfolioId), log);
      record.status = PORTFOLIO_STATUS.Active;
      touch(record, log);
      break;
    }
    case "portfolioVault:EmergencyExited": {
      const record = portfolioOf(state, hexOf(a.portfolioId), log);
      record.status = PORTFOLIO_STATUS.Exiting;
      touch(record, log);
      break;
    }
    case "portfolioVault:CoordinatorUpdated": {
      const record = portfolioOf(state, hexOf(a.portfolioId), log);
      record.coordinator = addr(a.coordinator);
      touch(record, log);
      break;
    }

    // ------------------------------------------------------------------ membership
    case "portfolioVault:PositionAdded": {
      const portfolioId = hexOf(a.portfolioId);
      const slot = num(a.slot);
      const poolId = hexOf(a.poolId);
      const pool = state.pools[poolId];
      const record = portfolioOf(state, portfolioId, log);
      const position: PortfolioPositionRecord = {
        positionId: hexOf(a.positionId),
        portfolioId,
        slot,
        vault: addr(log.address),
        mandateId: record.mandateId === "0x" ? null : record.mandateId,
        poolId,
        currency0: pool?.currency0 ?? null,
        currency1: pool?.currency1 ?? null,
        tokenId: str(a.tokenId),
        tickLower: num(a.tickLower),
        tickUpper: num(a.tickUpper),
        liquidity: "0",
        epoch: 0,
        targetWeightBps: record.targetWeightBps[slot] ?? 0,
        updatedAtBlock: log.blockNumber,
        updatedAtLogIndex: log.logIndex,
        updatedAtTx: log.txHash,
      };
      state.portfolio.positions[positionKey(portfolioId, slot)] = position;
      record.membershipVersion += 1;
      touch(record, log);
      break;
    }
    case "portfolioVault:PositionRemoved": {
      const portfolioId = hexOf(a.portfolioId);
      const slot = num(a.slot);
      delete state.portfolio.positions[positionKey(portfolioId, slot)];
      const record = portfolioOf(state, portfolioId, log);
      record.membershipVersion += 1;
      touch(record, log);
      break;
    }
    case "portfolioVault:PositionUpdated": {
      const portfolioId = hexOf(a.portfolioId);
      const slot = num(a.slot);
      const position = state.portfolio.positions[positionKey(portfolioId, slot)];
      if (!position) break;
      position.tokenId = str(a.tokenId);
      position.tickLower = num(a.tickLower);
      position.tickUpper = num(a.tickUpper);
      position.updatedAtBlock = log.blockNumber;
      position.updatedAtLogIndex = log.logIndex;
      position.updatedAtTx = log.txHash;
      break;
    }
    case "portfolioVault:ChildVaultAdded":
    case "portfolioVault:ChildVaultRemoved": {
      const portfolioId = hexOf(a.portfolioId);
      const childVault = addr(a.childVault);
      const key = `${portfolioId.toLowerCase()}:${childVault}`;
      if (log.eventName === "ChildVaultAdded") {
        state.portfolio.childVaults[key] = {portfolioId, childVault, index: num(a.index)};
      } else {
        delete state.portfolio.childVaults[key];
      }
      const record = portfolioOf(state, portfolioId, log);
      record.membershipVersion += 1;
      touch(record, log);
      break;
    }

    // ------------------------------------------------------------------ allocation and budgets
    case "portfolioVault:AllocationUpdated": {
      const record = portfolioOf(state, hexOf(a.portfolioId), log);
      record.targetWeightBps = (a.targetWeightBps as readonly unknown[]).map(num);
      record.allocationDeviationBps = num(a.maxWeightDeviationBps);
      record.allocationUpdatedAt = log.blockTimestamp;
      record.version += 1;
      for (let slot = 0; slot < record.targetWeightBps.length; slot += 1) {
        const position = state.portfolio.positions[positionKey(record.portfolioId, slot)];
        if (position) position.targetWeightBps = record.targetWeightBps[slot] ?? 0;
      }
      touch(record, log);
      break;
    }
    case "portfolioVault:RiskBudgetUpdated": {
      const portfolioId = hexOf(a.portfolioId);
      const budget = a.budget as Record<string, unknown>;
      const record: PortfolioRiskBudgetRecord = {
        portfolioId,
        maxAmount0PerPosition: str(budget.maxAmount0PerPosition),
        maxAmount1PerPosition: str(budget.maxAmount1PerPosition),
        maxPortfolioAmount0: str(budget.maxPortfolioAmount0),
        maxPortfolioAmount1: str(budget.maxPortfolioAmount1),
        maxTurnoverBps: num(budget.maxTurnoverBps),
        maxWeightDeviationBps: num(budget.maxWeightDeviationBps),
        maxPositions: num(budget.maxPositions),
        updatedAtBlock: log.blockNumber,
        updatedAtLogIndex: log.logIndex,
      };
      state.portfolio.riskBudgets[portfolioId.toLowerCase()] = record;
      const portfolio = portfolioOf(state, portfolioId, log);
      portfolio.version += 1;
      touch(portfolio, log);
      break;
    }
    case "portfolioVault:CapitalAllocated": {
      const portfolioId = hexOf(a.portfolioId);
      const executionId = hexOf(a.executionId);
      state.portfolio.allocations[key] = {
        portfolioId,
        executionId,
        sourceSlot: num(a.sourceSlot),
        destinationSlot: num(a.destinationSlot),
        sourceLiquidity: str(a.sourceLiquidity),
        destinationLiquidity: str(a.destinationLiquidity),
        blockNumber: log.blockNumber,
        logIndex: log.logIndex,
        txHash: log.txHash,
        timestamp: log.blockTimestamp,
      };
      break;
    }
    case "portfolioVault:Deposited":
    case "portfolioVault:Withdrawn":
      // Capital flows appear in the shared event feed; portfolios do not track balances.
      break;

    // ------------------------------------------------------------------ mandate
    case "portfolioMandate:MandateCreated": {
      const portfolioId = hexOf(a.portfolioId);
      const mandate = mandateOf(state, portfolioId, log);
      mandate.owner = addr(a.owner);
      mandate.vault = state.portfolio.portfolios[portfolioId.toLowerCase()]?.vault ?? null;
      mandate.status = PORTFOLIO_STATUS.Active;
      mandate.version = num(a.version);
      mandate.createdAt = log.blockTimestamp;
      mandate.updatedAt = log.blockTimestamp;
      touch(mandate, log);
      break;
    }
    case "portfolioMandate:MandateUpdated": {
      const mandate = mandateOf(state, hexOf(a.portfolioId), log);
      mandate.version = num(a.version);
      mandate.updatedAt = log.blockTimestamp;
      touch(mandate, log);
      break;
    }
    case "portfolioMandate:MandatePaused":
    case "portfolioMandate:MandateResumed":
    case "portfolioMandate:MandateClosed": {
      const mandate = mandateOf(state, hexOf(a.portfolioId), log);
      mandate.status =
        log.eventName === "MandatePaused"
          ? PORTFOLIO_STATUS.Paused
          : log.eventName === "MandateResumed"
            ? PORTFOLIO_STATUS.Active
            : PORTFOLIO_STATUS.Closed;
      mandate.updatedAt = log.blockTimestamp;
      touch(mandate, log);
      break;
    }
    case "portfolioMandate:ExecutionRecorded": {
      const mandate = mandateOf(state, hexOf(a.portfolioId), log);
      mandate.lastExecutedAt = num(a.executedAt);
      touch(mandate, log);
      break;
    }

    // ------------------------------------------------------------------ rounds and proposals
    case "portfolioCoordinator:RoundOpened": {
      const roundId = str(a.roundId);
      const round = roundOf(state, roundId);
      round.portfolioId = hexOf(a.portfolioId);
      round.vault = state.portfolio.portfolios[round.portfolioId.toLowerCase()]?.vault ?? null;
      round.mandateVersion = num(a.mandateVersion);
      round.portfolioVersion = num(a.portfolioVersion);
      round.proposalDeadline = num(a.proposalDeadline);
      if (!round.openedAt) round.openedAt = log.blockTimestamp;
      round.openedAtBlock = round.openedAtBlock || log.blockNumber;
      round.openedTx = round.openedTx ?? log.txHash;
      round.status = advanceRound(round.status, PORTFOLIO_ROUND_STATUS.Open);
      touch(round, log);
      const portfolio = portfolioOf(state, round.portfolioId, log);
      portfolio.activeRoundId = roundId;
      touch(portfolio, log);
      break;
    }
    case "portfolioCoordinator:ProposalSubmitted":
    case "portfolioCoordinator:ProposalRejected": {
      const roundId = str(a.roundId);
      const proposalId = str(a.proposalId);
      const round = roundOf(state, roundId);
      const rejected = log.eventName === "ProposalRejected";
      const proposal = proposalOf(state, roundId, proposalId, log);
      if (!rejected) {
        proposal.keeper = addr(a.keeper);
        proposal.score = str(a.score);
        proposal.status = advanceProposal(proposal.status, PORTFOLIO_PROPOSAL_STATUS.Submitted);
        proposal.submittedAt = log.blockTimestamp;
        proposal.submittedAtBlock = log.blockNumber;
        proposal.submittedTx = log.txHash;
      } else {
        proposal.status = advanceProposal(proposal.status, PORTFOLIO_PROPOSAL_STATUS.Rejected);
        proposal.rejectionReason = hexOf(a.reason);
        if (!proposal.submittedAt) proposal.submittedAt = log.blockTimestamp;
      }
      proposal.portfolioId = round.portfolioId ?? proposal.portfolioId;
      touch(proposal, log);
      round.proposalCount = countProposals(state.portfolio, roundId);
      touch(round, log);
      break;
    }
    case "portfolioCoordinator:ProposalSelected": {
      const roundId = str(a.roundId);
      const proposalId = str(a.proposalId);
      const round = roundOf(state, roundId);
      const proposal = proposalOf(state, roundId, proposalId, log);
      proposal.keeper = addr(a.keeper);
      proposal.score = str(a.score);
      proposal.status = advanceProposal(proposal.status, PORTFOLIO_PROPOSAL_STATUS.Selected);
      touch(proposal, log);
      round.selectedProposalId = proposalId;
      round.status = advanceRound(round.status, PORTFOLIO_ROUND_STATUS.Selected);
      round.proposalCount = countProposals(state.portfolio, roundId);
      touch(round, log);
      break;
    }
    case "portfolioCoordinator:PlanExecuted": {
      const portfolioId = hexOf(a.portfolioId);
      const roundId = str(a.roundId);
      const proposalId = str(a.proposalId);
      const round = roundOf(state, roundId);
      round.portfolioId = round.portfolioId ?? portfolioId;
      round.status = advanceRound(round.status, PORTFOLIO_ROUND_STATUS.Executed);
      touch(round, log);
      const proposal = proposalOf(state, roundId, proposalId, log);
      proposal.portfolioId = portfolioId;
      proposal.keeper = addr(a.keeper);
      proposal.status = advanceProposal(proposal.status, PORTFOLIO_PROPOSAL_STATUS.Executed);
      touch(proposal, log);
      state.portfolio.executions[roundId] = {
        portfolioId,
        roundId,
        proposalId,
        keeper: addr(a.keeper),
        executionId: hexOf(a.executionId),
        blockNumber: log.blockNumber,
        logIndex: log.logIndex,
        txHash: log.txHash,
        timestamp: log.blockTimestamp,
      };
      const portfolio = portfolioOf(state, portfolioId, log);
      portfolio.activeRoundId = null;
      touch(portfolio, log);
      break;
    }
    case "portfolioCoordinator:RoundExpired":
    case "portfolioCoordinator:RoundCancelled":
    case "portfolioCoordinator:RoundFailed": {
      const roundId = str(a.roundId);
      const round = roundOf(state, roundId);
      if (log.eventName === "RoundExpired") {
        round.status = advanceRound(round.status, PORTFOLIO_ROUND_STATUS.Expired);
        setProposalStatus(state, roundId, round.selectedProposalId, PORTFOLIO_PROPOSAL_STATUS.Expired);
      } else if (log.eventName === "RoundCancelled") {
        round.status = advanceRound(round.status, PORTFOLIO_ROUND_STATUS.Cancelled);
        setProposalStatus(state, roundId, round.selectedProposalId, PORTFOLIO_PROPOSAL_STATUS.Cancelled);
      } else {
        round.status = advanceRound(round.status, PORTFOLIO_ROUND_STATUS.Failed);
        setProposalStatus(state, roundId, round.selectedProposalId, PORTFOLIO_PROPOSAL_STATUS.Failed);
      }
      touch(round, log);
      if (round.portfolioId) {
        const portfolio = portfolioOf(state, round.portfolioId, log);
        portfolio.activeRoundId = null;
        touch(portfolio, log);
      }
      break;
    }

    // ------------------------------------------------------------------ escrow
    case "portfolioEscrow:EscrowFunded":
    case "portfolioEscrow:EscrowRefunded":
    case "portfolioEscrow:KeeperRewardPaid": {
      const portfolioId = hexOf(a.portfolioId);
      const keyed = portfolioId.toLowerCase();
      const escrow = (state.portfolio.escrows[keyed] ??= {
        portfolioId,
        funded: "0",
        paid: "0",
        refunded: "0",
        lastEventBlock: 0,
      });
      const amount = big(a.amount);
      if (log.eventName === "EscrowFunded") escrow.funded = String(big(escrow.funded) + amount);
      if (log.eventName === "EscrowRefunded") escrow.refunded = String(big(escrow.refunded) + amount);
      if (log.eventName === "KeeperRewardPaid") {
        escrow.paid = String(big(escrow.paid) + amount);
        state.portfolio.payouts[key] = {
          portfolioId,
          roundId: str(a.roundId),
          keeper: addr(a.keeper),
          amount: String(amount),
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          txHash: log.txHash,
          timestamp: log.blockTimestamp,
        };
      }
      escrow.lastEventBlock = Math.max(escrow.lastEventBlock, log.blockNumber);
      break;
    }

    default:
      // An ABI this indexer knows but does not fold: keep the log in the feed, not in state.
      break;
  }

  state.portfolio.applied[key] = log.blockNumber;
  return true;
}

/**
 * Folds a batch of V2 logs into canonical order and applies each exactly once.
 *
 * Sorting before applying is what makes a replay order-independent: the same log set delivered in
 * reverse, interleaved or duplicated converges to the same snapshot, because order comes from the
 * chain `(blockNumber, logIndex)` and duplicates are dropped by `applied`.
 */
export function foldPortfolioLogs(state: IndexerState, logs: readonly PortfolioLog[]): number {
  const sorted = [...logs].sort(sortLogs);
  let applied = 0;
  for (const log of sorted) {
    if (applyPortfolioLog(state, log)) applied += 1;
  }
  return applied;
}

/** Keeps the idempotency ledger bounded behind the reorg window. */
export function pruneApplied(state: IndexerState, belowBlock: number): void {
  for (const [key, block] of Object.entries(state.portfolio.applied)) {
    if (block < belowBlock) delete state.portfolio.applied[key];
  }
}
