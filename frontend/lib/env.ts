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

/**
 * `VERCEL` is visible to the Node build, not to the browser. Next does not inline it into client
 * code. URL defaults therefore use `NODE_ENV`, which the browser bundle does receive. A production
 * page must not fall back to loopback: Chrome treats a fetch to 127.0.0.1 as a request to access
 * other apps on the device.
 */
const onVercel = process.env.VERCEL === "1";
const isProduction = process.env.NODE_ENV === "production";
const loopback = /localhost|127\.0\.0\.1/i;

function publicRpcUrl(): string {
  const configured = optional(process.env.NEXT_PUBLIC_RPC_URL);
  if (isProduction) {
    if (onVercel && (!configured || loopback.test(configured))) {
      throw new Error("NEXT_PUBLIC_RPC_URL must be https://sepolia.base.org on Vercel. A loopback URL makes the browser ask to access other apps on the device.");
    }
    if (!configured || loopback.test(configured)) return "https://sepolia.base.org";
    return configured;
  }
  return configured ?? "http://127.0.0.1:8545";
}

/** Empty in production when unset or loopback. Local development still defaults to the local API. */
function publicApiUrl(): string {
  const configured = optional(process.env.NEXT_PUBLIC_API_URL);
  if (isProduction) {
    if (onVercel && configured && loopback.test(configured)) {
      throw new Error("NEXT_PUBLIC_API_URL points at localhost. Leave it unset on the public site.");
    }
    if (!configured || loopback.test(configured)) return "";
    return configured.replace(/\/$/, "");
  }
  return (configured ?? "http://localhost:4000").replace(/\/$/, "");
}

const chainIdValue = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? 84532);
if (onVercel && chainIdValue !== 84532) {
  throw new Error("NEXT_PUBLIC_CHAIN_ID must be 84532. Base Sepolia is the only application network.");
}
if (onVercel && process.env.NEXT_PUBLIC_ENABLE_LOCAL_WALLET === "1") {
  throw new Error("NEXT_PUBLIC_ENABLE_LOCAL_WALLET must not be 1 on Vercel.");
}

export const publicEnv = {
  chainId: chainIdValue,
  chainName: optional(process.env.NEXT_PUBLIC_CHAIN_NAME) ?? "Base Sepolia",
  rpcUrl: publicRpcUrl(),
  apiUrl: publicApiUrl(),
  // An explicitly empty value means the deployment has no block explorer (local anvil), so links
  // are rendered as plain hashes instead of pointing at a testnet explorer that never saw the tx.
  explorerUrl:
    process.env.NEXT_PUBLIC_EXPLORER_URL === ""
      ? null
      : (optional(process.env.NEXT_PUBLIC_EXPLORER_URL) ?? "https://sepolia.basescan.org"),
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
    // V2 portfolio deployment. All empty until `deployments/local.json` is applied; the portfolio
    // flow then states that it cannot build transactions instead of guessing addresses.
    portfolioRegistry: optional(process.env.NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS),
    portfolioFactory: optional(process.env.NEXT_PUBLIC_PORTFOLIO_FACTORY_ADDRESS),
    portfolioMandateRegistry: optional(process.env.NEXT_PUBLIC_PORTFOLIO_MANDATE_REGISTRY_ADDRESS),
    portfolioCoordinator: optional(process.env.NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS),
    portfolioRewardEscrow: optional(process.env.NEXT_PUBLIC_PORTFOLIO_REWARD_ESCROW_ADDRESS),
    /** V2 keeper registry and its stake token. Separate from the V1 registry so the two markets do not mix. */
    portfolioKeeperRegistry: optional(process.env.NEXT_PUBLIC_PORTFOLIO_KEEPER_REGISTRY_ADDRESS),
    portfolioRewardToken: optional(process.env.NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS),
  },
} as const;

if (onVercel) {
  const requiredAddresses: Array<[string, string | null]> = [
    ["NEXT_PUBLIC_POOL_MANAGER_ADDRESS", publicEnv.addresses.poolManager],
    ["NEXT_PUBLIC_POSITION_MANAGER_ADDRESS", publicEnv.addresses.positionManager],
    ["NEXT_PUBLIC_STATE_VIEW_ADDRESS", publicEnv.addresses.stateView],
    ["NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS", publicEnv.addresses.hook],
    ["NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS", publicEnv.addresses.mandateRegistry],
    ["NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS", publicEnv.addresses.keeperRegistry],
    ["NEXT_PUBLIC_COORDINATOR_ADDRESS", publicEnv.addresses.coordinator],
    ["NEXT_PUBLIC_VAULT_FACTORY_ADDRESS", publicEnv.addresses.factory],
    ["NEXT_PUBLIC_REWARD_ESCROW_ADDRESS", publicEnv.addresses.rewardEscrow],
    ["NEXT_PUBLIC_REWARD_TOKEN_ADDRESS", publicEnv.addresses.rewardToken],
    ["NEXT_PUBLIC_TOKEN0_ADDRESS", optional(process.env.NEXT_PUBLIC_TOKEN0_ADDRESS)],
    ["NEXT_PUBLIC_TOKEN1_ADDRESS", optional(process.env.NEXT_PUBLIC_TOKEN1_ADDRESS)],
    ["NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS", publicEnv.addresses.portfolioRegistry],
    ["NEXT_PUBLIC_PORTFOLIO_FACTORY_ADDRESS", publicEnv.addresses.portfolioFactory],
    ["NEXT_PUBLIC_PORTFOLIO_MANDATE_REGISTRY_ADDRESS", publicEnv.addresses.portfolioMandateRegistry],
    ["NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS", publicEnv.addresses.portfolioCoordinator],
    ["NEXT_PUBLIC_PORTFOLIO_REWARD_ESCROW_ADDRESS", publicEnv.addresses.portfolioRewardEscrow],
    ["NEXT_PUBLIC_PORTFOLIO_KEEPER_REGISTRY_ADDRESS", publicEnv.addresses.portfolioKeeperRegistry],
    ["NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS", publicEnv.addresses.portfolioRewardToken],
  ];
  for (const [name, value] of requiredAddresses) {
    if (!value || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
      throw new Error(`Missing ${name}. Add the Base Sepolia address in Vercel for Production and Preview.`);
    }
  }
  const fee = Number(optional(process.env.NEXT_PUBLIC_POOL_FEE) ?? "");
  const spacing = Number(optional(process.env.NEXT_PUBLIC_POOL_TICK_SPACING) ?? "");
  if (!Number.isInteger(fee) || fee <= 0) {
    throw new Error("Missing NEXT_PUBLIC_POOL_FEE. The Base Sepolia pool fee is 3000.");
  }
  if (!Number.isInteger(spacing) || spacing <= 0) {
    throw new Error("Missing NEXT_PUBLIC_POOL_TICK_SPACING. The Base Sepolia tick spacing is 60.");
  }
}

/** Registry minimum stake, used as the default in the keeper form. */
export const keeperMinStake = BigInt(optional(process.env.NEXT_PUBLIC_KEEPER_MIN_STAKE) ?? "5000000000000000000");

export const hasAddress = (value: string | null): value is `0x${string}` =>
  Boolean(value && /^0x[0-9a-fA-F]{40}$/.test(value));

/**
 * The pool the LP journey creates vaults in, when the read API is unreachable. The API is preferred
 * because it enumerates every supported pool; this is the single configured fallback, never sample
 * data — every field is a deployed address or a pool parameter from `.env`.
 */
export interface EnvPool {
  currency0: `0x${string}`;
  currency1: `0x${string}`;
  fee: number;
  tickSpacing: number;
  hooks: `0x${string}`;
}

export const envPool: EnvPool | null = (() => {
  const currency0 = optional(process.env.NEXT_PUBLIC_TOKEN0_ADDRESS);
  const currency1 = optional(process.env.NEXT_PUBLIC_TOKEN1_ADDRESS);
  const fee = Number(optional(process.env.NEXT_PUBLIC_POOL_FEE) ?? 0);
  const tickSpacing = Number(optional(process.env.NEXT_PUBLIC_POOL_TICK_SPACING) ?? 0);
  const hooks = publicEnv.addresses.hook;
  if (!hasAddress(currency0) || !hasAddress(currency1) || !hasAddress(hooks)) return null;
  if (!Number.isInteger(fee) || fee <= 0 || !Number.isInteger(tickSpacing) || tickSpacing <= 0) return null;
  return {currency0, currency1, fee, tickSpacing, hooks};
})();

/**
 * Local-only dev wallet. Triple gated:
 *  - `NODE_ENV === "development"`, so a production build never exposes the connector at all;
 *  - an explicit flag, set only by `scripts/local-env.mjs`;
 *  - the connector itself refuses anything but a loopback page and a loopback RPC.
 *
 * No private key lives in client code: signatures are produced by `/api/local-wallet`, which is also
 * development- and loopback-only and reads its key from a non-public environment variable.
 */
export const localWalletEnabled =
  process.env.NEXT_PUBLIC_ENABLE_LOCAL_WALLET === "1" && process.env.NODE_ENV === "development";
