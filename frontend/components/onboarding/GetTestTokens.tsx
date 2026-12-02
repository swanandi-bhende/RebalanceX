"use client";

import {useEffect, useRef, useState} from "react";
import {formatEther, type Address} from "viem";
import {useAccount} from "wagmi";

import {useNetwork} from "@/hooks/useNetwork";
import {
  DEMO_MINT_AMOUNT,
  baseSepoliaClient,
  demoBalanceCoversPortfolio,
  ensureBaseSepolia,
  explainMintFailure,
  mintAbi,
  classifyMintReceipt,
  mintCalldata,
  mintRpcTransaction,
  providerErrorCodes,
  providerErrorText,
  readWalletChainId,
  watchDemoToken,
  type DemoTokenId,
  type WalletRequest,
} from "@/lib/baseSepoliaNetwork";
import {BASE_SEPOLIA, TEST_TOKENS} from "@/lib/testTokens";
import {formatTokenAmount} from "@/lib/format";

const balanceAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{name: "account", type: "address"}],
    outputs: [{type: "uint256"}],
  },
] as const;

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
  const {address, isConnected, connector} = useAccount();
  const network = useNetwork();
  const [note, setNote] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [phase, setPhase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importNote, setImportNote] = useState<string | null>(null);
  const [importState, setImportState] = useState<Record<DemoTokenId, string>>({
    rxusd: "Not requested in this session.",
    rxeth: "Not requested in this session.",
  });
  const [balances, setBalances] = useState<{eth: bigint; rxusd: bigint; rxeth: bigint} | null>(null);
  const pending = useRef(false);

  const refreshBalances = async (account: Address) => {
    const [eth, rxusd, rxeth] = await Promise.all([
      baseSepoliaClient.getBalance({address: account}),
      baseSepoliaClient.readContract({address: TEST_TOKENS.rxusd.address, abi: balanceAbi, functionName: "balanceOf", args: [account]}),
      baseSepoliaClient.readContract({address: TEST_TOKENS.rxeth.address, abi: balanceAbi, functionName: "balanceOf", args: [account]}),
    ]);
    setBalances({eth, rxusd, rxeth});
  };

  useEffect(() => {
    if (!address) {
      setBalances(null);
      return;
    }
    void refreshBalances(address);
  }, [address]);

  const failMint = (error: unknown, fallback: string) => {
    const explained = explainMintFailure(error);
    console.error("RebalanceX mint failed", {
      code: providerErrorCodes(error)[0] ?? null,
      message: providerErrorText(error) || fallback,
    });
    setPhase(explained.message.startsWith("You rejected") ? "Wallet request rejected" : "Mint failed");
    setNote(explained.detail ? explained.message : fallback);
    setDetail(explained.detail || null);
  };

  const mint = async (token: Address, symbol: string) => {
    if (pending.current || busy) return;
    if (!address || !connector) {
      setNote("Connect a wallet on Base Sepolia first. Nothing was minted.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setNote(null);
    setDetail(null);
    setPhase("Preparing mint");
    try {
      setPhase("Checking network");
      const provider = (await connector.getProvider()) as {request: WalletRequest};
      const request = provider.request.bind(provider);
      const ready = await ensureBaseSepolia(request);
      if (!ready.ok) {
        setPhase("Mint failed");
        setNote(ready.reason);
        return;
      }

      setPhase("Checking token contract");
      const code = await baseSepoliaClient.getBytecode({address: token});
      if (!code || code === "0x") {
        setPhase("Mint failed");
        setNote("That token contract has no code on Base Sepolia. Nothing was minted.");
        return;
      }
      const decimals = await baseSepoliaClient.readContract({
        address: token,
        abi: [{type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{type: "uint8"}]}] as const,
        functionName: "decimals",
      });
      if (decimals !== 18) {
        setPhase("Mint failed");
        setNote(`This token uses ${decimals} decimals, not 18. The mint was not sent.`);
        return;
      }

      setPhase("Validating mint request");
      const before = await baseSepoliaClient.readContract({
        address: token,
        abi: balanceAbi,
        functionName: "balanceOf",
        args: [address],
      });
      const data = mintCalldata(address, DEMO_MINT_AMOUNT);
      try {
        await baseSepoliaClient.simulateContract({
          address: token,
          abi: mintAbi,
          functionName: "mint",
          args: [address, DEMO_MINT_AMOUNT],
          account: address,
        });
      } catch (error) {
        failMint(error, "The token contract rejected the mint before the wallet opened. Nothing was minted.");
        return;
      }
      try {
        await baseSepoliaClient.estimateGas({account: address, to: token, data, value: 0n});
      } catch (error) {
        failMint(error, "The network could not price this mint. Nothing was minted.");
        return;
      }

      // Do not set gas. This wallet delegates through EIP-7702, and the outer transaction needs more gas than the inner mint.
      const transaction = mintRpcTransaction({from: address, token});
      if (!transaction.ok) {
        setPhase("Mint failed");
        setNote(transaction.reason);
        return;
      }
      setPhase("Waiting for wallet confirmation");
      const hash = (await request({method: transaction.method, params: transaction.params})) as `0x${string}`;
      if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) {
        setPhase("Mint failed");
        setNote("The wallet did not return a transaction hash. Nothing was confirmed as minted.");
        return;
      }
      setPhase("Transaction submitted. Waiting for confirmation");
      const receipt = await baseSepoliaClient.waitForTransactionReceipt({hash, timeout: 90_000});
      const after = await baseSepoliaClient.readContract({
        address: token,
        abi: balanceAbi,
        functionName: "balanceOf",
        args: [address],
      });
      const outcome = classifyMintReceipt({
        status: receipt.status,
        token,
        recipient: address,
        amount: DEMO_MINT_AMOUNT,
        before,
        after,
        logs: receipt.logs,
      });
      if (!outcome.ok) {
        setPhase(receipt.status === "success" ? "Balance refresh failed" : "Mint failed");
        setNote(`${outcome.reason} Transaction ${hash}.`);
        setDetail(`${BASE_SEPOLIA.explorer}/tx/${hash}`);
        await refreshBalances(address);
        return;
      }
      await refreshBalances(address);
      setPhase("Mint successful");
      setNote(`Minted 100 ${symbol} to ${address}. On-chain balance is now ${formatTokenAmount(after, 18, 2)} ${symbol}.`);
      setDetail(`${BASE_SEPOLIA.explorer}/tx/${hash}`);
    } catch (error) {
      failMint(error, "The wallet request failed. Nothing was minted.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const addToken = async (token: DemoTokenId): Promise<boolean> => {
    if (!connector) {
      setImportNote("Connect a wallet on Base Sepolia first. Adding a token does not mint one.");
      return false;
    }
    const provider = (await connector.getProvider()) as {request: WalletRequest};
    const chainId = network.walletChainId ?? (await readWalletChainId(provider.request.bind(provider)));
    const metaAbi = [
      {type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{type: "string"}]},
      {type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{type: "uint8"}]},
    ] as const;
    const [symbol, decimals] = await Promise.all([
      baseSepoliaClient.readContract({address: TEST_TOKENS[token].address, abi: metaAbi, functionName: "symbol"}),
      baseSepoliaClient.readContract({address: TEST_TOKENS[token].address, abi: metaAbi, functionName: "decimals"}),
    ]);
    const result = await watchDemoToken(provider.request.bind(provider), token, chainId, {symbol, decimals}, address);
    if (!result.ok) {
      setImportState((current) => ({...current, [token]: result.reason}));
      setImportNote(result.reason);
      return false;
    }
    const accepted = `${result.symbol} import request accepted for ${result.address}. That only asks the wallet to list the token. It does not change the balance, and it does not prove the row is visible right now.`;
    setImportState((current) => ({...current, [token]: accepted}));
    setImportNote(accepted);
    return true;
  };

  const refreshWalletBalances = async () => {
    if (!address || !connector) {
      setNote("Connect the wallet on Base Sepolia, then refresh. The balances shown here are on-chain.");
      return;
    }
    const provider = (await connector.getProvider()) as {request: WalletRequest};
    const chainId = await readWalletChainId(provider.request.bind(provider));
    if (chainId !== 84532) {
      setNote(`The wallet is on chain ${chainId}. Switch to Base Sepolia (84532) before reading these token balances.`);
      return;
    }
    await refreshBalances(address);
    setNote(`Refreshed balanceOf for ${address} on Base Sepolia. A wallet asset list can still hide a token it has not imported.`);
  };

  const addBoth = async () => {
    const rxusd = await addToken("rxusd");
    const rxeth = await addToken("rxeth");
    setImportNote(
      `RXUSD ${rxusd ? "was added" : "was not added"}. RXETH ${rxeth ? "was added" : "was not added"}. Adding a token does not create a balance.`,
    );
  };

  const progress = phase;

  return (
    <section id="get-test-tokens" className="rounded-3xl bg-panel px-6 py-8 sm:px-8">
      <h2 className="text-section text-ink">Get test tokens</h2>
      <p className="mt-3 max-w-3xl text-base leading-relaxed text-ink-muted">
        RebalanceX runs on Base Sepolia. You need test ETH for transaction fees and demo tokens to create and manage
        positions. The deployed symbols are RXUSD and RXETH. They are tokens on Base Sepolia, not networks. RXUSD is not USDC.
        RXUSD is not RXUSDC. RXETH is not WETH. They have no monetary value. A wallet row named RXUSDC is a
        different contract and can show a zero balance while these contracts hold a balance.
      </p>
      <p className="mt-3 text-sm text-ink">
        {isConnected && address
          ? `Recipient ${address}. Wallet chain ${network.walletChainId ?? "unknown"}.`
          : "Wallet not connected."}{" "}
        {network.isConnected && !network.isSupported && network.walletChainId !== null
          ? "The mint button will ask the wallet to switch to Base Sepolia before it sends a transaction."
          : ""}
      </p>
      <p className="mt-2 text-sm text-ink-muted">
        Base Sepolia ETH {balances ? formatEther(balances.eth) : "—"}. RXUSD{" "}
        {balances ? formatTokenAmount(balances.rxusd, 18, 2) : "—"}. RXETH{" "}
        {balances ? formatTokenAmount(balances.rxeth, 18, 2) : "—"}.
      </p>
      {isConnected && balances && demoBalanceCoversPortfolio(balances.rxusd, balances.rxeth) && (
        <p className="mt-4 text-base text-ink">
          This wallet already has enough RXUSD and RXETH for the demo portfolio. You do not need to mint more unless you
          want extra tokens. The buttons below still mint 100 when you choose to.
        </p>
      )}
      {isConnected && balances?.eth === 0n && (
        <p className="mt-4 text-base text-error">
          This wallet has no Base Sepolia ETH, so it cannot pay the network fee. ERC-20 tokens do not pay for gas.
        </p>
      )}

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <article className="rounded-2xl bg-white p-5">
          <h3 className="text-lg font-semibold text-ink">Step 1 — Connect to Base Sepolia</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            Chain id {BASE_SEPOLIA.chainId}. Use the network section above to add or switch. Do not add an RXUSD or
            RXETH network.
          </p>
        </article>
        <article className="rounded-2xl bg-white p-5">
          <h3 className="text-lg font-semibold text-ink">Step 2 — Get test ETH</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            Base Sepolia ETH pays transaction fees. ERC-20 tokens cannot. Use the{" "}
            <a className="font-medium text-ink underline" href={BASE_SEPOLIA.ethFaucet} target="_blank" rel="noreferrer">
              Coinbase Developer Platform faucet
            </a>
            . More options are on the{" "}
            <a className="font-medium text-ink underline" href={BASE_SEPOLIA.ethFaucetDocs} target="_blank" rel="noreferrer">
              Base docs
            </a>
            .
          </p>
        </article>
        <article className="rounded-2xl bg-white p-5">
          <h3 className="text-lg font-semibold text-ink">RXUSD</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            RebalanceX demo ERC-20. 18 decimals. Balance {balances ? formatTokenAmount(balances.rxusd, 18, 2) : "—"}.
            Minting sends tokens to this wallet. Adding it only makes the wallet show them.
          </p>
          <CopyAddress address={TEST_TOKENS.rxusd.address} />
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" className="rounded-full bg-ink px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40" disabled={busy} onClick={() => void mint(TEST_TOKENS.rxusd.address, "RXUSD")}>
              Mint 100 RXUSD to my wallet
            </button>
            <button type="button" className="rounded-full border border-line px-4 py-2.5 text-sm font-medium" onClick={() => void addToken("rxusd")}>
              Add RXUSD to wallet
            </button>
          </div>
        </article>
        <article className="rounded-2xl bg-white p-5">
          <h3 className="text-lg font-semibold text-ink">RXETH</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            RebalanceX demo ERC-20. 18 decimals. Balance {balances ? formatTokenAmount(balances.rxeth, 18, 2) : "—"}.
            RXETH is not WETH.
          </p>
          <CopyAddress address={TEST_TOKENS.rxeth.address} />
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" className="rounded-full bg-ink px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40" disabled={busy} onClick={() => void mint(TEST_TOKENS.rxeth.address, "RXETH")}>
              Mint 100 RXETH to my wallet
            </button>
            <button type="button" className="rounded-full border border-line px-4 py-2.5 text-sm font-medium" onClick={() => void addToken("rxeth")}>
              Add RXETH to wallet
            </button>
          </div>
        </article>
      </div>
      <div className="mt-6 rounded-2xl bg-white p-5">
        <h3 className="text-lg font-semibold text-ink">Verify the tokens in this wallet</h3>
        <p className="mt-2 text-sm leading-relaxed text-ink-muted">
          RXUSD is the RebalanceX demo token. RXUSDC is not the token used by this deployment. These balances are
          balanceOf on Base Sepolia for the connected account. They do not come from the wallet's asset list.
        </p>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {(["rxusd", "rxeth"] as const).map((id) => (
            <div key={id} className="rounded-xl bg-panel p-4">
              <p className="text-base font-semibold text-ink">{TEST_TOKENS[id].symbol}</p>
              <p className="mt-1 break-all text-sm text-ink-muted">{TEST_TOKENS[id].address}</p>
              <p className="mt-2 text-sm text-ink">
                On-chain balance {balances ? formatTokenAmount(id === "rxusd" ? balances.rxusd : balances.rxeth, 18, 2) : "—"}
              </p>
              <p className="mt-2 text-sm text-ink-muted">{importState[id]}</p>
              <a className="mt-2 inline-block text-sm underline" href={`https://base-sepolia.blockscout.com/token/${TEST_TOKENS[id].address}`} target="_blank" rel="noreferrer">
                View {TEST_TOKENS[id].symbol} on Base Sepolia Blockscout
              </a>
            </div>
          ))}
        </div>
        <button type="button" className="mt-4 rounded-full border border-line px-4 py-2.5 text-sm font-medium" onClick={() => void refreshWalletBalances()}>
          Refresh wallet token balances
        </button>
        <p className="mt-3 text-sm text-ink-muted">
          This wallet already holds a large test balance from earlier mints. That does not make MetaMask show zero. Use a
          separate wallet if you want a clean demo. The contracts were not burned or replaced.
        </p>
      </div>
      <div className="mt-6">
        <button type="button" className="rounded-full border border-line bg-white px-4 py-2.5 text-sm font-medium" onClick={() => void addBoth()}>
          Add demo tokens to wallet
        </button>
        <p className="mt-3 text-sm text-ink-muted">
          Step 4 — the balances above are read with balanceOf on Base Sepolia. A token can be held before the wallet
          lists it. Official test USDC for the single-position pool is separate:{" "}
          <a className="underline" href={BASE_SEPOLIA.usdcFaucet} target="_blank" rel="noreferrer">Circle faucet</a>.
          WETH is wrapped Base Sepolia ETH.
        </p>
        <CopyAddress address={TEST_TOKENS.usdc.address} />
        <CopyAddress address={TEST_TOKENS.weth.address} />
      </div>
      <details className="mt-6">
        <summary className="cursor-pointer text-base font-medium text-ink">Can't see your RebalanceX tokens in MetaMask?</summary>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-ink-muted">
          <li>Open MetaMask and select Base Sepolia.</li>
          <li>Open the Tokens list.</li>
          <li>Open the RXETH or RXUSDC row and compare its contract address with the addresses below.</li>
          <li>If the address is different, that row is not the RebalanceX token. A zero balance on that row does not mean these contracts are empty.</li>
          <li>
            Hiding a row only removes it from the list. It does not burn the tokens. MetaMask's current help says to open the token from the Tokens section, then use the three-dot menu and choose Hide. On MetaMask Mobile, press and hold the token, then choose Hide.{" "}
            <a className="underline" href="https://support.metamask.com/manage-crypto/tokens/how-to-remove-a-token/" target="_blank" rel="noreferrer">MetaMask: how to remove a token</a>
          </li>
          <li>Import the RXUSD address, then the RXETH address. Confirm the symbols are RXUSD and RXETH and the decimals are 18.</li>
          <li>Refresh MetaMask and compare its balance with the on-chain balance above.</li>
        </ol>
        <CopyAddress address={TEST_TOKENS.rxusd.address} />
        <CopyAddress address={TEST_TOKENS.rxeth.address} />
        <p className="mt-3 text-sm leading-relaxed text-ink-muted">
          Importing does not mint a balance. The site reads balanceOf even when the wallet list is empty.
        </p>
      </details>
      <details className="mt-6">
        <summary className="cursor-pointer text-base font-medium text-ink">Add RXUSD and RXETH manually</summary>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-ink-muted">
          <li>Open MetaMask and confirm Base Sepolia is selected.</li>
          <li>Open Tokens or Assets.</li>
          <li>Choose Import tokens or Add custom token.</li>
          <li>Paste the RXUSD address. Confirm the symbol is RXUSD and the decimals are 18.</li>
          <li>Add the token. Repeat with the RXETH address.</li>
        </ol>
        <p className="mt-3 text-sm leading-relaxed text-ink-muted">
          Coinbase Wallet: Settings, Manage assets, then the plus button, and paste the address. Rabby: if the token
          is not suggested after you receive it, add a custom token with the same address and 18 decimals. Menu names
          differ by version. Importing does not give you a balance. Mint, or receive a transfer, for that.
        </p>
      </details>
      {importNote && <p className="mt-4 text-sm text-ink">{importNote}</p>}
      {progress && <p className="mt-4 text-sm font-medium text-ink">{progress}</p>}
      {note && <p className="mt-2 text-sm text-ink">{note}</p>}
      {detail && <p className="mt-1 text-sm text-ink-muted">{detail}</p>}
    </section>
  );
}
