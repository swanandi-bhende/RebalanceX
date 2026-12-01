import type {ReactNode} from "react";

interface EmptyStateProps {
  icon?: string;
  title: string;
  description?: string;
  action?: ReactNode;
}

export function EmptyState({icon = "inbox", title, description, action}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line bg-card px-6 py-14 text-center">
      <span className="material-symbols-outlined text-3xl text-ink-muted/60">{icon}</span>
      <p className="text-h3 text-[18px] text-ink">{title}</p>
      {description && <p className="max-w-md text-base leading-relaxed text-ink-muted">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
