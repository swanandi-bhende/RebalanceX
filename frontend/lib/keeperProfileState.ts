export type KeeperProfileState =
  | "unconfigured"
  | "loading"
  | "error"
  | "not-registered"
  | "active"
  | "jailed"
  | "unknown";

export function keeperEligibilityLabel(input: {eligible?: boolean; loading: boolean; error: boolean}): string {
  if (input.loading) return "Checking eligibility";
  if (input.error || input.eligible === undefined) return "Eligibility unavailable";
  return input.eligible ? "Eligible" : "Not eligible";
}

export function walletMatchesAddress(wallet?: string, expected?: string): boolean {
  return Boolean(wallet && expected && wallet.toLowerCase() === expected.toLowerCase());
}

export function keeperProfileState(input: {
  configured: boolean;
  loading: boolean;
  error: boolean;
  status?: number;
}): KeeperProfileState {
  if (!input.configured) return "unconfigured";
  if (input.loading) return "loading";
  if (input.error) return "error";
  if (input.status === 0) return "not-registered";
  if (input.status === undefined) return "unknown";
  if (input.status === 1) return "active";
  if (input.status === 2) return "jailed";
  return "unknown";
}
