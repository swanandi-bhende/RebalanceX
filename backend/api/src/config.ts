import {isAddress} from "viem";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function address(name: string): `0x${string}` {
  const value = required(name);
  if (!isAddress(value)) throw new Error(`${name} is not a valid address: ${value}`);
  return value;
}

// Vars are injected by `node --env-file-if-exists` from the repository root .env.
export const config = {
  port: Number(process.env.API_PORT ?? 4000),
  corsOrigin: process.env.API_CORS_ORIGIN ?? "http://localhost:3000",
  rpcUrl: required("RPC_URL"),
  chainId: Number(process.env.CHAIN_ID ?? 84532),
  poolManager: address("POOL_MANAGER_ADDRESS"),
  positionManager: address("POSITION_MANAGER_ADDRESS"),
  stateView: address("STATE_VIEW_ADDRESS"),
  coordinator: process.env.COORDINATOR_ADDRESS || null,
};
