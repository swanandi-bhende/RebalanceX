"use client";

import {useState} from "react";
import {parseEther, type Address} from "viem";
import {useAccount, useBalance} from "wagmi";

import {useContractWrite} from "@/hooks/useContractWrite";
import {BASE_SEPOLIA, TEST_TOKENS} from "@/lib/testTokens";

const mintAbi = [
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      {name: "to", type: "address"},
      {name: "amount", type: "uint256"},
    ],
    outputs: [],
  },
] as const;

const DEMO_MINT = parseEther("100");

function CopyAddress({address}: {address: string}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-white px-3 py-2">
      <code className="truncate text-sm text-ink">{address}</code>
      <button
        type="button"
        className="shrink-0 text-sm font-medium text-ink underline underline-offset-4"
        onClick={async () => {
          await navigator.clipboard.writeText(address);
          setCopied(true);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/**
 * How a first-time user gets gas and the tokens this demo actually uses.
 * The mint buttons call the public demo-token function from the connected wallet. They do not use a server key.
 */
export function GetTestTokens() {
  const {address, isConnected} = useAccount();
  const eth = useBalance({address, query: {enabled: Boolean(address)}});
  const tx = useContractWrite();
  const [note, setNote] = useState<string | null>(null);
  const gas = eth.data?.value ?? 0n;
  const noGas = isConnected && eth.isSuccess && gas === 0n;

  const mint = async (token: Address, symbol: string) => {
    if (!address) {
      setNote("Connect a wallet on Base Sepolia first. This button does not send anything by itself.");
      return;
    }
    setNote(null);
    const hash = await tx.send({
      address: token,
      abi: mintAbi,
      functionName: "mint",
      args: [address, DEMO_MINT],
    });
    if (hash) setNote(`Minted 100 ${symbol} to this wallet. Confirmed: ${hash}`);
  };

  return (
    <section id="get-test-tokens" className="rounded-3xl bg-panel px-6 py-8 sm:px-8">
      <h2 className="text-section text-ink">Get test tokens</h2>
      <p className="mt-3 max-w-3xl text-base leading-relaxed text-ink-muted">
        RebalanceX currently runs on Base Sepolia, chain id {BASE_SEPOLIA.chainId}. These tokens are only for testing
        and have no monetary value. RXUSD is not USDC. RXETH is not WETH.
      </p>
      {noGas && (
        <p className="mt-4 text-base text-error">
          This wallet has no Base Sepolia ETH, so it cannot pay the network fee. ERC-20 tokens do not pay for gas.
        </p>
      )}

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <article>
          <h3 className="text-lg font-semibold text-ink">1. Transaction fees</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            Get Base Sepolia ETH from the{" "}
            <a className="font-medium text-ink underline" href={BASE_SEPOLIA.ethFaucet} target="_blank" rel="noreferrer">
              Coinbase Developer Platform faucet
            </a>
            . Choose Base Sepolia and ETH. More options are on the{" "}
            <a className="font-medium text-ink underline" href={BASE_SEPOLIA.ethFaucetDocs} target="_blank" rel="noreferrer">
              Base docs
            </a>
            .
          </p>
        </article>

        <article>
          <h3 className="text-lg font-semibold text-ink">2. V1 tokens</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            The single-position pool uses official test USDC and WETH. USDC comes from the{" "}
            <a className="font-medium text-ink underline" href={BASE_SEPOLIA.usdcFaucet} target="_blank" rel="noreferrer">
              Circle faucet
            </a>
            . WETH is your Base Sepolia ETH, wrapped.
          </p>
          <CopyAddress address={TEST_TOKENS.usdc.address} />
          <CopyAddress address={TEST_TOKENS.weth.address} />
        </article>

        <article>
          <h3 className="text-lg font-semibold text-ink">3. V2 demo tokens</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            RXUSD and RXETH are RebalanceX test tokens. They are not official USDC or WETH. Each button asks your
            wallet to mint 100 to itself. Tokens arrive only after the transaction is confirmed.
          </p>
          <CopyAddress address={TEST_TOKENS.rxusd.address} />
          <CopyAddress address={TEST_TOKENS.rxeth.address} />
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" className="rounded-full bg-ink px-4 py-2.5 text-sm font-medium text-white" onClick={() => mint(TEST_TOKENS.rxusd.address, "RXUSD")}>
              Mint 100 RXUSD
            </button>
            <button type="button" className="rounded-full border border-line bg-white px-4 py-2.5 text-sm font-medium text-ink" onClick={() => mint(TEST_TOKENS.rxeth.address, "RXETH")}>
              Mint 100 RXETH
            </button>
          </div>
        </article>

        <article>
          <h3 className="text-lg font-semibold text-ink">4. Add a token to your wallet</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            Import the address above. Use 6 decimals for USDC and 18 for WETH, RXUSD, and RXETH. Confirm the wallet is
            on Base Sepolia.
          </p>
          <p className="mt-3 text-sm leading-relaxed text-ink-muted">
            Full steps are in docs/getting-test-tokens.md. If a faucet is down, use another ETH faucet from the Base docs.
          </p>
        </article>
      </div>
      {note && <p className="mt-4 text-sm text-ink">{note}</p>}
      {tx.error && <p className="mt-2 text-sm text-error">{tx.error}</p>}
    </section>
  );
}
