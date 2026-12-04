export type PortfolioDiscoveryState = "unconfigured" | "loading" | "error" | "empty" | "ready";

export function portfolioDiscoveryState(input: {
  configured: boolean;
  loading: boolean;
  error: boolean;
  ids: readonly string[];
}): PortfolioDiscoveryState {
  if (!input.configured) return "unconfigured";
  if (input.error) return "error";
  if (input.loading) return "loading";
  return input.ids.length > 0 ? "ready" : "empty";
}
