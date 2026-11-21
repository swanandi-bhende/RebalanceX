/** The template's module marker: a caps pill followed by a hairline rule to the edge of the column. */
export function SectionLabel({children}: {children: React.ReactNode}) {
  return (
    <div className="mb-8 flex items-center gap-4">
      <span className="rounded-full bg-surface-variant px-3 py-1 text-label-caps uppercase text-ink">{children}</span>
      <div className="h-px flex-grow bg-line opacity-60" />
    </div>
  );
}
