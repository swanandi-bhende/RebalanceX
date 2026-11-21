import {createConfig, http} from "wagmi";
import {injected} from "wagmi/connectors";
import {defineChain} from "viem";

import {publicEnv} from "./env";
import {localWalletConnector} from "./localWallet";

/**
 * The single chain this build talks to, defined from `.env` rather than a viem preset so the local
 * anvil chain (chain id 84532) and the real Base Sepolia deployment share one code path.
 */
export const supportedChain = defineChain({
  id: publicEnv.chainId,
  name: publicEnv.chainName,
  nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
  rpcUrls: {default: {http: [publicEnv.rpcUrl]}},
  // Local anvil has no explorer; omit the field rather than link to a testnet that never saw the tx.
  ...(publicEnv.explorerUrl
    ? {blockExplorers: {default: {name: "Explorer", url: publicEnv.explorerUrl}}}
    : {}),
});

export const wagmiConfig = createConfig({
  chains: [supportedChain],
  connectors: [...(localWalletConnector ? [localWalletConnector] : []), injected()],
  transports: {[publicEnv.chainId]: http(publicEnv.rpcUrl)},
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
