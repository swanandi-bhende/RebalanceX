import type {ReactNode} from "react";

interface CardProps {
  children: ReactNode;
  className?: string;
  /** Enables the template's hover treatment: soft shadow plus an accent wash. */
  interactive?: boolean;
  wash?: "indigo" | "emerald" | "neutral" | "none";
}

const washes: Record<NonNullable<CardProps["wash"]>, string> = {
  indigo: "bg-gradient-to-br from-indigo-500/10 to-purple-500/20",
  emerald: "bg-gradient-to-br from-emerald-500/10 to-teal-500/20",
  neutral: "bg-gradient-to-br from-transparent to-surface-variant/40",
  none: "",
};

/** Card surface: 24px radius, hairline border, near-white fill — straight from the reference. */
export function Card({children, className = "", interactive = false, wash = "none"}: CardProps) {
  return (
    <div
      className={`relative overflow-hidden rounded-2xl border border-line bg-card ${
        interactive ? "group transition-shadow hover:shadow-sm" : ""
      } ${className}`}
    >
      {wash !== "none" && (
        <div
          className={`pointer-events-none absolute inset-0 opacity-40 transition-opacity group-hover:opacity-60 ${washes[wash]}`}
        />
      )}
      <div className="relative">{children}</div>
    </div>
  );
}

interface PanelProps {
  children: ReactNode;
  className?: string;
}

/** Large tonal panel: 28px radius on the warmer `panel` fill, used for hero and section blocks. */
export function Panel({children, className = ""}: PanelProps) {
  return (
    <div className={`relative overflow-hidden rounded-3xl border border-line bg-panel ${className}`}>{children}</div>
  );
}
