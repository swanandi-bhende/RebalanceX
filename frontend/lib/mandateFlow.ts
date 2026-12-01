import {zeroAddress, zeroHash, type Abi, type Address, type Hex} from "viem";

import {erc20Abi, factoryAbi, mandateRegistryAbi, rewardEscrowAbi, vaultAbi} from "./abis";

/**
 * The ordered create-mandate runner.
 *
 * Steps are declarative: each one knows how to tell whether it is already satisfied *from chain
 * state* and how to perform itself. That is what makes a refresh safe — resuming re-derives progress
 * instead of trusting a client-side flag, so a reload can never skip an unconfirmed step or re-send
 * one that already mined.
 */

export interface MandateParamsPayload {
  requireTickContainment: boolean;
  targetWidth: number;
  minWidth: number;
  maxWidth: number;
  maxCenterDeviation: number;
  triggerBufferTicks: number;
  maxTickDrift: number;
  maxSlippageBps: number;
  maxAmount0: bigint;
  maxAmount1: bigint;
  maxKeeperReward: bigint;
  cooldownSeconds: number;
  proposalWindowSeconds: number;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
}

export interface PoolKeyPayload {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

export interface MandateFlowConfig {
  owner: Address;
  mandateId: Hex;
  pool: PoolKeyPayload;
  amount0: bigint;
  amount1: bigint;
  range: {tickLower: number; tickUpper: number};
  liquidity: bigint;
  params: MandateParamsPayload;
  escrowAmount: bigint;
  addresses: {
    factory: Address;
    registry: Address;
    coordinator: Address;
    escrow: Address | null;
    rewardToken: Address | null;
  };
}

export interface ReadRequest {
  address: Address;
  abi: Abi | readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
}

export interface FlowDeps {
  config: MandateFlowConfig;
  /** Mutable: the vault address becomes known once the factory has created it. */
  state: {vault?: Address};
  read: <T>(request: ReadRequest) => Promise<T>;
  write: (request: ReadRequest) => Promise<Hex>;
}

export interface MandateFlowStep {
  key: string;
  label: string;
  detail: string;
  enabled?: (deps: FlowDeps) => boolean;
  complete: (deps: FlowDeps) => Promise<boolean>;
  run: (deps: FlowDeps) => Promise<void>;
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

async function vaultAddress(deps: FlowDeps): Promise<Address | null> {
  if (deps.state.vault) return deps.state.vault;
  const vault = await deps
    .read<Address>({
      address: deps.config.addresses.factory,
      abi: factoryAbi,
      functionName: "getVault",
      args: [deps.config.owner, deps.config.mandateId],
    })
    .catch(() => zeroAddress);
  if (!vault || vault === zeroAddress) return null;
  deps.state.vault = vault;
  return vault;
}

async function allowance(deps: FlowDeps, token: Address, spender: Address): Promise<bigint> {
  return deps.read<bigint>({address: token, abi: erc20Abi, functionName: "allowance", args: [deps.config.owner, spender]});
}

async function vaultBalance(deps: FlowDeps, vault: Address, token: Address): Promise<bigint> {
  return deps.read<bigint>({address: token, abi: erc20Abi, functionName: "balanceOf", args: [vault]});
}

export const mandateDeadline = (): bigint => BigInt(Math.floor(Date.now() / 1000) + 900);

/** The eight custody steps, in the only order the contracts allow. */
export function createMandateSteps(): MandateFlowStep[] {
  return [
    {
      key: "vault",
      label: "Create vault",
      detail: "Your wallet creates a vault it owns. The vault, not a keeper, will hold the liquidity position.",
      complete: async (deps) => (await vaultAddress(deps)) !== null,
      run: async (deps) => {
        await deps.write({
          address: deps.config.addresses.factory,
          abi: factoryAbi,
          functionName: "createVault",
          args: [deps.config.pool, deps.config.mandateId, deps.config.addresses.coordinator],
        });
        const vault = await deps.read<Address>({
          address: deps.config.addresses.factory,
          abi: factoryAbi,
          functionName: "getVault",
          args: [deps.config.owner, deps.config.mandateId],
        });
        if (!vault || vault === zeroAddress) throw new Error("Factory did not register the new vault");
        deps.state.vault = vault;
      },
    },
    {
      key: "approve0",
      label: "Approve token 0",
      detail: "Your wallet is asked for permission, not a payment. This lets the vault pull only the first token, and only up to the amount you entered.",
      complete: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) return false;
        return (await allowance(deps, deps.config.pool.currency0, vault)) >= deps.config.amount0;
      },
      run: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) throw new Error("Vault is missing");
        await deps.write({
          address: deps.config.pool.currency0,
          abi: erc20Abi,
          functionName: "approve",
          args: [vault, deps.config.amount0],
        });
      },
    },
    {
      key: "approve1",
      label: "Approve token 1",
      detail: "A second confirmation, for the other token. Tokens do not move until the deposit step is confirmed.",
      complete: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) return false;
        return (await allowance(deps, deps.config.pool.currency1, vault)) >= deps.config.amount1;
      },
      run: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) throw new Error("Vault is missing");
        await deps.write({
          address: deps.config.pool.currency1,
          abi: erc20Abi,
          functionName: "approve",
          args: [vault, deps.config.amount1],
        });
      },
    },
    {
      key: "deposit",
      label: "Deposit tokens",
      detail: "This is when the tokens actually move, into the vault you own. A submitted transaction is not enough; wait for the confirmed receipt.",
      // Tokens only reach the vault through `deposit`, so a non-zero balance is proof it happened —
      // including after the mint has consumed most of them.
      complete: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) return false;
        const [balance0, balance1] = await Promise.all([
          vaultBalance(deps, vault, deps.config.pool.currency0),
          vaultBalance(deps, vault, deps.config.pool.currency1),
        ]);
        if (balance0 === 0n && balance1 === 0n) {
          // A minted position also implies the deposit, even if the vault balance was fully used.
          const tokenId = await deps
            .read<bigint>({address: vault, abi: vaultAbi, functionName: "positionTokenId"})
            .catch(() => 0n);
          return tokenId > 0n;
        }
        return true;
      },
      run: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) throw new Error("Vault is missing");
        await deps.write({
          address: vault,
          abi: vaultAbi,
          functionName: "deposit",
          args: [deps.config.amount0, deps.config.amount1],
        });
      },
    },
    {
      key: "mandate",
      label: "Create mandate",
      detail: "Saves the rules you entered. Keepers can only propose ranges that fit those rules.",
      complete: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) return false;
        const id = await deps
          .read<Hex>({address: deps.config.addresses.registry, abi: mandateRegistryAbi, functionName: "mandateForVault", args: [vault]})
          .catch(() => zeroAddress);
        return Boolean(id && id !== zeroHash);
      },
      run: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) throw new Error("Vault is missing");
        await deps.write({
          address: deps.config.addresses.registry,
          abi: mandateRegistryAbi,
          functionName: "createMandate",
          args: [vault, deps.config.params],
        });
      },
    },
    {
      key: "escrowApprove",
      label: "Approve reward token",
      detail: "Permission for the escrow to pull the reward budget. This is separate from the deposit approvals.",
      enabled: (deps) => Boolean(deps.config.addresses.escrow && deps.config.addresses.rewardToken && deps.config.escrowAmount > 0n),
      complete: async (deps) =>
        (await allowance(deps, deps.config.addresses.rewardToken as Address, deps.config.addresses.escrow as Address)) >=
        deps.config.escrowAmount,
      run: async (deps) => {
        await deps.write({
          address: deps.config.addresses.rewardToken as Address,
          abi: erc20Abi,
          functionName: "approve",
          args: [deps.config.addresses.escrow, deps.config.escrowAmount],
        });
      },
    },
    {
      key: "escrow",
      label: "Fund reward escrow",
      detail: "Moves the reward budget into escrow. A keeper is paid from it only after a move succeeds. Unused funds stay in escrow.",
      enabled: (deps) => Boolean(deps.config.addresses.escrow && deps.config.escrowAmount > 0n),
      complete: async (deps) => {
        const balance = await deps.read<bigint>({
          address: deps.config.addresses.escrow as Address,
          abi: rewardEscrowAbi,
          functionName: "escrowOf",
          args: [deps.config.mandateId],
        });
        return balance >= deps.config.escrowAmount;
      },
      run: async (deps) => {
        await deps.write({
          address: deps.config.addresses.escrow as Address,
          abi: rewardEscrowAbi,
          functionName: "deposit",
          args: [deps.config.mandateId, deps.config.escrowAmount],
        });
      },
    },
    {
      key: "position",
      label: "Mint initial position",
      detail: "The vault creates the liquidity position and keeps the receipt. You do not hold that receipt in your wallet.",
      complete: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) return false;
        const tokenId = await deps
          .read<bigint>({address: vault, abi: vaultAbi, functionName: "positionTokenId"})
          .catch(() => 0n);
        return tokenId > 0n;
      },
      run: async (deps) => {
        const vault = await vaultAddress(deps);
        if (!vault) throw new Error("Vault is missing");
        await deps.write({
          address: vault,
          abi: vaultAbi,
          functionName: "initializePosition",
          args: [
            deps.config.range.tickLower,
            deps.config.range.tickUpper,
            deps.config.liquidity,
            deps.config.amount0,
            deps.config.amount1,
            mandateDeadline(),
          ],
        });
      },
    },
  ];
}

export async function inspectMandateSteps(
  steps: MandateFlowStep[],
  deps: FlowDeps,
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

/** Executes the steps in order, stopping at the first failure. Completed steps are never re-sent. */
export async function runMandateSteps(
  steps: MandateFlowStep[],
  deps: FlowDeps,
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
      completed += 1;
      onProgress(step.key, {status: "done"});
    } catch (error) {
      onProgress(step.key, {status: "failed", error: describe(error)});
      return {completed, total: steps.length, stoppedAt: step.key, error: describe(error)};
    }
  }
  return {completed, total: steps.length};
}
