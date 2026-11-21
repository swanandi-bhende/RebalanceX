import {NextResponse} from "next/server";
import {createPublicClient, http, type Address, type Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";

/**
 * Local development signer for the anvil demo.
 *
 * The key deliberately never reaches the browser bundle: the client connector posts signing
 * requests here and receives only a hash or signature. Three independent gates must all pass:
 *
 *  1. `NODE_ENV === "development"` — a production build returns 404, whatever the other flags say;
 *  2. `NEXT_PUBLIC_ENABLE_LOCAL_WALLET === "1"` — only the local environment script sets it;
 *  3. both the request host and the configured RPC must be loopback — a non-local chain can never
 *     be signed for, even if a stray key is present.
 *
 * The key itself is read from `ANVIL_LOCAL_WALLET_KEY`, which is not a `NEXT_PUBLIC_*` variable, so
 * it is never inlined into client output.
 */

export const dynamic = "force-dynamic";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SIGNING_METHODS = new Set(["eth_sendTransaction", "personal_sign", "eth_signTypedData_v4"]);

interface LocalContext {
  account: ReturnType<typeof privateKeyToAccount>;
  rpcUrl: string;
  chainId: number;
}

function localContext(): LocalContext | null {
  if (process.env.NODE_ENV !== "development") return null;
  if (process.env.NEXT_PUBLIC_ENABLE_LOCAL_WALLET !== "1") return null;

  const key = process.env.ANVIL_LOCAL_WALLET_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) return null;

  const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL ?? "";
  const chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? 0);
  if (!rpcUrl || !Number.isInteger(chainId) || chainId <= 0) return null;

  let rpcHost: string;
  try {
    rpcHost = new URL(rpcUrl).hostname;
  } catch {
    return null;
  }
  if (!LOCAL_HOSTS.has(rpcHost)) return null;

  return {account: privateKeyToAccount(key as Hex), rpcUrl, chainId};
}

function isLoopbackRequest(request: Request): boolean {
  let urlHost: string;
  try {
    urlHost = new URL(request.url).hostname;
  } catch {
    return false;
  }
  const headerHost = request.headers.get("host")?.split(":")[0];
  return LOCAL_HOSTS.has(urlHost) && (!headerHost || LOCAL_HOSTS.has(headerHost));
}

const denied = () => NextResponse.json({error: "local wallet disabled"}, {status: 404});

export async function GET(request: Request) {
  const context = localContext();
  if (!context || !isLoopbackRequest(request)) return denied();
  return NextResponse.json({address: context.account.address, chainId: context.chainId});
}

export async function POST(request: Request) {
  const context = localContext();
  if (!context || !isLoopbackRequest(request)) return denied();

  let body: {method?: string; params?: unknown};
  try {
    body = (await request.json()) as {method?: string; params?: unknown};
  } catch {
    return NextResponse.json({error: "invalid body"}, {status: 400});
  }

  const {method, params} = body;
  if (!method || !SIGNING_METHODS.has(method)) {
    return NextResponse.json({error: `method ${method ?? "missing"} is not allowed`}, {status: 400});
  }

  const client = createPublicClient({transport: http(context.rpcUrl)});
  const account = context.account;

  try {
    if (method === "eth_sendTransaction") {
      const [tx] = (params ?? []) as [Record<string, string | undefined>?];
      if (!tx) return NextResponse.json({error: "missing transaction"}, {status: 400});
      if (tx.chainId && Number(BigInt(tx.chainId)) !== context.chainId) {
        return NextResponse.json({error: "transaction targets a different chain"}, {status: 400});
      }
      if (tx.from && (tx.from as Address).toLowerCase() !== account.address.toLowerCase()) {
        return NextResponse.json({error: "transaction from a different account"}, {status: 400});
      }

      const to = tx.to as Address | undefined;
      const data = tx.data as Hex | undefined;
      const value = tx.value ? BigInt(tx.value) : 0n;
      const nonce = tx.nonce ? Number(BigInt(tx.nonce)) : await client.getTransactionCount({address: account.address});
      // The estimate is still run, because it surfaces a revert before anything is signed. It is not a
      // safe gas limit here: `executeProposal` catches an inner revert around the vault, so the
      // estimator settles on a limit at which that inner call runs out of gas and the outer call
      // still returns. Gas is free on the local chain, so give the transaction a generous ceiling.
      const estimate = await client.estimateGas({account: account.address, to, value, data});
      const requested = tx.gas ? BigInt(tx.gas) : 0n;
      const localCeiling = 3_000_000n;
      const buffered = (estimate * 15n) / 10n;
      const gas = [requested, buffered, localCeiling].reduce((largest, candidate) =>
        candidate > largest ? candidate : largest,
      );
      const fees = await client.estimateFeesPerGas();

      const serialized = await account.signTransaction({
        chainId: context.chainId,
        to,
        data,
        value,
        nonce,
        gas: gas < 21_000n ? 21_000n : gas,
        type: "eip1559",
        maxFeePerGas: tx.maxFeePerGas ? BigInt(tx.maxFeePerGas) : fees.maxFeePerGas,
        maxPriorityFeePerGas: tx.maxPriorityFeePerGas ? BigInt(tx.maxPriorityFeePerGas) : fees.maxPriorityFeePerGas,
      });
      const hash = await client.sendRawTransaction({serializedTransaction: serialized});
      return NextResponse.json({result: hash});
    }

    if (method === "personal_sign") {
      const [message] = (params ?? []) as [Hex];
      return NextResponse.json({result: await account.signMessage({message: {raw: message}})});
    }

    const [, json] = (params ?? []) as [Address, string];
    const typed = JSON.parse(json) as {
      domain: Record<string, unknown>;
      types: Record<string, unknown>;
      primaryType: string;
      message: Record<string, unknown>;
    };
    delete typed.types.EIP712Domain;
    return NextResponse.json({result: await account.signTypedData(typed as never)});
  } catch (error) {
    return NextResponse.json(
      {error: error instanceof Error ? (error as Error & {shortMessage?: string}).shortMessage ?? error.message : String(error)},
      {status: 400},
    );
  }
}
