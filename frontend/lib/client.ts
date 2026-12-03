import {createPublicClient} from "viem";

import {publicRpcTransport, supportedChain} from "./chain";

/** Read-only client for receipts and direct reads outside React Query. */
export const publicClient = createPublicClient({
  chain: supportedChain,
  transport: publicRpcTransport,
});
