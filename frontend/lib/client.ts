import {createPublicClient, http} from "viem";

import {supportedChain} from "./chain";
import {publicEnv} from "./env";

/** Read-only client for receipts and direct reads outside React Query. */
export const publicClient = createPublicClient({
  chain: supportedChain,
  transport: http(publicEnv.rpcUrl),
});
