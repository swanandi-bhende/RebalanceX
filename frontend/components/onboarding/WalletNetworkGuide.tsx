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
  return <div className="flex items-center justify-between gap-3 border-b border-line py-2 last:border-b-0">
    <div><p className="text-sm text-ink-muted">{label}</p><p className="break-all text-sm font-medium text-ink">{value}</p></div>
    <button type="button" className="shrink-0 text-sm font-medium text-ink underline underline-offset-4" onClick={async () => {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    }}>{copied ? "Copied" : "Copy"}</button>
  </div>;
}

export function WalletNetworkGuide({detailed = false}: {detailed?: boolean}) {
  const {isConnected, walletChainId, isSupported, isSwitching, switchError, switchToSupported} = useNetwork();
  if (isConnected && isSupported && !detailed) return null;

  return <section id={detailed ? "network-setup" : "wallet-setup"} className={detailed
    ? "rounded-2xl border border-line bg-white p-5 sm:p-7"
    : "rounded-xl border border-line bg-white px-4 py-4 sm:px-5"}>
    {detailed ? <>
      <h2 className="text-section text-ink">Connect a wallet to Base Sepolia</h2>
      <p className="mt-2 max-w-3xl text-base leading-relaxed text-ink-muted">Base Sepolia is a test network, not Base Mainnet or Ethereum. It uses test ETH for fees. Tokens in this demo have no guaranteed monetary value.</p>
      <p className="mt-3 text-sm font-medium text-ink">Status: {!isConnected ? "Wallet not connected" : isSupported ? "Connected to Base Sepolia" : walletChainId === null ? "Checking wallet network" : `Wrong network · ${walletChainId}`}</p>
      {isConnected && !isSupported && <button type="button" className="mt-3 rounded-full bg-ink px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40" onClick={() => void switchToSupported()} disabled={isSwitching}>{isSwitching ? "Switching network…" : "Add or switch to Base Sepolia"}</button>}
      {switchError && <p className="mt-2 text-sm text-error">{switchError}</p>}
      <details className="mt-5">
        <summary className="cursor-pointer text-base font-medium text-ink">Add the network manually</summary>
        <div className="mt-4 grid grid-cols-1 gap-8 lg:grid-cols-2">
          <div><h3 className="text-lg font-semibold text-ink">MetaMask</h3><ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-ink-muted">
            <li>Open the MetaMask extension and unlock it.</li><li>Current MetaMask: open Tokens, then All networks, Manage networks, and Add a custom network.</li><li>Older MetaMask: open the network selector, choose Add network, then Add a network manually.</li><li>Enter the values below and save.</li><li>Choose Base Sepolia in the network selector.</li><li>Return here and check for chain {BASE_SEPOLIA_CHAIN_ID}.</li>
          </ol><p className="mt-2 text-sm text-ink-muted">Source: <a className="underline" href="https://support.metamask.com/configure/networks/how-to-add-a-custom-network-rpc/" target="_blank" rel="noreferrer">MetaMask Help Center</a>. Menu names vary by version.</p></div>
          <div><h3 className="text-lg font-semibold text-ink">Coinbase Wallet and Rabby</h3><p className="mt-2 text-sm leading-relaxed text-ink-muted">In Coinbase Wallet, open Settings, Networks, then add or select Base Sepolia. See <a className="underline" href="https://help.coinbase.com/en/wallet/layer2-networks/layer2-networks-and-sidechains" target="_blank" rel="noreferrer">Coinbase Wallet help</a>.</p><p className="mt-2 text-sm leading-relaxed text-ink-muted">In Rabby, open the network menu and choose Custom Network. See <a className="underline" href="https://support.ledger.com/article/How-to-add-a-custom-network-to-Rabby-Wallet" target="_blank" rel="noreferrer">Rabby setup steps</a>. If the wallet supports the switch button, use it instead.</p></div>
        </div>
        <div className="mt-4 max-w-xl">{rows.map(([label, value]) => <CopyRow key={label} label={label} value={value} />)}</div>
        <p className="mt-3 text-sm text-ink-muted">Official details: <a className="underline" href="https://docs.base.org/get-started/connect-to-base" target="_blank" rel="noreferrer">Base documentation</a>. Do not enter Base Mainnet (8453) or Ethereum Sepolia (11155111).</p>
      </details>
    </> : !isConnected ? <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div><h2 className="font-semibold text-ink">Connect a wallet to get started</h2><p className="mt-1 text-sm leading-relaxed text-ink-muted">A wallet is needed to create positions and sign transactions. Use the Connect wallet button in the navigation.</p></div>
    </div> : <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div><h2 className="font-semibold text-amber-950">Switch to Base Sepolia</h2><p className="mt-1 text-sm leading-relaxed text-ink-muted">This app only sends transactions on Base Sepolia (84532).</p></div>
      <button type="button" className="shrink-0 rounded-full border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-950 disabled:opacity-50" onClick={() => void switchToSupported()} disabled={isSwitching}>{isSwitching ? "Switching…" : "Switch network"}</button>
      {switchError && <p className="text-sm text-error">{switchError}</p>}
    </div>}
  </section>;
}
