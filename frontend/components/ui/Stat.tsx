import type {ReactNode} from "react";

interface StatProps {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: string;
  className?: string;
}

export function Stat({label, value, unit, hint, className = ""}: StatProps) {
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <span className="text-sm font-medium text-ink-muted">{label}</span>
      <div className="flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tracking-tight text-ink">{value}</span>
        {unit && <span className="text-sm font-medium text-ink-muted">{unit}</span>}
      </div>
      {hint && <span className="text-sm leading-relaxed text-ink-muted">{hint}</span>}
    </div>
  );
}
