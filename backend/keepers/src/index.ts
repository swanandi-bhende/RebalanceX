import {privateKeyToAccount} from "viem/accounts";
import type {Hex} from "viem";

const AGENTS = ["ALPHA", "BETA", "GAMMA"] as const;

function keeperKey(agent: (typeof AGENTS)[number]): Hex | null {
  const value = process.env[`KEEPER_${agent}_PRIVATE_KEY`];
  if (!value) return null;
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`KEEPER_${agent}_PRIVATE_KEY must be a 32-byte hex private key`);
  }
  return value as Hex;
}

const configured = AGENTS.flatMap((agent) => {
  const key = keeperKey(agent);
  return key ? [{agent, address: privateKeyToAccount(key).address}] : [];
});

for (const {agent, address} of configured) {
  console.log(`[keeper:${agent.toLowerCase()}] ${address}`);
}

if (configured.length === 0) {
  console.log("[keepers] no keeper keys configured — set KEEPER_ALPHA_PRIVATE_KEY and friends in .env");
}
console.log(`[keepers] ${configured.length}/${AGENTS.length} agents configured (monitoring not implemented yet)`);
