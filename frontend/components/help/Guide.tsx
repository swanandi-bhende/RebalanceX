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
    <section className="flex flex-col gap-6">
      {children && <div className="max-w-3xl text-base leading-relaxed text-ink-muted">{children}</div>}
      {steps && steps.length > 0 && (
        <ol className="grid grid-cols-1 gap-x-10 gap-y-5 md:grid-cols-2 xl:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.title} className="flex gap-4">
              <span className="mt-0.5 text-sm font-semibold text-ink-muted">{index + 1}</span>
              <div>
                <p className="text-base font-semibold text-ink">{step.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-ink-muted">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
      {terms && terms.length > 0 && (
        <details className="max-w-3xl">
          <summary className="cursor-pointer text-sm font-medium text-ink">Words used on this page</summary>
          <dl className="mt-4 grid gap-4 sm:grid-cols-2">
            {terms.map((id) => (
              <div key={id}>
                <dt className="text-sm font-semibold text-ink">{GLOSSARY[id].label}</dt>
                <dd className="mt-1 text-sm leading-relaxed text-ink-muted">{GLOSSARY[id].body}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}
