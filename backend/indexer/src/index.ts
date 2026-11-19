import {createPublicClient, http} from "viem";

const rpcUrl = process.env.RPC_URL;
if (!rpcUrl) throw new Error("Missing required environment variable: RPC_URL");

const chainId = Number(process.env.CHAIN_ID ?? 84532);
const startBlock = process.env.INDEXER_START_BLOCK ? BigInt(process.env.INDEXER_START_BLOCK) : null;

const client = createPublicClient({transport: http(rpcUrl)});
const remoteChainId = await client.getChainId();

if (remoteChainId !== chainId) {
  throw new Error(`RPC chain id ${remoteChainId} does not match CHAIN_ID ${chainId}`);
}

console.log(`[indexer] connected to chain ${remoteChainId} at ${rpcUrl}`);
console.log(`[indexer] start block: ${startBlock ?? "latest"} (event indexing not implemented yet)`);
