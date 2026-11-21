import type {Envelope} from "@/lib/types";

import {Badge} from "./Badge";

interface SourceBadgeProps {
  source: "live" | "sample";
  envelope?: Envelope<unknown>;
}

/**
 * Provenance, made impossible to miss: live chain data, live index data, or sample fixtures.
 * A stale index is called out separately so a fallback number is never mistaken for current state.
 */
export function SourceBadge({source, envelope}: SourceBadgeProps) {
  if (source === "sample") {
    return <Badge tone="warning">Sample data</Badge>;
  }

  const where = envelope?.source === "index" ? "Index" : "Onchain";
  return (
    <span className="inline-flex items-center gap-2">
      <Badge tone="positive">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
        {where}
      </Badge>
      {envelope?.stale && <Badge tone="warning">Stale</Badge>}
    </span>
  );
}
