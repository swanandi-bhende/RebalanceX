import {createPublicClient, http, toHex, type Address} from "viem";
import {createConnector} from "wagmi";

import {localWalletEnabled, publicEnv} from "./env";

/**
 * Local development wallet.
 *
 * No key is bundled here. Signing is delegated to `/api/local-wallet`, a route that only exists in
 * development, only answers loopback requests, and only signs for a loopback RPC. The connector is
 * additionally gated on `NEXT_PUBLIC_ENABLE_LOCAL_WALLET` and `NODE_ENV === "development"`, so a
 * production build has no way to reach it at all.
 */

const ENDPOINT = "/api/local-wallet";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

const publicClient = createPublicClient({transport: http(publicEnv.rpcUrl)});

const isLoopbackPage = (): boolean =>
  typeof window !== "undefined" && LOCAL_HOSTS.has(window.location.hostname);

const isLoopbackRpc = (): boolean => {
  try {
    return LOCAL_HOSTS.has(new URL(publicEnv.rpcUrl).hostname);
  } catch {
    return false;
  }
};

let identity: Promise<{address: Address}> | null = null;

async function localIdentity(): Promise<{address: Address}> {
  if (!localWalletEnabled || !isLoopbackPage() || !isLoopbackRpc()) {
    throw new Error("The local dev wallet only works on a loopback page connected to a loopback RPC.");
  }
  identity ??= fetch(ENDPOINT, {headers: {accept: "application/json"}}).then(async (response) => {
    if (!response.ok) throw new Error("Local dev wallet is not enabled in this build.");
    const body = (await response.json()) as {address: Address; chainId: number};
    if (body.chainId !== publicEnv.chainId) throw new Error("Local dev wallet is configured for a different chain.");
    return {address: body.address};
  });
  return identity;
}

async function signOnServer(method: string, params: unknown): Promise<unknown> {
  if (!isLoopbackPage() || !isLoopbackRpc()) throw new Error("Refusing to sign outside a local chain.");
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {"content-type": "application/json"},
    body: JSON.stringify({method, params}),
  });
  const body = (await response.json()) as {result?: unknown; error?: string};
  if (!response.ok || body.error) throw new Error(body.error ?? "Local signing failed");
  return body.result;
}

/** Minimal EIP-1193 provider: signing calls go to the local route, reads go straight to the RPC. */
const provider = {
  async request({method, params}: {method: string; params?: unknown}): Promise<unknown> {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return [(await localIdentity()).address];
      case "eth_chainId":
        return toHex(publicEnv.chainId);
      case "net_version":
        return String(publicEnv.chainId);
      case "wallet_switchEthereumChain":
        return null;
      case "eth_sendTransaction":
      case "personal_sign":
      case "eth_signTypedData_v4":
        return signOnServer(method, params);
      default:
        return publicClient.request({method, params} as never);
    }
  },
  on: () => undefined,
  removeListener: () => undefined,
};

const connector = createConnector((config) => ({
  id: "localAnvil",
  name: "Local anvil wallet",
  type: "localAnvil",
  // wagmi's connect signature is generic over `withCapabilities`; this wallet always returns plain
  // addresses, so the cast keeps the connector assignable without inventing capabilities.
  connect: (async () => {
    if (!isLoopbackPage() || !isLoopbackRpc()) throw new Error("Local dev wallet is loopback-only.");
    const {address} = await localIdentity();
    return {accounts: [address] as readonly Address[], chainId: publicEnv.chainId};
  }) as never,
  async disconnect() {
    // Stateless: nothing to tear down.
  },
  async getAccounts() {
    return [(await localIdentity()).address] as readonly Address[];
  },
  async getChainId() {
    return publicEnv.chainId;
  },
  async isAuthorized() {
    return localWalletEnabled && isLoopbackPage() && isLoopbackRpc();
  },
  async switchChain({chainId: next}) {
    if (next !== publicEnv.chainId) throw new Error(`Local dev wallet only supports chain ${publicEnv.chainId}`);
    config.emitter.emit("change", {chainId: next});
    return config.chains.find((chain) => chain.id === next) ?? config.chains[0];
  },
  onAccountsChanged() {},
  onChainChanged() {},
  onDisconnect() {},
  // wagmi awaits this during reconnect, so it must return a promise.
  async getProvider() {
    return provider as never;
  },
}));

export const localWalletConnector = localWalletEnabled ? connector : null;
