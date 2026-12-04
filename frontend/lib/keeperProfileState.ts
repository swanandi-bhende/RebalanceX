import {formatTokenAmount} from "./format";

export type KeeperProfileState =
  | "unconfigured"
  | "loading"
  | "error"
  | "not-registered"
  | "active"
  | "jailed"
  | "unknown";

/**
 * Onboarding states a keeper can see. `Registered, stake below the minimum` is its own state: the
 * registry reports `isEligible()` separately from registration, so a registered wallet that cannot
 * act must not look like a wallet that never registered.
 */
export type KeeperOnboardingState =
  | "unconfigured"
  | "loading"
  | "error"
  | "not-registered"
  | "insufficient-stake"
  | "not-eligible"
  | "eligible"
  | "jailed"
  | "unknown";

export function keeperOnboardingState(input: {
  configured: boolean;
  loading: boolean;
  error: boolean;
  status?: number;
  eligible?: boolean;
  stake?: bigint;
  minStake?: bigint;
}): KeeperOnboardingState {
  if (!input.configured) return "unconfigured";
  if (input.loading) return "loading";
  if (input.error) return "error";
  if (input.status === undefined) return "unknown";
  if (input.status === 0) return "not-registered";
  if (input.status === 2) return "jailed";
  if (input.status !== 1) return "unknown";
  if (input.eligible === undefined) return "unknown";
  if (input.eligible) return "eligible";
  if (
    input.stake !== undefined &&
    input.minStake !== undefined &&
    input.stake < input.minStake
  ) {
    return "insufficient-stake";
  }
  return "not-eligible";
}

/** One keeper profile, as `useKeeperProfile` returns it, to the onboarding state. */
export function keeperOnboardingFromProfile(
  profile: {
    isLoading: boolean;
    error: unknown;
    eligible?: boolean;
    minStake?: bigint;
    record?: {status: number; availableStake: bigint; lockedStake: bigint};
  },
  configured: boolean,
): KeeperOnboardingState {
  return keeperOnboardingState({
    configured,
    loading: profile.isLoading,
    error: Boolean(profile.error),
    status: profile.record?.status,
    eligible: profile.eligible,
    stake: profile.record
      ? profile.record.availableStake + profile.record.lockedStake
      : undefined,
    minStake: profile.minStake,
  });
}

export function keeperOnboardingLabel(state: KeeperOnboardingState): string {
  switch (state) {
    case "unconfigured":
      return "Registry not configured";
    case "loading":
      return "Checking registration";
    case "error":
      return "Registration unavailable";
    case "not-registered":
      return "Not registered";
    case "insufficient-stake":
      return "Registered, stake below the minimum";
    case "not-eligible":
      return "Registered, not eligible";
    case "eligible":
      return "Registered and eligible";
    case "jailed":
      return "Jailed";
    default:
      return "Registration unknown";
  }
}

/** What to do next. It never promises performance, uptime or rewards. */
export function keeperOnboardingHint(input: {
  state: KeeperOnboardingState;
  symbol: string;
  minStake?: bigint;
  decimals?: number;
}): string {
  const minimum =
    input.minStake === undefined
      ? null
      : `${formatTokenAmount(input.minStake, input.decimals ?? 18, 2)} ${input.symbol}`;
  const atLeast = minimum ? `at least ${minimum}` : "the registry minimum";
  switch (input.state) {
    case "eligible":
      return "This wallet can submit a plan while a round is open; the coordinator still rechecks every value.";
    case "insufficient-stake":
      return `Top up to ${atLeast} and the registry can report this wallet as eligible. Registered is not the same as eligible.`;
    case "not-eligible":
      return `The registry reports this wallet as registered but not eligible${minimum ? `; its minimum stake is ${minimum}` : ""}.`;
    case "not-registered":
      return `Register and stake ${atLeast}. Execution stays disabled until the registry reports eligibility.`;
    case "jailed":
      return "A jailed keeper cannot submit or execute until the registry restores it.";
    case "error":
      return "The registry did not answer, so this page claims no role. Retry before approving a stake.";
    case "loading":
      return "Reading the registry; this page claims no role until it answers.";
    case "unconfigured":
      return "This build has no keeper registry address, so registration is unavailable.";
    default:
      return "The registry returned no keeper record for this wallet, so its role is unknown.";
  }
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
