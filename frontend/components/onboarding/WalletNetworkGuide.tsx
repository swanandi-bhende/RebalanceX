"use client";

import {useState} from "react";

import {useNetwork} from "@/hooks/useNetwork";
import {BASE_SEPOLIA_CHAIN_ID, BASE_SEPOLIA_WALLET_CHAIN} from "@/lib/baseSepoliaNetwork";

const rows = [
  ["Network name", BASE_SEPOLIA_WALLET_CHAIN.chainName],
  ["RPC URL", BASE_SEPOLIA_WALLET_CHAIN.rpcUrls[0]],
  ["Chain ID", String(BASE_SEPOLIA_CHAIN_ID)],
  ["Chain ID (hex)", BASE_SEPOLIA_WALLET_CHAIN.chainId],
  ["Currency symbol", BASE_SEPOLIA_WALLET_CHAIN.nativeCurrency.symbol],
  ["Block explorer", BASE_SEPOLIA_WALLET_CHAIN.blockExplorerUrls[0]],
] as const;

function CopyRow({label, value}: {label: string; value: string}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line py-2 last:border-b-0">
      <div>
        <p className="text-sm text-ink-muted">{label}</p>
        <p className="text-sm font-medium text-ink">{value}</p>
      </div>
      <button
        type="button"
        className="shrink-0 text-sm font-medium text-ink underline underline-offset-4"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Beginner steps for adding and selecting Base Sepolia. Manual paths follow current wallet help pages. */
export function WalletNetworkGuide() {
  const {isConnected, walletChainId, isSupported, isSwitching, switchError, switchToSupported} = useNetwork();
  const status = !isConnected
    ? "Wallet not connected"
    : isSupported
      ? "Connected to Base Sepolia"
      : walletChainId === null
        ? "Checking the wallet network"
        : "Wrong network";

  return (
    <section id="wallet-setup" className="rounded-3xl border border-line bg-white px-6 py-6 sm:px-8">
      <h2 className="text-section text-ink">Connect your wallet to Base Sepolia</h2>
      <p className="mt-3 max-w-3xl text-base leading-relaxed text-ink-muted">
        Base Sepolia is a test network, not Base Mainnet and not Ethereum. It uses test ETH for fees. Tokens in this
        demo have no guaranteed monetary value. A wallet that says Ethereum is not on Base Sepolia, even though both
        networks use a coin named ETH.
      </p>
      <p className="mt-4 text-sm font-medium text-ink">Status: {status}{walletChainId !== null ? ` · wallet chain ${walletChainId}` : ""}</p>
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-ink-muted">
        Click Add or switch to Base Sepolia. Your wallet will ask permission to add the test network if it is missing,
        and then to select it. Adding the network does not by itself mean the wallet has switched.
      </p>
      <button
        type="button"
        className="mt-4 rounded-full bg-ink px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40"
        onClick={() => void switchToSupported()}
        disabled={!isConnected || isSwitching || isSupported}
      >
        {isSwitching ? "Switching network" : isSupported ? "Base Sepolia selected" : "Add or switch to Base Sepolia"}
      </button>
      {switchError && <p className="mt-3 text-sm text-error">{switchError}</p>}

      <details className="mt-6">
        <summary className="cursor-pointer text-base font-medium text-ink">Add the network manually</summary>
        <div className="mt-4 grid grid-cols-1 gap-8 lg:grid-cols-2">
          <div>
            <h3 className="text-lg font-semibold text-ink">MetaMask</h3>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-ink-muted">
              <li>Open the MetaMask extension and unlock it.</li>
              <li>Current MetaMask: open Tokens, then the All networks menu, then Manage networks, then Add a custom network.</li>
              <li>Older MetaMask: open the network selector, choose Add network, then Add a network manually.</li>
              <li>Enter the values below and save.</li>
              <li>Open the network selector again and choose Base Sepolia.</li>
              <li>Return here. The status above should say chain {BASE_SEPOLIA_CHAIN_ID}.</li>
            </ol>
            <p className="mt-2 text-sm text-ink-muted">
              Source:{" "}
              <a className="underline" href="https://support.metamask.com/configure/networks/how-to-add-a-custom-network-rpc/" target="_blank" rel="noreferrer">
                MetaMask Help Center
              </a>
              . Menu names differ between versions.
            </p>
          </div>
          <div>
            <h3 className="text-lg font-semibold text-ink">Coinbase Wallet and Rabby</h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-muted">
              Coinbase Wallet: Settings, then Networks, then the plus button. Enter the same values and save. If Base
              Sepolia is already in the list, select it instead of adding it.{" "}
              <a className="underline" href="https://help.coinbase.com/en/wallet/layer2-networks/layer2-networks-and-sidechains" target="_blank" rel="noreferrer">
                Coinbase Wallet help
              </a>
              .
            </p>
            <p className="mt-2 text-sm leading-relaxed text-ink-muted">
              Rabby: open the network arrow, choose Custom Network, then Add Custom Network, enter the values, and
              confirm.{" "}
              <a className="underline" href="https://support.ledger.com/article/How-to-add-a-custom-network-to-Rabby-Wallet" target="_blank" rel="noreferrer">
                Rabby custom-network steps
              </a>
              . Labels vary by version. If the wallet supports the site button above, use that instead of typing the
              values.
            </p>
          </div>
        </div>
        <div className="mt-4 max-w-xl">
          {rows.map(([label, value]) => (
            <CopyRow key={label} label={label} value={value} />
          ))}
        </div>
        <p className="mt-3 text-sm text-ink-muted">
          Official network details:{" "}
          <a className="underline" href="https://docs.base.org/get-started/connect-to-base" target="_blank" rel="noreferrer">
            docs.base.org
          </a>
          . Do not enter Base Mainnet (chain 8453) or Ethereum Sepolia (chain 11155111).
        </p>
      </details>
    </section>
  );
}
