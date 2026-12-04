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

/**
 * Header role lines. A registry read that failed is reported as unavailable, never as "not
 * registered" or "no positions yet": the header must not invent a role state it could not read.
 */
export function walletKeeperRoleLabel(input: {loading: boolean; error: boolean; registered: boolean}): string {
  if (input.loading) return "Checking…";
  if (input.error) return "Unavailable";
  return input.registered ? "Registered" : "Not registered";
}

export function walletLpRoleLabel(input: {loading: boolean; error: boolean; count: number}): string {
  if (input.loading) return "Checking…";
  if (input.error) return "Unavailable";
  return input.count > 0
    ? `${input.count} position${input.count === 1 ? "" : "s"}`
    : "No positions yet";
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
