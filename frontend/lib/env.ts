/**
 * Public configuration, read from the single repository `.env`.
 *
 * Next only inlines `process.env.NEXT_PUBLIC_*` when it is written out literally, so every value
 * below is accessed by name. `next.config.mjs` loads the root `.env` into the build process, which is
 * why there is no `frontend/.env`.
 *
 * Never place a private key or server secret here: everything in this file ships to the browser.
 */

const optional = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

export const publicEnv = {
  chainId: Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? 84532),
  chainName: optional(process.env.NEXT_PUBLIC_CHAIN_NAME) ?? "Base Sepolia",
  rpcUrl: optional(process.env.NEXT_PUBLIC_RPC_URL) ?? "http://127.0.0.1:8545",
  apiUrl: (optional(process.env.NEXT_PUBLIC_API_URL) ?? "http://localhost:4000").replace(/\/$/, ""),
  explorerUrl: optional(process.env.NEXT_PUBLIC_EXPLORER_URL) ?? "https://sepolia.basescan.org",
  addresses: {
    poolManager: optional(process.env.NEXT_PUBLIC_POOL_MANAGER_ADDRESS),
    positionManager: optional(process.env.NEXT_PUBLIC_POSITION_MANAGER_ADDRESS),
    stateView: optional(process.env.NEXT_PUBLIC_STATE_VIEW_ADDRESS),
    hook: optional(process.env.NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS),
    mandateRegistry: optional(process.env.NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS),
    keeperRegistry: optional(process.env.NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS),
    coordinator: optional(process.env.NEXT_PUBLIC_COORDINATOR_ADDRESS),
    factory: optional(process.env.NEXT_PUBLIC_VAULT_FACTORY_ADDRESS),
    rewardEscrow: optional(process.env.NEXT_PUBLIC_REWARD_ESCROW_ADDRESS),
    rewardToken: optional(process.env.NEXT_PUBLIC_REWARD_TOKEN_ADDRESS),
  },
} as const;

/** Registry minimum stake, used as the default in the keeper form. */
export const keeperMinStake = BigInt(optional(process.env.NEXT_PUBLIC_KEEPER_MIN_STAKE) ?? "5000000000000000000");

export const hasAddress = (value: string | null): value is `0x${string}` =>
  Boolean(value && /^0x[0-9a-fA-F]{40}$/.test(value));
