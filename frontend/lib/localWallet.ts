import {createPublicClient, http, toHex, type Address, type Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {createConnector} from "wagmi";

import {localWalletEnabled, publicEnv} from "./env";

/**
 * Anvil account #1 — the LP in `script/DeployLocal.s.sol`.
 *
 * This is the well-known public anvil development key: it controls nothing on any real network and
 * is only ever used against the throwaway local chain. The connector is gated behind
 * `NEXT_PUBLIC_ENABLE_LOCAL_WALLET`, which `scripts/local-env.mjs` sets for local demos only.
 */
const ANVIL_LP_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;

const account = privateKeyToAccount(ANVIL_LP_KEY);
const chainId = publicEnv.chainId;

const publicClient = createPublicClient({transport: http(publicEnv.rpcUrl)});

export const localWalletAddress = account.address;

/** Minimal EIP-1193 provider that signs locally and forwards read calls to the configured RPC. */
const provider = {
  async request({method, params}: {method: string; params?: unknown}): Promise<unknown> {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return [account.address];
      case "eth_chainId":
        return toHex(chainId);
      case "net_version":
        return String(chainId);
      case "wallet_switchEthereumChain":
      case "wallet_addEthereumChain":
        return null;
      case "eth_sendTransaction": {
        const [tx] = params as [Record<string, string | undefined>];
        const to = tx.to as Address | undefined;
        const data = tx.data as Hex | undefined;
        const value = tx.value ? BigInt(tx.value) : 0n;
        const nonce = tx.nonce
          ? Number(BigInt(tx.nonce))
          : await publicClient.getTransactionCount({address: account.address});
        const gas = tx.gas ? BigInt(tx.gas) : await publicClient.estimateGas({account: account.address, to, value, data});
        const fees = await publicClient.estimateFeesPerGas();
        const serialized = await account.signTransaction({
          chainId,
          to,
          data,
          value,
          nonce,
          gas,
          type: "eip1559",
          maxFeePerGas: tx.maxFeePerGas ? BigInt(tx.maxFeePerGas) : fees.maxFeePerGas,
          maxPriorityFeePerGas: tx.maxPriorityFeePerGas ? BigInt(tx.maxPriorityFeePerGas) : fees.maxPriorityFeePerGas,
        });
        return publicClient.sendRawTransaction({serializedTransaction: serialized});
      }
      case "personal_sign": {
        const [message] = params as [Hex];
        return account.signMessage({message: {raw: message}});
      }
      case "eth_signTypedData_v4": {
        const [, json] = params as [Address, string];
        const typed = JSON.parse(json) as {
          domain: Record<string, unknown>;
          types: Record<string, unknown>;
          primaryType: string;
          message: Record<string, unknown>;
        };
        delete typed.types.EIP712Domain;
        return account.signTypedData(typed as never);
      }
      default:
        return publicClient.request({method, params} as never);
    }
  },
  on: () => undefined,
  removeListener: () => undefined,
};

/**
 * A connector that performs the same job the injected connector does, except signatures come from
 * anvil's public development key. Only registered when `NEXT_PUBLIC_ENABLE_LOCAL_WALLET=1`.
 */
const connector = createConnector((config) => ({
  id: "localAnvil",
  name: "Local anvil wallet",
  type: "localAnvil",
  // wagmi's connect signature is generic over `withCapabilities`; the local wallet always returns
  // plain addresses, so the cast keeps the connector assignable without inventing capabilities.
  connect: (async ({chainId: requested}: {chainId?: number} = {}) => {
    if (requested && requested !== chainId) throw new Error(`Local wallet only supports chain ${chainId}`);
    return {accounts: [account.address] as readonly Address[], chainId};
  }) as never,
  async disconnect() {
    // Stateless: nothing to tear down.
  },
  async getAccounts() {
    return [account.address] as readonly Address[];
  },
  async getChainId() {
    return chainId;
  },
  async isAuthorized() {
    return true;
  },
  async switchChain({chainId: next}) {
    if (next !== chainId) throw new Error(`Local wallet only supports chain ${chainId}`);
    config.emitter.emit("change", {chainId});
    return config.chains.find((chain) => chain.id === chainId) ?? config.chains[0];
  },
  onAccountsChanged() {},
  onChainChanged() {},
  onDisconnect() {},
  // wagmi awaits this in its reconnect path, so it must return a promise.
  async getProvider() {
    return provider as never;
  },
}));

export const localWalletConnector = localWalletEnabled ? connector : null;
