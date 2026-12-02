import {zeroAddress, zeroHash, type Abi, type Address, type Hex} from "viem";

import {erc20Abi} from "./abis";
import {
  portfolioEscrowAbi,
  portfolioFactoryAbi,
  portfolioMandateAbi,
  portfolioRegistryAbi,
  portfolioVaultAbi,
} from "./portfolioAbis";
import type {MandateParamsPayload, PortfolioLegPayload, RiskBudgetPayload} from "./portfolioDraft";

/**
 * The ordered V2 portfolio runner.
 *
 * Same contract as `mandateFlow`: every step answers "am I already done?" from chain state, so a
 * refresh mid-flow resumes instead of trusting a client flag. A step is only reported as done when
 * its completion check passes *after* the write, which is what keeps "portfolio created" from ever
 * meaning "the wallet sent a transaction".
 */

export interface PortfolioFlowConfig {
  owner: Address;
  mandateId: Hex;
  mandate: MandateParamsPayload;
  budget: RiskBudgetPayload;
  legs: PortfolioLegPayload[];
  weights: number[];
  maxWeightDeviationBps: number;
  deposits: {currency: Address; amount: bigint}[];
  escrowAmount: bigint;
  addresses: {
    factory: Address;
    registry: Address;
    mandateRegistry: Address;
    coordinator: Address;
    escrow: Address | null;
    rewardToken: Address | null;
  };
}

export interface PortfolioFlowState {
  portfolioId?: Hex;
  vault?: Address;
}

export interface ReadRequest {
  address: Address;
  abi: Abi | readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
}

export interface PortfolioFlowDeps {
  config: PortfolioFlowConfig;
  state: PortfolioFlowState;
  /** Called whenever the resolved ids change, so the draft can persist them immediately. */
  onState?: (state: PortfolioFlowState) => void;
  read: <T>(request: ReadRequest) => Promise<T>;
  write: (request: ReadRequest) => Promise<Hex>;
}

export interface PortfolioFlowStep {
  key: string;
  label: string;
  detail: string;
  enabled?: (deps: PortfolioFlowDeps) => boolean;
  complete: (deps: PortfolioFlowDeps) => Promise<boolean>;
  run: (deps: PortfolioFlowDeps) => Promise<void>;
}

export type StepPhase = "pending" | "running" | "done" | "skipped" | "failed";

export interface StepProgress {
  status: StepPhase;
  hash?: Hex;
  error?: string;
}

const describe = (error: unknown): string => {
  if (error instanceof Error) return (error as Error & {shortMessage?: string}).shortMessage ?? error.message;
  return String(error);
};

const same = (left: unknown, right: unknown) => String(left).toLowerCase() === String(right).toLowerCase();

export const portfolioDeadline = (): bigint => BigInt(Math.floor(Date.now() / 1000) + 900);

async function resolvePortfolio(
  deps: PortfolioFlowDeps,
): Promise<{portfolioId: Hex; vault: Address} | null> {
  const {registry} = deps.config.addresses;

  if (deps.state.portfolioId) {
    const vault = await deps
      .read<Address>({
        address: registry,
        abi: portfolioRegistryAbi,
        functionName: "vaultOf",
        args: [deps.state.portfolioId],
      })
      .catch(() => zeroAddress);
    if (vault && vault !== zeroAddress) {
      deps.state.vault = vault;
      return {portfolioId: deps.state.portfolioId, vault};
    }
  }

  // The id is keccak(owner, mandateId, nonce) and the nonce is not readable, so recovery scans the
  // owner's recent portfolios for the one created with this draft's mandate id.
  const count = await deps
    .read<bigint>({address: registry, abi: portfolioRegistryAbi, functionName: "portfolioCountOf", args: [deps.config.owner]})
    .catch(() => 0n);
  for (let index = Number(count) - 1; index >= 0 && index >= Number(count) - 8; index -= 1) {
    const portfolioId = await deps
      .read<Hex>({
        address: registry,
        abi: portfolioRegistryAbi,
        functionName: "portfolioAt",
        args: [deps.config.owner, BigInt(index)],
      })
      .catch(() => zeroHash);
    if (!portfolioId || portfolioId === zeroHash) continue;
    const view = await deps
      .read<{owner: Address; mandateId: Hex; status: number}>({
        address: registry,
        abi: portfolioRegistryAbi,
        functionName: "portfolioView",
        args: [portfolioId],
      })
      .catch(() => null);
    if (!view || view.status === 0) continue;
    if (!same(view.owner, deps.config.owner) || !same(view.mandateId, deps.config.mandateId)) continue;

    const vault = await deps
      .read<Address>({address: registry, abi: portfolioRegistryAbi, functionName: "vaultOf", args: [portfolioId]})
      .catch(() => zeroAddress);
    if (!vault || vault === zeroAddress) continue;

    deps.state.portfolioId = portfolioId;
    deps.state.vault = vault;
    deps.onState?.({...deps.state});
    return {portfolioId, vault};
  }
  return null;
}

async function allowance(deps: PortfolioFlowDeps, token: Address, spender: Address): Promise<bigint> {
  return deps.read<bigint>({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [deps.config.owner, spender],
  });
}

async function tokenBalance(deps: PortfolioFlowDeps, token: Address, account: Address): Promise<bigint> {
  return deps.read<bigint>({address: token, abi: erc20Abi, functionName: "balanceOf", args: [account]});
}

async function positionCount(deps: PortfolioFlowDeps, vault: Address): Promise<number> {
  const count = await deps
    .read<number>({address: vault, abi: portfolioVaultAbi, functionName: "positionCount"})
    .catch(() => 0);
  return Number(count);
}

/** Which currencies the batch needs, in the order the batch deposits them. */
function depositCurrencies(deps: PortfolioFlowDeps): Address[] {
  return deps.config.deposits.map((entry) => entry.currency);
}

export function createPortfolioSteps(): PortfolioFlowStep[] {
  return [
    {
      key: "portfolio",
      label: "Create portfolio",
      detail: "Creates one vault that your wallet owns. Every position in this portfolio will live there.",
      complete: async (deps) => (await resolvePortfolio(deps)) !== null,
      run: async (deps) => {
        await deps.write({
          address: deps.config.addresses.factory,
          abi: portfolioFactoryAbi,
          functionName: "createPortfolio",
          args: [deps.config.mandateId],
        });
        const resolved = await resolvePortfolio(deps);
        if (!resolved) throw new Error("Factory confirmed, but the new portfolio is not registered yet");
        deps.onState?.({...deps.state});
      },
    },
    {
      key: "mandate",
      label: "Create mandate",
      detail: "Saves how many positions you chose, the mix, the token limits, and how proposals are compared.",
      complete: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) return false;
        const version = await deps
          .read<number>({
            address: deps.config.addresses.mandateRegistry,
            abi: portfolioMandateAbi,
            functionName: "mandateVersionOf",
            args: [resolved.portfolioId],
          })
          .catch(() => 0);
        return Number(version) > 0;
      },
      run: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) throw new Error("Portfolio is missing");
        await deps.write({
          address: deps.config.addresses.mandateRegistry,
          abi: portfolioMandateAbi,
          functionName: "createMandate",
          args: [resolved.portfolioId, deps.config.mandate],
        });
      },
    },
    {
      key: "coordinator",
      label: "Set coordinator",
      detail: "Names the coordinator as the only contract that may run an accepted plan. This can be set once.",
      complete: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) return false;
        const coordinator = await deps
          .read<Address>({
            address: resolved.vault,
            abi: portfolioVaultAbi,
            functionName: "coordinator",
          })
          .catch(() => zeroAddress);
        return Boolean(coordinator && coordinator !== zeroAddress);
      },
      run: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) throw new Error("Portfolio is missing");
        await deps.write({
          address: resolved.vault,
          abi: portfolioVaultAbi,
          functionName: "setCoordinator",
          args: [deps.config.addresses.coordinator],
        });
      },
    },
    {
      key: "budget",
      label: "Set risk budget",
      detail: "Records the largest amount each position and the whole portfolio may use, and how much one plan may reshuffle.",
      complete: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) return false;
        const budget = await deps
          .read<{
            maxAmount0PerPosition: bigint;
            maxAmount1PerPosition: bigint;
            maxPortfolioAmount0: bigint;
            maxPortfolioAmount1: bigint;
            maxWeightDeviationBps: number;
            maxTurnoverBps: number;
            maxPositions: number;
          }>({address: resolved.vault, abi: portfolioVaultAbi, functionName: "riskBudget"})
          .catch(() => null);
        if (!budget) return false;
        const expected = deps.config.budget;
        return (
          Number(budget.maxPositions) === expected.maxPositions &&
          budget.maxAmount0PerPosition === expected.maxAmount0PerPosition &&
          budget.maxAmount1PerPosition === expected.maxAmount1PerPosition &&
          budget.maxPortfolioAmount0 === expected.maxPortfolioAmount0 &&
          budget.maxPortfolioAmount1 === expected.maxPortfolioAmount1 &&
          Number(budget.maxWeightDeviationBps) === expected.maxWeightDeviationBps &&
          Number(budget.maxTurnoverBps) === expected.maxTurnoverBps
        );
      },
      run: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) throw new Error("Portfolio is missing");
        await deps.write({
          address: resolved.vault,
          abi: portfolioVaultAbi,
          functionName: "setRiskBudget",
          args: [deps.config.budget],
        });
      },
    },
    ...[0, 1].map((index): PortfolioFlowStep => ({
      key: `approve${index}`,
      label: `Approve ${index === 0 ? "token 0" : "token 1"}`,
      detail: "Asks your wallet for permission to pull this token into the vault. The tokens do not move yet.",
      enabled: (deps) => Boolean(deps.config.deposits[index] && deps.config.deposits[index]!.amount > 0n),
      complete: async (deps) => {
        const deposit = deps.config.deposits[index];
        const resolved = await resolvePortfolio(deps);
        if (!deposit || !resolved) return false;
        return (await allowance(deps, deposit.currency, resolved.vault)) >= deposit.amount;
      },
      run: async (deps) => {
        const deposit = deps.config.deposits[index];
        const resolved = await resolvePortfolio(deps);
        if (!deposit || !resolved) throw new Error("Portfolio is missing");
        await deps.write({
          address: deposit.currency,
          abi: erc20Abi,
          functionName: "approve",
          args: [resolved.vault, deposit.amount],
        });
      },
    })),
    {
      key: "deposit",
      label: "Deposit tokens",
      detail: "This confirmed transaction is when both tokens move into the vault. Wait for the receipt before treating it as done.",
      complete: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) return false;
        if ((await positionCount(deps, resolved.vault)) > 0) return true;
        for (const deposit of deps.config.deposits) {
          if (deposit.amount === 0n) continue;
          const balance = await tokenBalance(deps, deposit.currency, resolved.vault).catch(() => 0n);
          if (balance < deposit.amount) return false;
        }
        return deps.config.deposits.some((deposit) => deposit.amount > 0n);
      },
      run: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) throw new Error("Portfolio is missing");
        for (const deposit of deps.config.deposits) {
          if (deposit.amount === 0n) continue;
          const balance = await tokenBalance(deps, deposit.currency, resolved.vault).catch(() => 0n);
          const shortfall = deposit.amount > balance ? deposit.amount - balance : 0n;
          if (shortfall === 0n) continue;
          await deps.write({
            address: resolved.vault,
            abi: portfolioVaultAbi,
            functionName: "deposit",
            args: [deposit.currency, shortfall],
          });
        }
      },
    },
    {
      key: "positions",
      label: "Add positions",
      detail: "Creates every position in one transaction. If any part fails, the whole batch is undone and no position is left half-created.",
      complete: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) return false;
        return (await positionCount(deps, resolved.vault)) === deps.config.legs.length;
      },
      run: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) throw new Error("Portfolio is missing");
        const legs = deps.config.legs;
        await deps.write({
          address: resolved.vault,
          abi: portfolioVaultAbi,
          functionName: "addPositions",
          args: [
            {
              keys: legs.map((leg) => leg.key),
              tickLower: legs.map((leg) => leg.tickLower),
              tickUpper: legs.map((leg) => leg.tickUpper),
              liquidity: legs.map((leg) => leg.liquidity),
              amount0Max: legs.map((leg) => leg.amount0Max),
              amount1Max: legs.map((leg) => leg.amount1Max),
            },
            portfolioDeadline(),
          ],
        });
        const count = await positionCount(deps, resolved.vault);
        if (count !== legs.length) throw new Error(`Positions confirmed, but the vault reports ${count}`);
      },
    },
    {
      key: "allocation",
      label: "Set allocation targets",
      detail: "Saves the share of the mix each position should hold. A later plan is checked against these shares.",
      complete: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) return false;
        const allocation = await deps
          .read<{targetWeightBps: readonly number[]; maxWeightDeviationBps: number}>(
            {address: resolved.vault, abi: portfolioVaultAbi, functionName: "allocation"},
          )
          .catch(() => null);
        if (!allocation) return false;
        const targets = [...allocation.targetWeightBps].map(Number);
        return (
          targets.length === deps.config.weights.length &&
          targets.every((weight, index) => weight === deps.config.weights[index]) &&
          Number(allocation.maxWeightDeviationBps) === deps.config.maxWeightDeviationBps
        );
      },
      run: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved) throw new Error("Portfolio is missing");
        await deps.write({
          address: resolved.vault,
          abi: portfolioVaultAbi,
          functionName: "setAllocation",
          args: [deps.config.weights, deps.config.maxWeightDeviationBps],
        });
      },
    },
    {
      key: "escrowApprove",
      label: "Approve reward token",
      detail: "Permission for the portfolio escrow to pull the reward budget from your wallet.",
      enabled: (deps) =>
        Boolean(deps.config.addresses.escrow && deps.config.addresses.rewardToken && deps.config.escrowAmount > 0n),
      complete: async (deps) => {
        if (!deps.config.addresses.escrow || !deps.config.addresses.rewardToken) return false;
        return (
          (await allowance(deps, deps.config.addresses.rewardToken, deps.config.addresses.escrow)) >=
          deps.config.escrowAmount
        );
      },
      run: async (deps) => {
        if (!deps.config.addresses.escrow || !deps.config.addresses.rewardToken) {
          throw new Error("Portfolio escrow is not configured");
        }
        await deps.write({
          address: deps.config.addresses.rewardToken,
          abi: erc20Abi,
          functionName: "approve",
          args: [deps.config.addresses.escrow, deps.config.escrowAmount],
        });
      },
    },
    {
      key: "escrow",
      label: "Fund reward escrow",
      detail: "Moves the reward budget into escrow. A round cannot open until this covers the maximum keeper payment.",
      enabled: (deps) => Boolean(deps.config.addresses.escrow && deps.config.escrowAmount > 0n),
      complete: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved || !deps.config.addresses.escrow) return false;
        const balance = await deps
          .read<bigint>({
            address: deps.config.addresses.escrow,
            abi: portfolioEscrowAbi,
            functionName: "escrowOf",
            args: [resolved.portfolioId],
          })
          .catch(() => 0n);
        return balance >= deps.config.escrowAmount;
      },
      run: async (deps) => {
        const resolved = await resolvePortfolio(deps);
        if (!resolved || !deps.config.addresses.escrow) throw new Error("Escrow is not configured");
        await deps.write({
          address: deps.config.addresses.escrow,
          abi: portfolioEscrowAbi,
          functionName: "deposit",
          args: [resolved.portfolioId, deps.config.escrowAmount],
        });
      },
    },
  ];
}

export async function inspectPortfolioSteps(
  steps: PortfolioFlowStep[],
  deps: PortfolioFlowDeps,
): Promise<Record<string, StepProgress>> {
  const progress: Record<string, StepProgress> = {};
  for (const step of steps) {
    if (step.enabled && !step.enabled(deps)) {
      progress[step.key] = {status: "skipped"};
      continue;
    }
    const done = await step.complete(deps).catch(() => false);
    progress[step.key] = {status: done ? "done" : "pending"};
  }
  return progress;
}

export interface RunResult {
  completed: number;
  total: number;
  stoppedAt?: string;
  error?: string;
}

/**
 * Runs the steps in order, stopping at the first failure. After a write it re-reads the completion
 * check, so a confirmed transaction whose state cannot be observed is still a failure — the UI never
 * shows "created" from a receipt alone.
 */
export async function runPortfolioSteps(
  steps: PortfolioFlowStep[],
  deps: PortfolioFlowDeps,
  onProgress: (key: string, progress: StepProgress) => void,
): Promise<RunResult> {
  let completed = 0;
  for (const step of steps) {
    if (step.enabled && !step.enabled(deps)) {
      onProgress(step.key, {status: "skipped"});
      continue;
    }
    if (await step.complete(deps).catch(() => false)) {
      completed += 1;
      onProgress(step.key, {status: "done"});
      continue;
    }
    onProgress(step.key, {status: "running"});
    try {
      await step.run(deps);
      const observed = await step.complete(deps).catch(() => false);
      if (!observed) {
        const message = "Transaction confirmed, but the chain state is not visible yet — refresh to re-check";
        onProgress(step.key, {status: "failed", error: message});
        return {completed, total: steps.length, stoppedAt: step.key, error: message};
      }
      completed += 1;
      onProgress(step.key, {status: "done"});
    } catch (error) {
      onProgress(step.key, {status: "failed", error: describe(error)});
      return {completed, total: steps.length, stoppedAt: step.key, error: describe(error)};
    }
  }
  return {completed, total: steps.length};
}

export type {Address, Hex};
