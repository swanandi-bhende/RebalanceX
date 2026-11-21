"use client";

import {useAccount, useConnect, useDisconnect} from "wagmi";

import {useMounted} from "@/hooks/useMounted";
import {shortAddress} from "@/lib/format";

import {Button} from "../ui/Button";

/** Connect / connected state. Nothing wallet-dependent renders until the client has mounted. */
export function WalletButton() {
  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const {connect, connectors, isPending, error} = useConnect();
  const {disconnect} = useDisconnect();

  if (!mounted) {
    return <div className="h-9 w-32 animate-pulse rounded-full bg-surface-variant" aria-hidden />;
  }

  if (isConnected && address) {
    return (
      <div className="flex items-center gap-2">
        <span className="flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-2 text-[13px] font-medium">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          {shortAddress(address)}
        </span>
        <button
          type="button"
          onClick={() => disconnect()}
          className="rounded-full px-3 py-2 text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
        >
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" onClick={() => connect({connector: connectors[0]})} disabled={isPending || connectors.length === 0}>
        {isPending ? "Connecting…" : "Connect wallet"}
      </Button>
      {error && <span className="max-w-[220px] text-right text-[10px] text-ink-muted">{error.message}</span>}
    </div>
  );
}
