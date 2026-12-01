const statusLabel: Record<string, string> = {
  pending: "Not started",
  running: "Waiting for confirmation",
  done: "Confirmed",
  failed: "Failed",
  skipped: "Not needed",
};

export function TransactionSteps({
  steps,
  progress,
}: {
  steps: {key: string; label: string; detail: string}[];
  progress: Record<string, {status?: string; error?: string | null} | undefined>;
}) {
  return (
    <ol className="mb-6 space-y-3">
      {steps.map((step, index) => {
        const status = progress[step.key]?.status ?? "pending";
        const tone =
          status === "done" ? "text-emerald-800" : status === "failed" ? "text-error" : "text-ink";
        return (
          <li key={step.key} className="rounded-xl bg-panel/70 px-4 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <p className={`text-base font-medium ${tone}`}>
                {index + 1}. {step.label}
              </p>
              <p className={`shrink-0 text-sm ${tone}`}>{statusLabel[status] ?? status}</p>
            </div>
            {status !== "skipped" && (
              <details className="mt-1">
                <summary className="cursor-pointer text-sm text-ink-muted">What this step does</summary>
                <p className="mt-1 text-sm leading-relaxed text-ink-muted">{step.detail}</p>
              </details>
            )}
            {progress[step.key]?.error && (
              <p className="mt-2 text-sm text-error">{progress[step.key]?.error}</p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
