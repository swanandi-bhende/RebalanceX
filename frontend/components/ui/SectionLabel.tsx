import type {ReactNode} from "react";

/** A sentence-case section heading. Uppercase kickers are reserved for the page eyebrow. */
export function SectionLabel({children}: {children: ReactNode}) {
  return <h2 className="mb-6 text-section tracking-tight text-ink">{children}</h2>;
}
