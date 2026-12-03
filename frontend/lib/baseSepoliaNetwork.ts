import {createPublicClient, encodeFunctionData, fallback, http, parseEther, type Address, type Hex} from "viem";
import {baseSepolia} from "viem/chains";

import {TEST_TOKENS} from "./testTokens";

/**
 * Wallet network parameters for Base Sepolia.
 * RPC and chain id match https://docs.base.org/get-started/connect-to-base.
 * The block explorer published there is sepolia.basescan.org.
 */
export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const BASE_SEPOLIA_CHAIN_ID_HEX = "0x14a34" as const;

export const BASE_SEPOLIA_WALLET_CHAIN = {
  chainId: BASE_SEPOLIA_CHAIN_ID_HEX,
  chainName: "Base Sepolia",
  nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
  rpcUrls: ["https://base-sepolia-rpc.publicnode.com", "https://sepolia.base.org"],
  blockExplorerUrls: ["https://sepolia.basescan.org"],
} as const;

export const DEMO_MINT_AMOUNT = parseEther("100");

export const mintAbi = [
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

export const MINT_SELECTOR = "0x40c10f19" as const;

/** Reads and receipts for demo-token mints. Always Base Sepolia, never the wallet's currently selected chain. */
export const baseSepoliaClient = createPublicClient({
  chain: baseSepolia,
  transport: fallback([http("https://base-sepolia-rpc.publicnode.com"), http("https://sepolia.base.org")]),
});

export type WalletRequest = (args: {
  method: string;
  params?: readonly unknown[] | Record<string, unknown>;
}) => Promise<unknown>;

export function chainIdToNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") return Number(BigInt(value));
  return Number.NaN;
}

export function isBaseSepoliaChain(value: unknown): boolean {
  return chainIdToNumber(value) === BASE_SEPOLIA_CHAIN_ID;
}

export function mintCalldata(recipient: Address, amount: bigint = DEMO_MINT_AMOUNT): Hex {
  return encodeFunctionData({abi: mintAbi, functionName: "mint", args: [recipient, amount]});
}

export function buildMintTransaction(input: {
  chainId: number;
  token: Address;
  recipient: Address;
  amount?: bigint;
}): {ok: true; to: Address; data: Hex; value: 0n; chainId: number} | {ok: false; reason: string} {
  if (input.chainId !== BASE_SEPOLIA_CHAIN_ID) {
    return {
      ok: false,
      reason: `The wallet is on chain ${input.chainId}, not Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}). The mint was not sent.`,
    };
  }
  const known = input.token.toLowerCase();
  if (known !== TEST_TOKENS.rxusd.address.toLowerCase() && known !== TEST_TOKENS.rxeth.address.toLowerCase()) {
    return {ok: false, reason: "That address is not the deployed RXUSD or RXETH contract. The mint was not sent."};
  }
  return {
    ok: true,
    to: input.token,
    data: mintCalldata(input.recipient, input.amount ?? DEMO_MINT_AMOUNT),
    value: 0n,
    chainId: BASE_SEPOLIA_CHAIN_ID,
  };
}

export function mintBalanceIncreased(before: bigint, after: bigint, amount: bigint = DEMO_MINT_AMOUNT): boolean {
  return after >= before + amount;
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/** Sum of ERC-20 Transfer amounts from `token` to `recipient`. Used when a wallet wraps the mint. */
export function transferAmountTo(
  logs: readonly {address: string; topics: readonly string[]; data: string}[],
  token: string,
  recipient: string,
): bigint {
  let total = 0n;
  for (const log of logs) {
    if (log.address.toLowerCase() !== token.toLowerCase()) continue;
    if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
    const toTopic = log.topics[2];
    if (!toTopic || `0x${toTopic.slice(-40)}`.toLowerCase() !== recipient.toLowerCase()) continue;
    total += BigInt(log.data);
  }
  return total;
}

/**
 * A mint counts only when the receipt succeeded and the connected wallet received the tokens.
 * receipt.to may be a delegation or batching contract. The token Transfer log and balanceOf are the proof.
 */
export function classifyMintReceipt(input: {
  status: "success" | "reverted";
  token: string;
  recipient: string;
  amount: bigint;
  before: bigint;
  after: bigint;
  logs: readonly {address: string; topics: readonly string[]; data: string}[];
}): {ok: true} | {ok: false; reason: string} {
  if (input.status !== "success") {
    return {ok: false, reason: "The transaction reverted on Base Sepolia. The balance was not increased by this call."};
  }
  const logged = transferAmountTo(input.logs, input.token, input.recipient);
  if (mintBalanceIncreased(input.before, input.after, input.amount) || logged >= input.amount) return {ok: true};
  return {ok: false, reason: "The transaction was confirmed, but this wallet's balance did not increase by 100 tokens."};
}

export type DemoTokenId = "rxusd" | "rxeth";

/**
 * EIP-747 payload. MetaMask's current `ethereum.request` guide takes this object, not an array.
 * chainId pins the token to Base Sepolia. RXUSDC is never substituted for RXUSD.
 */
export function watchAssetRequest(token: DemoTokenId, metadata?: {symbol?: string; decimals?: number}) {
  const details = TEST_TOKENS[token];
  const requested = metadata?.symbol ?? details.symbol;
  const symbol = requested.toUpperCase() === "RXUSDC" ? details.symbol : requested;
  return {
    type: "ERC20" as const,
    options: {
      address: details.address,
      symbol,
      decimals: metadata?.decimals ?? details.decimals,
      chainId: BASE_SEPOLIA_CHAIN_ID,
    },
  };
}

export async function watchDemoToken(
  request: WalletRequest,
  token: DemoTokenId,
  chainId: number,
  metadata?: {symbol?: string; decimals?: number},
  account?: Address,
): Promise<{ok: true; symbol: string; address: Address} | {ok: false; unsupported?: boolean; reason: string}> {
  const details = TEST_TOKENS[token];
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) {
    return {
      ok: false,
      reason: `The wallet is on chain ${chainId}. Switch to Base Sepolia before adding ${details.symbol}. It is a token on that network, not a network of its own.`,
    };
  }
  if (account) {
    try {
      const accounts = (await request({method: "eth_accounts"})) as readonly string[] | undefined;
      const selected = accounts?.[0];
      if (selected && selected.toLowerCase() !== account.toLowerCase()) {
        return {
          ok: false,
          reason: `The wallet's selected account is ${selected}. This site is connected as ${account}. Select that account in the wallet, then import again. The balance was not changed.`,
        };
      }
    } catch {
      // A wallet that cannot list accounts can still show the import prompt.
    }
  }
  const payload = watchAssetRequest(token, metadata);
  try {
    let added: unknown;
    try {
      added = await request({method: "wallet_watchAsset", params: payload});
    } catch (error) {
      if (isUserRejection(error) || errorCode(error) === -32601 || errorCode(error) === 4200) throw error;
      added = await request({method: "wallet_watchAsset", params: [payload]});
    }
    if (added === false) {
      return {ok: false, reason: `${payload.options.symbol} was not added. Your balance did not change.`};
    }
    return {ok: true, symbol: payload.options.symbol, address: details.address};
  } catch (error) {
    const symbol = metadata?.symbol ?? TEST_TOKENS[token].symbol;
    if (isUserRejection(error)) {
      return {ok: false, reason: `You closed the request. ${symbol} was not added, and nothing was minted.`};
    }
    if (errorCode(error) === -32601 || errorCode(error) === 4200) {
      return {
        ok: false,
        unsupported: true,
        reason: "This wallet cannot add a token from the site. Copy the address and import it manually.",
      };
    }
    return {ok: false, reason: walletErrorMessage(error)};
  }
}

function numericCode(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
  return undefined;
}

/** MetaMask often rejects with a plain object, and nests chain-not-added under data.originalError. */
export function providerErrorCodes(error: unknown): number[] {
  const codes: number[] = [];
  const seen = new Set<unknown>();
  const walk = (value: unknown) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const record = value as {code?: unknown; data?: unknown; cause?: unknown};
    const code = numericCode(record.code);
    if (code !== undefined) codes.push(code);
    if (record.data && typeof record.data === "object") {
      const data = record.data as {originalError?: unknown; cause?: unknown};
      walk(data.originalError);
      walk(data);
    }
    walk(record.cause);
  };
  walk(error);
  return codes;
}

export function providerErrorText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const walk = (value: unknown) => {
    if (typeof value === "string") {
      if (value.trim()) parts.push(value.trim());
      return;
    }
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const record = value as {message?: unknown; shortMessage?: unknown; details?: unknown; data?: unknown; cause?: unknown};
    for (const key of ["shortMessage", "message", "details"] as const) {
      if (typeof record[key] === "string" && record[key].trim()) parts.push(record[key].trim());
    }
    if (record.data && typeof record.data === "object") {
      const data = record.data as {originalError?: unknown; message?: unknown};
      walk(data.originalError);
      if (typeof data.message === "string") walk(data.message);
    }
    walk(record.cause);
  };
  walk(error);
  return [...new Set(parts)].join(" ");
}

function errorCode(error: unknown): number | undefined {
  return providerErrorCodes(error)[0];
}

export function isUserRejection(error: unknown): boolean {
  if (providerErrorCodes(error).includes(4001)) return true;
  return /user rejected|user denied/i.test(providerErrorText(error));
}

export function isUnknownChainError(error: unknown): boolean {
  if (providerErrorCodes(error).includes(4902)) return true;
  return /unrecognized chain|wallet_addEthereumChain/i.test(providerErrorText(error));
}

export function isPendingWalletRequest(error: unknown): boolean {
  if (providerErrorCodes(error).includes(-32002)) return true;
  return /already pending|already processing/i.test(providerErrorText(error));
}

export interface MintFailure {
  message: string;
  detail: string;
}

/** Beginner-facing mint failure, plus the wallet's own words for diagnosis. */
export function explainMintFailure(error: unknown): MintFailure {
  const detail = providerErrorText(error);
  const codes = providerErrorCodes(error);
  if (isUserRejection(error)) {
    return {message: "You rejected the wallet request. No tokens were minted.", detail};
  }
  if (isPendingWalletRequest(error)) {
    return {message: "A wallet request is already open. Close it, then try the mint again. No tokens were minted.", detail};
  }
  if (/insufficient funds/i.test(detail)) {
    return {message: "Your wallet needs Base Sepolia ETH to pay for this transaction. No tokens were minted.", detail};
  }
  if (isUnknownChainError(error)) {
    return {message: "Switch your wallet to Base Sepolia before minting. No tokens were minted.", detail};
  }
  if (/revert|execution reverted/i.test(detail)) {
    return {message: `The token contract rejected the mint. ${detail} No tokens were minted.`, detail};
  }
  if (codes.includes(-32601) || codes.includes(4200)) {
    return {message: "This wallet cannot send the mint from the site. No tokens were minted.", detail};
  }
  if (codes.includes(-32603) || /internal json-rpc|http client error|network/i.test(detail)) {
    return {
      message: "The network request failed. Check that the wallet is on Base Sepolia, then try again. No tokens were minted.",
      detail,
    };
  }
  if (!detail) {
    return {message: "The wallet request failed. Nothing was minted.", detail: "The wallet returned no error message."};
  }
  return {message: `${detail} Nothing was minted.`, detail};
}

export function walletErrorMessage(error: unknown): string {
  return explainMintFailure(error).message;
}

/** Fresh, mutable chain params. A frozen object can make some wallets reject wallet_addEthereumChain. */
export function baseSepoliaAddParameter() {
  return {
    chainId: BASE_SEPOLIA_CHAIN_ID_HEX,
    chainName: BASE_SEPOLIA_WALLET_CHAIN.chainName,
    nativeCurrency: {
      name: BASE_SEPOLIA_WALLET_CHAIN.nativeCurrency.name,
      symbol: BASE_SEPOLIA_WALLET_CHAIN.nativeCurrency.symbol,
      decimals: BASE_SEPOLIA_WALLET_CHAIN.nativeCurrency.decimals,
    },
    rpcUrls: [...BASE_SEPOLIA_WALLET_CHAIN.rpcUrls],
    blockExplorerUrls: [...BASE_SEPOLIA_WALLET_CHAIN.blockExplorerUrls],
  };
}

/**
 * The exact eth_sendTransaction parameter for a 100-token public mint.
 * chainId is not inside the transaction object: MetaMask uses the selected network, which the caller has already checked.
 */
export function mintRpcTransaction(input: {from: Address; token: Address; amount?: bigint; gas?: bigint}):
  | {ok: true; method: "eth_sendTransaction"; params: [{from: Address; to: Address; data: Hex; value: "0x0"; gas?: Hex}]; chainId: number}
  | {ok: false; reason: string} {
  const built = buildMintTransaction({
    chainId: BASE_SEPOLIA_CHAIN_ID,
    token: input.token,
    recipient: input.from,
    amount: input.amount,
  });
  if (!built.ok) return built;
  const tx: {from: Address; to: Address; data: Hex; value: "0x0"; gas?: Hex} = {
    from: input.from,
    to: built.to,
    data: built.data,
    value: "0x0",
  };
  if (input.gas !== undefined) tx.gas = `0x${input.gas.toString(16)}` as Hex;
  return {ok: true, method: "eth_sendTransaction", params: [tx], chainId: BASE_SEPOLIA_CHAIN_ID};
}

/** Portfolio demo: 30 RXUSD and 30 RXETH of deposits, plus 5 RXUSD escrow and the 0.01 RXUSD keeper stake. */
export function demoBalanceCoversPortfolio(rxusd: bigint, rxeth: bigint): boolean {
  return rxusd >= parseEther("35.01") && rxeth >= parseEther("30");
}

/** Read the wallet's own chain. This is eth_chainId, not the label rendered by the page. */
export async function readWalletChainId(request: WalletRequest): Promise<number> {
  return chainIdToNumber(await request({method: "eth_chainId"}));
}

/**
 * Add Base Sepolia when the wallet does not know it, then switch, then read eth_chainId again.
 * Adding the network is not treated as a switch.
 */
async function chainAfter(request: WalletRequest): Promise<number> {
  try {
    return await readWalletChainId(request);
  } catch {
    return Number.NaN;
  }
}

function shouldAddChain(error: unknown): boolean {
  if (isUserRejection(error) || isPendingWalletRequest(error)) return false;
  // MetaMask wraps "chain not added" as -32603 with originalError 4902, and the same code when its
  // net_version check against the saved RPC fails. Adding the official chain is the recovery for both.
  return isUnknownChainError(error) || providerErrorCodes(error).includes(-32603);
}

export async function ensureBaseSepolia(request: WalletRequest): Promise<{ok: true; chainId: number} | {ok: false; reason: string}> {
  let chainId = await readWalletChainId(request);
  if (chainId === BASE_SEPOLIA_CHAIN_ID) return {ok: true, chainId};

  let switchError: unknown;
  try {
    await request({method: "wallet_switchEthereumChain", params: [{chainId: BASE_SEPOLIA_CHAIN_ID_HEX}]});
  } catch (error) {
    switchError = error;
  }
  // MetaMask can switch and still reject the promise when its follow-up net_version call fails.
  chainId = await chainAfter(request);
  if (chainId === BASE_SEPOLIA_CHAIN_ID) return {ok: true, chainId};
  if (switchError && isUserRejection(switchError)) return {ok: false, reason: walletErrorMessage(switchError)};
  if (switchError && isPendingWalletRequest(switchError)) return {ok: false, reason: walletErrorMessage(switchError)};

  if (switchError && shouldAddChain(switchError)) {
    try {
      await request({method: "wallet_addEthereumChain", params: [baseSepoliaAddParameter()]});
    } catch (addError) {
      chainId = await chainAfter(request);
      if (chainId === BASE_SEPOLIA_CHAIN_ID) return {ok: true, chainId};
      return {ok: false, reason: walletErrorMessage(addError)};
    }
    chainId = await chainAfter(request);
    if (chainId !== BASE_SEPOLIA_CHAIN_ID) {
      try {
        await request({method: "wallet_switchEthereumChain", params: [{chainId: BASE_SEPOLIA_CHAIN_ID_HEX}]});
      } catch (secondSwitch) {
        chainId = await chainAfter(request);
        if (chainId === BASE_SEPOLIA_CHAIN_ID) return {ok: true, chainId};
        return {ok: false, reason: walletErrorMessage(secondSwitch)};
      }
    }
  } else if (switchError) {
    return {ok: false, reason: walletErrorMessage(switchError)};
  }

  chainId = await readWalletChainId(request);
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) {
    return {
      ok: false,
      reason: `The wallet is still on chain ${chainId}, not Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}). The mint was not sent.`,
    };
  }
  return {ok: true, chainId};
}
