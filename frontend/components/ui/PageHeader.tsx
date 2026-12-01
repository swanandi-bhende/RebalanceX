import type {ReactNode} from "react";

interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  aside?: ReactNode;
}

export function PageHeader({eyebrow, title, description, actions, aside}: PageHeaderProps) {
  return (
    <header className="grid grid-cols-1 gap-6 border-b border-line pb-8 lg:grid-cols-12 lg:items-end">
      <div className="lg:col-span-8">
        {eyebrow && <p className="mb-3 text-sm font-medium text-ink-muted">{eyebrow}</p>}
        <h1 className="text-page-title text-ink">{title}</h1>
        {description && <p className="mt-4 max-w-3xl text-base leading-relaxed text-ink-muted">{description}</p>}
      </div>
      {(actions || aside) && (
        <div className="flex flex-wrap items-center justify-start gap-3 lg:col-span-4 lg:justify-end">{actions ?? aside}</div>
      )}
    </header>
  );
}
