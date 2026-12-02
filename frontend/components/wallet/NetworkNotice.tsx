"use client";

import {useAccount} from "wagmi";

import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";

import {Button} from "../ui/Button";

/** Blocks ambiguity: writes are refused until the wallet is on the deployment's chain. */
export function NetworkNotice() {
  const mounted = useMounted();
  const {isConnected} = useAccount();
  const {isSupported, walletChainId, expectedChainId, expectedChainName, isSwitching, switchToSupported} = useNetwork();

  if (!mounted || !isConnected || walletChainId === null || isSupported) return null;

  return (
    <div className="border-b border-amber-500/25 bg-amber-500/10">
      <div className="mx-auto flex max-w-page flex-wrap items-center justify-between gap-3 px-5 py-2.5 sm:px-8">
        <p className="text-sm text-amber-950">
          Your wallet reports chain {walletChainId}. RebalanceX only sends transactions on <strong>{expectedChainName}</strong> ({expectedChainId}). A wallet screen that says Ethereum is a different network.
        </p>
        <Button size="sm" variant="outline" onClick={switchToSupported} disabled={isSwitching}>
          {isSwitching ? "Switching…" : "Switch network"}
        </Button>
      </div>
    </div>
  );
}
