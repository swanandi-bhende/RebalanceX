import {
  MAX_EVENTS,
  RoundStatus,
  type Address,
  type EscrowRecord,
  type ExecutionRecord,
  type Hex,
  type IndexerState,
  type IndexedEvent,
  type KeeperRecord,
  type MandateRecord,
  type PoolRecord,
  type ProposalRecord,
  type RoundRecord,
  type VaultRecord,
} from "./types.js";

export interface DecodedLog {
  eventName: string;
  args: Record<string, unknown>;
  address: Address;
  blockNumber: number;
  blockTimestamp: number;
  txHash: Hex;
  logIndex: number;
}

const num = (value: unknown): number => Number(value ?? 0);
const str = (value: unknown): string => String(value ?? "0");
const addr = (value: unknown): Address => String(value).toLowerCase() as Address;

function poolOf(state: IndexerState, poolId: Hex): PoolRecord {
  const pool = state.pools[poolId.toLowerCase()];
  if (!pool) throw new Error(`unknown pool ${poolId}; pool Initialize must be indexed first`);
  return pool;
}

function vaultOf(state: IndexerState, vault: Address): VaultRecord {
  const record = state.vaults[vault.toLowerCase()];
  if (!record) throw new Error(`unknown vault ${vault}`);
  return record;
}

function mandateOf(state: IndexerState, mandateId: Hex): MandateRecord {
  const mandate = state.mandates[mandateId.toLowerCase()];
  if (!mandate) throw new Error(`unknown mandate ${mandateId}`);
  return mandate;
}

function roundOf(state: IndexerState, roundId: string): RoundRecord {
  const round = state.rounds[roundId];
  if (!round) throw new Error(`unknown round ${roundId}`);
  return round;
}

function escrowOf(state: IndexerState, mandateId: Hex): EscrowRecord {
  const key = mandateId.toLowerCase();
  state.escrows[key] ??= {
    mandateId: key as Hex,
    funded: "0",
    paid: "0",
    refunded: "0",
    lastFundedBalance: "0",
  };
  return state.escrows[key]!;
}

function keeperOf(state: IndexerState, keeper: Address, log: DecodedLog): KeeperRecord {
  const key = keeper.toLowerCase();
  state.keepers[key] ??= {
    address: key as Address,
    stake: "0",
    availableStake: "0",
    lockedStake: "0",
    registeredAt: log.blockTimestamp,
    registeredAtBlock: log.blockNumber,
    registeredTx: log.txHash,
    unstakeAmount: "0",
    unstakeUnlockAt: 0,
    successfulExecutions: 0,
    expiredCommitments: 0,
    totalRewards: "0",
    jailed: false,
    lastUpdatedBlock: log.blockNumber,
  };
  const record = state.keepers[key]!;
  record.lastUpdatedBlock = Math.max(record.lastUpdatedBlock, log.blockNumber);
  return record;
}

function bumpProposal(
  state: IndexerState,
  roundId: string,
  proposalId: string,
  patch: Partial<ProposalRecord>,
): ProposalRecord {
  const key = `${roundId}:${proposalId}`;
  state.proposals[key] ??= {
    proposalId,
    roundId,
    keeper: "0x0000000000000000000000000000000000000000",
    tickLower: 0,
    tickUpper: 0,
    referenceTick: 0,
    maxTickDrift: 0,
    requestedReward: "0",
    mandateVersion: 0,
    submittedAt: 0,
    deadline: 0,
    score: null,
    widthPenalty: null,
    centerPenalty: null,
    rewardPenalty: null,
    status: 1,
    rejectionReason: null,
    submittedAtBlock: 0,
            submittedTx: "0x" as Hex,
  };
  Object.assign(state.proposals[key]!, patch);
  return state.proposals[key]!;
}

function recordEvent(state: IndexerState, log: DecodedLog): void {
  const event: IndexedEvent = {
    blockNumber: log.blockNumber,
    blockTimestamp: log.blockTimestamp,
    txHash: log.txHash,
    logIndex: log.logIndex,
    address: log.address,
    eventName: log.eventName,
    summary: Object.fromEntries(
      Object.entries(log.args)
        .filter(([, value]) => ["string", "number", "bigint", "boolean"].includes(typeof value))
        .map(([key, value]) => [key, typeof value === "bigint" ? value.toString() : (value as string)]),
    ),
  };
  state.events.push(event);
  if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS);
}

/**
 * Folds one decoded protocol event into the indexed snapshot. Pure apart from `state`, so a full
 * rebuild from logs reproduces exactly the same data. Unknown event names throw: the indexer logs the
 * fault and stops advancing rather than silently dropping protocol history.
 */
export function applyLog(state: IndexerState, log: DecodedLog): void {
  const a = log.args;

  switch (log.eventName) {
    case "Initialize": {
      const poolId = String(a.id).toLowerCase() as Hex;
      state.pools[poolId] = {
        poolId,
        currency0: addr(a.currency0),
        currency1: addr(a.currency1),
        fee: num(a.fee),
        tickSpacing: num(a.tickSpacing),
        hooks: addr(a.hooks),
        initialSqrtPriceX96: str(a.sqrtPriceX96),
        initialTick: num(a.tick),
        createdAtBlock: log.blockNumber,
        createdAtTx: log.txHash,
      };
      break;
    }
    case "VaultCreated": {
      const vault = addr(a.vault);
      state.vaults[vault] = {
        vault,
        owner: addr(a.owner),
        mandateId: String(a.mandateId).toLowerCase() as Hex,
        poolId: "0x" as Hex,
        createdAtBlock: log.blockNumber,
        createdAtTx: log.txHash,
        tokenId: null,
        tickLower: null,
        tickUpper: null,
        liquidity: null,
        status: "Initializing",
        lastEventBlock: log.blockNumber,
      };
      break;
    }
    case "MandateCreated": {
      const mandateId = String(a.mandateId).toLowerCase() as Hex;
      const vault = addr(a.vault);
      const poolId = String(a.poolId).toLowerCase() as Hex;
      state.mandates[mandateId] = {
        mandateId,
        owner: addr(a.owner),
        vault,
        poolId,
        tickSpacing: 0,
        targetWidth: 0,
        minWidth: 0,
        maxWidth: 0,
        maxCenterDeviation: 0,
        triggerBufferTicks: 0,
        maxTickDrift: 0,
        maxSlippageBps: 0,
        maxAmount0: "0",
        maxAmount1: "0",
        maxKeeperReward: "0",
        cooldownSeconds: 0,
        proposalWindowSeconds: 0,
        widthWeight: 0,
        centerWeight: 0,
        rewardWeight: 0,
        requireTickContainment: false,
        version: 1,
        status: 1,
        createdAt: log.blockTimestamp,
        updatedAt: log.blockTimestamp,
        lastExecutedAt: 0,
        createdAtBlock: log.blockNumber,
        createdAtTx: log.txHash,
        updatedAtBlock: log.blockNumber,
      };
      const vaultRecord = state.vaults[vault];
      if (vaultRecord) {
        vaultRecord.poolId = poolId;
        vaultRecord.mandateId = mandateId;
        vaultRecord.lastEventBlock = log.blockNumber;
      }
      break;
    }
    case "MandateUpdated": {
      const mandate = mandateOf(state, String(a.mandateId) as Hex);
      mandate.version = num(a.version);
      mandate.updatedAt = log.blockTimestamp;
      mandate.updatedAtBlock = log.blockNumber;
      break;
    }
    case "MandatePaused":
      mandateOf(state, String(a.mandateId) as Hex).status = 2;
      break;
    case "MandateResumed":
      mandateOf(state, String(a.mandateId) as Hex).status = 1;
      break;
    case "MandateClosed":
      mandateOf(state, String(a.mandateId) as Hex).status = 3;
      break;
    case "ExecutionRecorded":
      mandateOf(state, String(a.mandateId) as Hex).lastExecutedAt = num(a.executedAt);
      break;

    case "KeeperRegistered": {
      const keeper = keeperOf(state, addr(a.keeper), log);
      keeper.stake = str(a.stake);
      keeper.availableStake = str(a.stake);
      keeper.registeredAt = log.blockTimestamp;
      break;
    }
    case "KeeperStakeChanged": {
      const keeper = keeperOf(state, addr(a.keeper), log);
      keeper.stake = str(a.newStake);
      keeper.availableStake = str(a.newStake);
      break;
    }
    case "UnstakeRequested": {
      const keeper = keeperOf(state, addr(a.keeper), log);
      keeper.unstakeAmount = str(a.amount);
      keeper.unstakeUnlockAt = num(a.unlockAt);
      break;
    }
    case "StakeWithdrawn": {
      const keeper = keeperOf(state, addr(a.keeper), log);
      keeper.stake = String(BigInt(keeper.stake) - BigInt(str(a.amount)));
      keeper.availableStake = keeper.stake;
      keeper.unstakeAmount = "0";
      keeper.unstakeUnlockAt = 0;
      break;
    }
    case "BondLocked": {
      const keeper = keeperOf(state, addr(a.keeper), log);
      keeper.lockedStake = str(a.lockedStake);
      break;
    }
    case "BondReleased": {
      const keeper = keeperOf(state, addr(a.keeper), log);
      keeper.lockedStake = str(a.lockedStake);
      break;
    }
    case "KeeperExecutionRecorded": {
      const keeper = keeperOf(state, addr(a.keeper), log);
      keeper.successfulExecutions = num(a.successfulExecutions);
      keeper.totalRewards = String(BigInt(keeper.totalRewards) + BigInt(str(a.reward)));
      break;
    }
    case "KeeperCommitmentExpired": {
      const keeper = keeperOf(state, addr(a.keeper), log);
      keeper.expiredCommitments += 1;
      break;
    }
    case "KeeperJailed":
      keeperOf(state, addr(a.keeper), log).jailed = Boolean(a.jailed);
      break;

    case "RoundOpened": {
      const roundId = str(a.roundId);
      state.rounds[roundId] = {
        roundId,
        mandateId: String(a.mandateId).toLowerCase() as Hex,
        vault: "0x0000000000000000000000000000000000000000",
        poolId: "0x" as Hex,
        referenceTick: num(a.referenceTick),
        currentTickAtOpen: num(a.referenceTick),
        mandateVersion: 0,
        openedAt: log.blockTimestamp,
        proposalDeadline: num(a.proposalDeadline),
        selectedAt: 0,
        executionDeadline: 0,
        selectedProposalId: null,
        bondLocked: "0",
        proposalCount: 0,
        status: RoundStatus.Open,
        openedAtBlock: log.blockNumber,
        openedTx: log.txHash,
        lastEventBlock: log.blockNumber,
      };
      break;
    }
    case "ProposalSubmitted": {
      const roundId = str(a.roundId);
      const round = roundOf(state, roundId);
      round.proposalCount += 1;
      round.lastEventBlock = log.blockNumber;
      bumpProposal(state, roundId, str(a.proposalId), {
        keeper: addr(a.keeper),
        referenceTick: round.referenceTick,
        submittedAt: log.blockTimestamp,
        status: 1,
        submittedAtBlock: log.blockNumber,
        submittedTx: log.txHash,
      });
      break;
    }
    case "ProposalRejected": {
      const roundId = str(a.roundId);
      roundOf(state, roundId).lastEventBlock = log.blockNumber;
      bumpProposal(state, roundId, str(a.proposalId), {
        status: 5,
        rejectionReason: String(a.reasonCode) as Hex,
        submittedAt: log.blockTimestamp,
        submittedAtBlock: log.blockNumber,
        submittedTx: log.txHash,
      });
      break;
    }
    case "ProposalSelected": {
      const roundId = str(a.roundId);
      const round = roundOf(state, roundId);
      round.selectedProposalId = str(a.proposalId);
      round.selectedAt = log.blockTimestamp;
      round.executionDeadline = round.selectedAt + 300;
      round.status = RoundStatus.Selected;
      round.lastEventBlock = log.blockNumber;
      bumpProposal(state, roundId, str(a.proposalId), {
        score: str(a.score),
        status: 2,
      });
      break;
    }
    case "RebalanceExecuted": {
      const mandateId = String(a.mandateId).toLowerCase() as Hex;
      const vaultRecord = state.vaults[log.address.toLowerCase()];
      if (a.roundId === undefined) {
        // Vault-side event: same name, carries the execution id and the new position state.
        if (!vaultRecord) throw new Error(`unknown vault ${log.address}`);
        vaultRecord.tokenId = str(a.newTokenId);
        vaultRecord.tickLower = num(a.newTickLower);
        vaultRecord.tickUpper = num(a.newTickUpper);
        vaultRecord.liquidity = str(a.newLiquidity);
        vaultRecord.status = "Active";
        vaultRecord.lastEventBlock = log.blockNumber;
        // The vault event and the coordinator event share a transaction, and the vault emits first.
        // Remember the id here so the execution created by the coordinator event can pick it up.
        const executionId = String(a.executionId) as Hex;
        vaultRecord.lastExecutionId = executionId;
        vaultRecord.lastExecutionTx = log.txHash;
        for (const execution of Object.values(state.executions)) {
          if (execution.txHash === log.txHash) execution.executionId = executionId;
        }
        break;
      }
      const roundId = str(a.roundId);
      const round = roundOf(state, roundId);
      round.status = RoundStatus.Executed;
      round.lastEventBlock = log.blockNumber;
      const vault = state.mandates[mandateId]?.vault ?? round.vault;
      const execution: ExecutionRecord = {
        roundId,
        mandateId,
        vault,
        keeper: addr(a.keeper),
        oldTokenId: str(a.oldTokenId),
        newTokenId: str(a.newTokenId),
        newTickLower: num(a.newTickLower),
        newTickUpper: num(a.newTickUpper),
        executionId: null,
        blockNumber: log.blockNumber,
        txHash: log.txHash,
        timestamp: log.blockTimestamp,
      };
      if (vaultRecord && vaultRecord.lastExecutionTx === log.txHash) {
        execution.executionId = vaultRecord.lastExecutionId ?? null;
      }
      state.executions[roundId] = execution;
      if (vaultRecord) {
        vaultRecord.tokenId = str(a.newTokenId);
        vaultRecord.tickLower = num(a.newTickLower);
        vaultRecord.tickUpper = num(a.newTickUpper);
        vaultRecord.status = "Active";
        vaultRecord.lastEventBlock = log.blockNumber;
      }
      if (round.selectedProposalId) {
        bumpProposal(state, roundId, round.selectedProposalId, {status: 3});
      }
      break;
    }
    case "ProposalExpired": {
      const roundId = str(a.roundId);
      const round = roundOf(state, roundId);
      round.status = RoundStatus.Expired;
      round.lastEventBlock = log.blockNumber;
      bumpProposal(state, roundId, str(a.proposalId), {status: 4});
      break;
    }
    case "RoundCancelled":
      roundOf(state, str(a.roundId)).status = RoundStatus.Cancelled;
      break;
    case "RoundFailed":
      roundOf(state, str(a.roundId)).status = RoundStatus.Failed;
      break;

    case "RewardEscrowFunded": {
      const mandateId = String(a.mandateId).toLowerCase() as Hex;
      const escrow = escrowOf(state, mandateId);
      escrow.funded = String(BigInt(escrow.funded) + BigInt(str(a.amount)));
      escrow.lastFundedBalance = str(a.balance);
      break;
    }
    case "KeeperRewardPaid": {
      const mandateId = String(a.mandateId).toLowerCase() as Hex;
      const escrow = escrowOf(state, mandateId);
      escrow.paid = String(BigInt(escrow.paid) + BigInt(str(a.amount)));
      state.payouts.push({
        mandateId,
        keeper: addr(a.keeper),
        amount: str(a.amount),
        blockNumber: log.blockNumber,
        txHash: log.txHash,
      });
      const keeper = state.keepers[addr(a.keeper)];
      if (keeper) keeper.totalRewards = String(BigInt(keeper.totalRewards) + BigInt(str(a.amount)));
      break;
    }
    case "RewardEscrowRefunded": {
      const escrow = escrowOf(state, String(a.mandateId) as Hex);
      escrow.refunded = String(BigInt(escrow.refunded) + BigInt(str(a.amount)));
      break;
    }

    case "Deposited": {
      const vault = vaultOf(state, log.address);
      vault.lastEventBlock = log.blockNumber;
      break;
    }
    case "PositionInitialized": {
      const vault = vaultOf(state, log.address);
      vault.tokenId = str(a.tokenId);
      vault.tickLower = num(a.tickLower);
      vault.tickUpper = num(a.tickUpper);
      vault.liquidity = str(a.liquidity);
      vault.status = "Active";
      vault.lastEventBlock = log.blockNumber;
      break;
    }
    case "PositionExited": {
      const vault = vaultOf(state, log.address);
      vault.status = "Exiting";
      vault.lastEventBlock = log.blockNumber;
      break;
    }
    case "ManagementPaused": {
      vaultOf(state, log.address).status = "Paused";
      break;
    }
    case "ManagementResumed": {
      vaultOf(state, log.address).status = "Active";
      break;
    }
    // Configuration events are recorded in the event log but do not change indexed protocol state.
    case "PoolSupportUpdated":
    case "HookUpdated":
    case "MandateRegistryUpdated":
    case "CreationPausedUpdated":
    case "AdminUpdated":
    case "OperatorUpdated":
    case "MinStakeUpdated":
    case "UnstakeCooldownUpdated":
    case "ExpiryPenaltyUpdated":
    case "PenaltyRecipientUpdated":
    case "ExecutionWindowUpdated":
    case "SelectionBondUpdated":
      break;

    default:
      throw new Error(`unhandled event ${log.eventName} at block ${log.blockNumber}`);
  }

  recordEvent(state, log);
}
