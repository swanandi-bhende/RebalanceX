import type {ReactNode} from "react";

interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  aside?: ReactNode;
}

/** Page-level hero: eyebrow caps, display title, muted lede, optional actions or provenance badge. */
export function PageHeader({eyebrow, title, description, actions, aside}: PageHeaderProps) {
  return (
    <header className="grid grid-cols-1 gap-8 border-b border-line pb-10 lg:grid-cols-12 lg:items-end">
      <div className="lg:col-span-8">
        {eyebrow && <p className="mb-4 text-label-caps uppercase text-ink-muted">{eyebrow}</p>}
        <h1 className="text-h2 text-ink">{title}</h1>
        {description && <p className="mt-4 max-w-2xl text-body-lg text-ink-muted">{description}</p>}
      </div>
      {(actions || aside) && (
        <div className="flex flex-wrap items-center justify-start gap-3 lg:col-span-4 lg:justify-end">{actions ?? aside}</div>
      )}
    </header>
  );
}
