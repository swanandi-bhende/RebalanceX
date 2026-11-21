import {hasAddress} from "./env";

/**
 * Identity labels for the three demo keeper wallets.
 *
 * Alpha, Beta and Gamma are three separate on-chain keeper identities, each with its own wallet,
 * stake and reputation counters. They are driven by the bundled strategy scripts on this local chain
 * — they are demo agents, not independent production operators, and the UI says so wherever it
 * labels them.
 */

const configured: {name: string; address?: string}[] = [
  {name: "Alpha", address: process.env.NEXT_PUBLIC_KEEPER_ALPHA_ADDRESS},
  {name: "Beta", address: process.env.NEXT_PUBLIC_KEEPER_BETA_ADDRESS},
  {name: "Gamma", address: process.env.NEXT_PUBLIC_KEEPER_GAMMA_ADDRESS},
];

export const demoKeepers = configured
  .filter((entry) => hasAddress(entry.address ?? null))
  .map((entry) => ({name: entry.name, address: (entry.address as string).toLowerCase() as `0x${string}`}));

export function keeperName(address?: string | null): string | null {
  if (!address) return null;
  return demoKeepers.find((keeper) => keeper.address === address.toLowerCase())?.name ?? null;
}

export const DEMO_KEEPER_NOTE =
  "Alpha, Beta and Gamma are three demo keeper wallets driven by the bundled strategy scripts on this local chain. They are separate on-chain identities with their own stake and counters — not independent production operators.";

export const DEMO_KEEPER_SHORT = "Demo keeper wallets — not independent production operators.";
