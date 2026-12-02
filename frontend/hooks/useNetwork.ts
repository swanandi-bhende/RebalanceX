"use client";

import {useCallback, useEffect, useState} from "react";
import {useAccount} from "wagmi";

import {
  BASE_SEPOLIA_CHAIN_ID,
  ensureBaseSepolia,
  readWalletChainId,
  type WalletRequest,
} from "@/lib/baseSepoliaNetwork";

type WalletProvider = {
  request: WalletRequest;
  on?: (event: string, listener: (chainId: string) => void) => void;
  removeListener?: (event: string, listener: (chainId: string) => void) => void;
};

/** The chain reported by the wallet provider, plus add-or-switch to Base Sepolia. */
export function useNetwork() {
  const {connector, isConnected} = useAccount();
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [isSwitching, setIsSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  useEffect(() => {
    if (!isConnected || !connector) {
      setWalletChainId(null);
      return;
    }
    let cancelled = false;
    let provider: WalletProvider | null = null;
    const onChain = (chainId: string) => {
      if (!cancelled) setWalletChainId(Number(chainId));
    };
    void (async () => {
      provider = (await connector.getProvider()) as WalletProvider;
      const chainId = await readWalletChainId(provider.request.bind(provider));
      if (!cancelled) setWalletChainId(chainId);
      provider.on?.("chainChanged", onChain);
    })();
    return () => {
      cancelled = true;
      provider?.removeListener?.("chainChanged", onChain);
    };
  }, [connector, isConnected]);

  const switchToSupported = useCallback(async () => {
    if (!connector) return;
    setIsSwitching(true);
    setSwitchError(null);
    try {
      const provider = (await connector.getProvider()) as WalletProvider;
      const result = await ensureBaseSepolia(provider.request.bind(provider));
      const chainId = await readWalletChainId(provider.request.bind(provider));
      setWalletChainId(chainId);
      if (!result.ok) setSwitchError(result.reason);
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : "The wallet could not switch.");
    } finally {
      setIsSwitching(false);
    }
  }, [connector]);

  return {
    isConnected,
    walletChainId,
    expectedChainId: BASE_SEPOLIA_CHAIN_ID,
    expectedChainName: "Base Sepolia",
    isSupported: walletChainId === BASE_SEPOLIA_CHAIN_ID,
    isSwitching,
    switchError,
    switchToSupported,
  };
}
