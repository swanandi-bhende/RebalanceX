"use client";

import {useAccount, useConnect, useDisconnect} from "wagmi";

import {useMounted} from "@/hooks/useMounted";
import {localWalletEnabled} from "@/lib/env";
import {shortAddress} from "@/lib/format";

import {Button} from "../ui/Button";

/** Connect / connected state. Nothing wallet-dependent renders until the client has mounted. */
export function WalletButton() {
  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const {connect, connectors, isPending, error} = useConnect();
  const {disconnect} = useDisconnect();

  // The injected wallet is preferred; the local anvil connector is only offered when the local
  // environment explicitly enables it, never against a public network.
  const injectedConnector = connectors.find((connector) => connector.id === "injected") ?? connectors[0];
  const localConnector = localWalletEnabled ? connectors.find((connector) => connector.id === "localAnvil") : undefined;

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
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          onClick={() => injectedConnector && connect({connector: injectedConnector})}
          disabled={isPending || !injectedConnector}
        >
          {isPending ? "Connecting…" : "Connect wallet"}
        </Button>
        {localConnector && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => connect({connector: localConnector})}
            disabled={isPending}
            title="Signs with anvil account #1 — the public local development key"
          >
            Local dev wallet
          </Button>
        )}
      </div>
      {localConnector && (
        <span className="max-w-[260px] text-right text-[10px] leading-snug text-ink-muted">
          Local dev wallet signs with anvil&apos;s public test key. Local chain only.
        </span>
      )}
      {error && <span className="max-w-[220px] text-right text-[10px] text-ink-muted">{error.message}</span>}
    </div>
  );
}
