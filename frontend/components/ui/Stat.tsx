import type {ReactNode} from "react";

interface StatProps {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: string;
  className?: string;
}

/** Label-caps over a numeric value, with the unit set small and muted — as in the template's widget. */
export function Stat({label, value, unit, hint, className = ""}: StatProps) {
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <span className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">{label}</span>
      <div className="flex items-baseline gap-1">
        <span className="text-xl font-bold text-ink">{value}</span>
        {unit && <span className="text-xs font-medium text-ink-muted">{unit}</span>}
      </div>
      {hint && <span className="text-[11px] text-ink-muted/80">{hint}</span>}
    </div>
  );
}
