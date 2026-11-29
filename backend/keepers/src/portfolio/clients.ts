import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  type Abi,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import {privateKeyToAccount, type PrivateKeyAccount} from "viem/accounts";

/**
 * Chain access and signing, kept out of strategy code.
 *
 * A keeper process owns exactly one wallet: the account is derived here from one
 * `KEEPER_*_PRIVATE_KEY`, and nothing in this module accepts, reads or logs an LP key. There is no
 * transfer/approve/withdraw helper either — the SDK only signs the five round actions the
 * coordinator accepts from a keeper.
 */
export function defineKeeperChain(chainId: number, rpcUrl: string): Chain {
  return {
    id: chainId,
    name: `rebalancex-${chainId}`,
    nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
    rpcUrls: {default: {http: [rpcUrl]}},
  } as Chain;
}

export function createReadClient(rpcUrl: string, chain: Chain): PublicClient {
  return createPublicClient({chain, transport: http(rpcUrl, {timeout: 20_000, retryCount: 2})});
}

export interface SigningContext {
  account: PrivateKeyAccount;
  walletClient: WalletClient;
  address: Address;
}

export function createSigner(privateKey: Hex, chain: Chain, rpcUrl: string): SigningContext {
  const account = privateKeyToAccount(privateKey);
  const walletClient = createWalletClient({
    account,
    chain,
    transport: http(rpcUrl, {timeout: 20_000, retryCount: 0}),
  });
  return {account, walletClient, address: account.address};
}

export interface KeeperClients extends SigningContext {
  publicClient: PublicClient;
}

export function createKeeperClients(privateKey: Hex, chain: Chain, rpcUrl: string): KeeperClients {
  return {...createSigner(privateKey, chain, rpcUrl), publicClient: createReadClient(rpcUrl, chain)};
}

export interface SendRequest {
  to: Address;
  abi: readonly unknown[];
  functionName: string;
  args: readonly unknown[];
  /** Multiplies the node's gas estimate; a portfolio execution is a multi-leg batch. */
  gasMultiplier?: bigint;
}

export interface SendResult {
  hash: Hex;
  status: "success" | "reverted";
}

/**
 * Serialises every transaction of one wallet and hands out a locally tracked nonce.
 *
 * Two keepers never share a wallet, and one agent never fires two calls at once: each send waits for
 * the previous one, so a burst of matches cannot reuse a nonce. The chain's `pending` count is still
 * the floor, so an out-of-band transaction (a manual top-up, say) cannot desynchronise the lane. If a
 * send fails the cached nonce is dropped and re-read, because a rejected broadcast may or may not
 * have consumed it.
 */
export class NonceLane {
  private tail: Promise<unknown> = Promise.resolve();
  private cachedNonce: number | null = null;

  constructor(
    private readonly publicClient: PublicClient,
    private readonly clients: SigningContext,
  ) {}

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async send(request: SendRequest): Promise<SendResult> {
    return this.enqueue(async () => {
      const data = encodeFunctionData({abi: request.abi as Abi, functionName: request.functionName, args: request.args} as never);
      try {
        const estimate = await this.publicClient.estimateGas({
          account: this.clients.account,
          to: request.to,
          data,
        });
        const pending = await this.publicClient.getTransactionCount({
          address: this.clients.address,
          blockTag: "pending",
        });
        const nonce = this.cachedNonce === null ? pending : Math.max(pending, this.cachedNonce);
        const hash = await this.clients.walletClient.sendTransaction({
          account: this.clients.account,
          chain: this.clients.walletClient.chain,
          to: request.to,
          data,
          gas: estimate * (request.gasMultiplier ?? 2n),
          nonce,
        });
        this.cachedNonce = nonce + 1;

        const receipt = await this.publicClient.waitForTransactionReceipt({hash, timeout: 90_000});
        return {hash, status: receipt.status === "success" ? "success" : "reverted"};
      } catch (error) {
        this.cachedNonce = null;
        throw error;
      }
    });
  }
}
