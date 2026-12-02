/**
 * Allow-list for the read API. The response echoes one request origin. It never sends `*`.
 * API_CORS_ORIGIN is a comma-separated list of exact origins, for example
 * `http://localhost:3000,https://rebalancex.vercel.app`.
 */
export function resolveCorsOrigin(configured: string, requestOrigin: string | undefined): string | null {
  const allowed = configured
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (allowed.includes("*")) {
    throw new Error("API_CORS_ORIGIN must list exact origins. A wildcard is not allowed.");
  }
  if (!requestOrigin) return null;
  return allowed.includes(requestOrigin) ? requestOrigin : null;
}

export function corsHeaders(configured: string, requestOrigin: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    "access-control-allow-methods": "GET,OPTIONS",
    "access-control-allow-headers": "content-type",
    vary: "Origin",
    "cache-control": "no-store",
  };
  const origin = resolveCorsOrigin(configured, requestOrigin);
  if (origin) headers["access-control-allow-origin"] = origin;
  return headers;
}
