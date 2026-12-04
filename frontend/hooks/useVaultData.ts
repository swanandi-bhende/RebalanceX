"use client";

import {useReadContract, useReadContracts} from "wagmi";
import type {Address, Hex} from "viem";

import {erc20Abi, factoryAbi, mandateRegistryAbi, positionManagerAbi, rewardEscrowAbi, stateViewAbi, vaultAbi} from "@/lib/abis";
import {hasAddress, publicEnv} from "@/lib/env";

/**
 * Direct contract reads for the LP journey.
 *
 * These are the enforceable values: the vault's range, status and NFT, and the mandate's rulebook as
 * the mandate registry stores it. The read API is only consulted for round and proposal history.
 */

export const VAULT_STATUS = ["Initializing", "Active", "Paused", "Exiting", "Closed"] as const;
export const MANDATE_STATUS = ["None", "Active", "Paused", "Closed"] as const;

export const vaultStatusName = (code?: number): string =>
  code === undefined ? "Unknown" : (VAULT_STATUS[code] ?? "Unknown");

export const mandateStatusName = (code?: number): string =>
  code === undefined ? "Unknown" : (MANDATE_STATUS[code] ?? "Unknown");

export interface MandateView {
  mandateId: Hex;
  owner: Address;
  vault: Address;
  poolId: Hex;
  tickSpacing: number;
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
  version: number;
  status: number;
  createdAt: bigint;
  updatedAt: bigint;
  lastExecutedAt: bigint;
}

export interface VaultSnapshotOnchain {
  address: Address;
  owner?: Address;
  coordinator?: Address;
  mandateId?: Hex;
  poolId?: Hex;
  statusCode?: number;
  status: string;
  tickLower?: number;
  tickUpper?: number;
  tokenId?: string;
  liquidity?: string;
  activeExecutionId?: Hex;
}

interface ReadResult<T> {
  status: "success" | "failure";
  result?: T;
}

const results = <T,>(data: unknown): ReadResult<T>[] =>
  Array.isArray(data) ? (data as ReadResult<T>[]) : [];

const pick = <T,>(data: unknown, index: number): T | undefined => {
  const entry = results<T>(data)[index];
  return entry?.status === "success" ? entry.result : undefined;
};

const registryAddress = hasAddress(publicEnv.addresses.mandateRegistry) ? publicEnv.addresses.mandateRegistry : null;
const keeperRegistryAddress = hasAddress(publicEnv.addresses.keeperRegistry)
  ? publicEnv.addresses.keeperRegistry
  : null;
const factoryAddress = hasAddress(publicEnv.addresses.factory) ? publicEnv.addresses.factory : null;
const stateViewAddress = hasAddress(publicEnv.addresses.stateView) ? publicEnv.addresses.stateView : null;
const escrowAddress = hasAddress(publicEnv.addresses.rewardEscrow) ? publicEnv.addresses.rewardEscrow : null;
const positionManagerAddress = hasAddress(publicEnv.addresses.positionManager)
  ? publicEnv.addresses.positionManager
  : null;

export const configured = {
  registry: registryAddress,
  keeperRegistry: keeperRegistryAddress,
  factory: factoryAddress,
  stateView: stateViewAddress,
  escrow: escrowAddress,
  positionManager: positionManagerAddress,
  coordinator: hasAddress(publicEnv.addresses.coordinator) ? publicEnv.addresses.coordinator : null,
  hook: hasAddress(publicEnv.addresses.hook) ? publicEnv.addresses.hook : null,
  poolManager: hasAddress(publicEnv.addresses.poolManager) ? publicEnv.addresses.poolManager : null,
  rewardToken: hasAddress(publicEnv.addresses.rewardToken) ? publicEnv.addresses.rewardToken : null,
};

/** Every vault the factory created for `owner`. */
export function useVaultAddresses(owner?: Address) {
  const query = useReadContract({
    address: factoryAddress ?? undefined,
    abi: factoryAbi,
    functionName: "vaultsOf",
    args: owner ? [owner] : undefined,
    query: {enabled: Boolean(factoryAddress && owner), refetchInterval: 20_000},
  });

  return {
    addresses: ((query.data as readonly Address[] | undefined) ?? []) as Address[],
    isLoading: query.isLoading,
    error: (query.error as Error | null) ?? null,
    refetch: query.refetch,
  };
}

/** The vault's custody state: status, range, position NFT, mandate and pool. */
export function useVaultState(vault?: Address) {
  const query = useReadContracts({
    allowFailure: true,
    contracts: vault
      ? [
          {address: vault, abi: vaultAbi, functionName: "owner"},
          {address: vault, abi: vaultAbi, functionName: "coordinator"},
          {address: vault, abi: vaultAbi, functionName: "mandateId"},
          {address: vault, abi: vaultAbi, functionName: "poolId"},
          {address: vault, abi: vaultAbi, functionName: "status"},
          {address: vault, abi: vaultAbi, functionName: "currentTickLower"},
          {address: vault, abi: vaultAbi, functionName: "currentTickUpper"},
          {address: vault, abi: vaultAbi, functionName: "positionTokenId"},
          {address: vault, abi: vaultAbi, functionName: "positionLiquidity"},
        ]
      : [],
    query: {enabled: Boolean(vault), refetchInterval: 15_000},
  });

  const data: VaultSnapshotOnchain | null = vault
    ? {
        address: vault,
        owner: pick<Address>(query.data, 0),
        coordinator: pick<Address>(query.data, 1),
        mandateId: pick<Hex>(query.data, 2),
        poolId: pick<Hex>(query.data, 3),
        statusCode: pick<number>(query.data, 4),
        status: vaultStatusName(pick<number>(query.data, 4)),
        tickLower: pick<number>(query.data, 5),
        tickUpper: pick<number>(query.data, 6),
        tokenId: pick<bigint>(query.data, 7)?.toString(),
        liquidity: pick<bigint>(query.data, 8)?.toString(),
      }
    : null;

  return {data, isLoading: query.isLoading, error: (query.error as Error | null) ?? null, refetch: query.refetch};
}

/** The mandate rulebook as the registry enforces it. */
export function useMandateView(mandateId?: Hex) {
  const query = useReadContract({
    address: registryAddress ?? undefined,
    abi: mandateRegistryAbi,
    functionName: "getMandate",
    args: mandateId ? [mandateId] : undefined,
    query: {enabled: Boolean(registryAddress && mandateId), refetchInterval: 20_000},
  });

  const data = (query.data as MandateView | undefined) ?? null;
  return {
    data,
    status: data ? mandateStatusName(data.status) : undefined,
    isLoading: query.isLoading,
    error: (query.error as Error | null) ?? null,
    refetch: query.refetch,
  };
}

/** Live pool tick and sqrt price from StateView. */
export function usePoolSlot0(poolId?: Hex) {
  const query = useReadContract({
    address: stateViewAddress ?? undefined,
    abi: stateViewAbi,
    functionName: "getSlot0",
    args: poolId ? [poolId] : undefined,
    query: {enabled: Boolean(stateViewAddress && poolId), refetchInterval: 8_000},
  });

  const row = query.data as readonly [bigint, number, number, number] | undefined;
  return {
    sqrtPriceX96: row?.[0],
    tick: row ? Number(row[1]) : undefined,
    isLoading: query.isLoading,
    refetch: query.refetch,
  };
}

export function useEscrowBalance(mandateId?: Hex) {
  const query = useReadContract({
    address: escrowAddress ?? undefined,
    abi: rewardEscrowAbi,
    functionName: "escrowOf",
    args: mandateId ? [mandateId] : undefined,
    query: {enabled: Boolean(escrowAddress && mandateId), refetchInterval: 20_000},
  });

  return {
    balance: (query.data as bigint | undefined) ?? undefined,
    refetch: query.refetch,
  };
}

/** The vault's immutable pool key: currencies, fee, spacing and hook. */
export function useVaultPoolKey(vault?: Address) {
  const query = useReadContract({
    address: vault ?? undefined,
    abi: vaultAbi,
    functionName: "poolKey",
    query: {enabled: Boolean(vault)},
  });

  const key = query.data as
    | {currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address}
    | undefined;

  return {key, refetch: query.refetch};
}

/** ERC20 decimals and symbol for a pool currency. */
export function useTokenMeta(token?: Address) {
  const query = useReadContracts({
    allowFailure: true,
    contracts: token
      ? [
          {address: token, abi: erc20Abi, functionName: "decimals"},
          {address: token, abi: erc20Abi, functionName: "symbol"},
        ]
      : [],
    query: {enabled: Boolean(token)},
  });

  return {
    decimals: pick<number>(query.data, 0),
    symbol: pick<string>(query.data, 1),
  };
}

export function useTokenBalance(token?: Address, account?: Address) {
  const query = useReadContract({
    address: token ?? undefined,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: account ? [account] : undefined,
    query: {enabled: Boolean(token && account), refetchInterval: 15_000},
  });
  return {balance: (query.data as bigint | undefined) ?? undefined, refetch: query.refetch};
}

/** Who owns the PositionManager NFT right now — the vault, for the whole life of the mandate. */
export function useNftOwner(vault?: Address, tokenId?: string) {
  const query = useReadContract({
    address: positionManagerAddress ?? undefined,
    abi: positionManagerAbi,
    functionName: "ownerOf",
    args: tokenId ? [BigInt(tokenId)] : undefined,
    query: {enabled: Boolean(positionManagerAddress && tokenId && tokenId !== "0"), refetchInterval: 30_000},
  });
  return {owner: (query.data as Address | undefined) ?? undefined, refetch: query.refetch};
}
