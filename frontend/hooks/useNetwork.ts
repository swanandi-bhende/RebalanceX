"use client";

import {useChainId, useSwitchChain} from "wagmi";

import {supportedChain} from "@/lib/chain";

/** Reports whether the wallet sits on the configured chain and can switch it. */
export function useNetwork() {
  const chainId = useChainId();
  const {switchChainAsync, isPending} = useSwitchChain();

  return {
    chainId,
    expectedChainId: supportedChain.id,
    expectedChainName: supportedChain.name,
    isSupported: chainId === supportedChain.id,
    isSwitching: isPending,
    switchToSupported: async () => {
      try {
        await switchChainAsync({chainId: supportedChain.id});
      } catch {
        // The wallet may refuse the switch; the notice stays visible until it is on the right chain.
      }
    },
  };
}
