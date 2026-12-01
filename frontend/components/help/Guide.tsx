import type {ReactNode} from "react";

import {GLOSSARY, type GlossaryId} from "@/lib/glossary";

export function Term({id, children}: {id: GlossaryId; children?: ReactNode}) {
  const term = GLOSSARY[id];
  return (
    <abbr title={term.body} className="cursor-help underline decoration-dotted decoration-ink-muted/50 underline-offset-4">
      {children ?? term.label}
    </abbr>
  );
}

export function PageGuide({
  children,
  steps,
  terms,
}: {
  children?: ReactNode;
  steps?: {title: string; body: string}[];
  terms?: GlossaryId[];
}) {
  return (
    <section className="flex flex-col gap-4">
      {children && <div className="max-w-3xl text-sm leading-relaxed text-ink-muted">{children}</div>}
      {steps && steps.length > 0 && (
        <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.title} className="rounded-xl border border-line bg-card p-4">
              <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Step {index + 1}</p>
              <p className="mt-1 text-sm font-medium text-ink">{step.title}</p>
              <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">{step.body}</p>
            </li>
          ))}
        </ol>
      )}
      {terms && terms.length > 0 && (
        <details className="rounded-xl border border-line bg-panel px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium text-ink">How these words are used</summary>
          <dl className="mt-3 grid gap-3 sm:grid-cols-2">
            {terms.map((id) => (
              <div key={id}>
                <dt className="text-[12px] font-semibold text-ink">{GLOSSARY[id].label}</dt>
                <dd className="text-[12px] leading-relaxed text-ink-muted">{GLOSSARY[id].body}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}
