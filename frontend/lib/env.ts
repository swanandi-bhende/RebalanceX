// Only NEXT_PUBLIC_* values are inlined into the browser bundle. Never read secrets here.
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing public environment variable: ${name}`);
  return value;
}

export const publicEnv = {
  chainId: Number(required("NEXT_PUBLIC_CHAIN_ID")),
  rpcUrl: required("NEXT_PUBLIC_RPC_URL"),
  poolManager: required("NEXT_PUBLIC_POOL_MANAGER_ADDRESS"),
  positionManager: required("NEXT_PUBLIC_POSITION_MANAGER_ADDRESS"),
  hook: process.env.NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS ?? null,
};
