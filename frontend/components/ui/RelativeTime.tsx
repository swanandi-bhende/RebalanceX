"use client";

import {useMounted} from "@/hooks/useMounted";
import {countdown, relativeTime} from "@/lib/format";

interface RelativeTimeProps {
  unix?: number | null;
  mode?: "ago" | "countdown";
}

/**
 * Time-relative text is computed from `Date.now()`, so rendering it during SSR guarantees a mismatch.
 * It renders a stable placeholder until the client has mounted.
 */
export function RelativeTime({unix, mode = "ago"}: RelativeTimeProps) {
  const mounted = useMounted();
  if (!mounted) return <>—</>;
  return <>{mode === "countdown" ? countdown(unix) : relativeTime(unix)}</>;
}
