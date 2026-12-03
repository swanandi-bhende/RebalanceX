import {createConfig} from "wagmi";
import {injected} from "wagmi/connectors";
import {defineChain, fallback, http} from "viem";

import {publicEnv} from "./env";
import {localWalletConnector} from "./localWallet";

const isLoopbackRpc = /localhost|127\.0\.0\.1/i.test(publicEnv.rpcUrl);
const rpcUrls = isLoopbackRpc
  ? [publicEnv.rpcUrl]
  : [...new Set(["https://base-sepolia-rpc.publicnode.com", publicEnv.rpcUrl, "https://sepolia.base.org"])];
export const publicRpcTransport = isLoopbackRpc
  ? http(publicEnv.rpcUrl)
  : fallback(rpcUrls.map((url) => http(url)));

/**
 * The single chain this build talks to, defined from `.env` rather than a viem preset so the local
 * anvil chain (chain id 84532) and the real Base Sepolia deployment share one code path.
 */
export const supportedChain = defineChain({
  id: publicEnv.chainId,
  name: publicEnv.chainName,
  nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
  rpcUrls: {default: {http: rpcUrls}},
  // Local anvil has no explorer; omit the field rather than link to a testnet that never saw the tx.
  ...(publicEnv.explorerUrl
    ? {blockExplorers: {default: {name: "Explorer", url: publicEnv.explorerUrl}}}
    : {}),
});

export const wagmiConfig = createConfig({
  chains: [supportedChain],
  connectors: [...(localWalletConnector ? [localWalletConnector] : []), injected()],
  transports: {[publicEnv.chainId]: publicRpcTransport},
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
