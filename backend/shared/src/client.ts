import {createPublicClient, http, type PublicClient} from "viem";
import type {ChainConfig} from "./env.js";

export function createClient(config: ChainConfig): PublicClient {
  return createPublicClient({
    chain: {
      id: config.chainId,
      name: `rebalancex-${config.chainId}`,
      nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
      rpcUrls: {default: {http: [config.rpcUrl]}},
    },
    transport: http(config.rpcUrl, {retryCount: 2, timeout: 15_000}),
    pollingInterval: Math.max(config.pollMs, 500),
  }) as PublicClient;
}

export async function retry<T>(fn: () => Promise<T>, attempts = 3, baseMs = 400): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, baseMs * 2 ** attempt));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
