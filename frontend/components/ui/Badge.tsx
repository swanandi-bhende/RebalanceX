import type {ReactNode} from "react";

export type Tone = "neutral" | "positive" | "warning" | "negative" | "accent";

const tones: Record<Tone, string> = {
  neutral: "bg-surface-variant text-on-surface-variant border-line",
  positive: "bg-emerald-500/12 text-emerald-800 border-emerald-500/25",
  warning: "bg-amber-500/12 text-amber-800 border-amber-500/25",
  negative: "bg-error-container text-on-error-container border-error/25",
  accent: "bg-primary text-on-primary border-primary",
};

export function Badge({children, tone = "neutral", className = ""}: {children: ReactNode; tone?: Tone; className?: string}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

const statusTones: Record<string, Tone> = {
  active: "positive",
  open: "positive",
  executed: "positive",
  confirmed: "positive",
  selected: "warning",
  pending: "warning",
  paused: "warning",
  submitted: "neutral",
  expired: "neutral",
  closed: "neutral",
  cancelled: "neutral",
  failed: "negative",
  rejected: "negative",
  jailed: "negative",
  exiting: "warning",
  initializing: "neutral",
};

export function StatusBadge({status, className = ""}: {status: string; className?: string}) {
  return (
    <Badge tone={statusTones[status.toLowerCase()] ?? "neutral"} className={className}>
      {status}
    </Badge>
  );
}
