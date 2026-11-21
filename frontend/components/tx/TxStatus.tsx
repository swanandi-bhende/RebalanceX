import {explorerTxUrl, shortAddress} from "@/lib/format";
import type {TxStatus as Status} from "@/hooks/useContractWrite";

const copy: Record<Status, string> = {
  idle: "",
  signing: "Confirm in your wallet…",
  pending: "Waiting for the transaction…",
  confirmed: "Confirmed onchain",
  failed: "Transaction failed",
};

/** Inline lifecycle feedback for a write: wallet prompt, pending, confirmed (with explorer link), failed. */
export function TxStatus({
  status,
  hash,
  error,
}: {
  status: Status;
  hash: string | null;
  error: string | null;
}) {
  if (status === "idle") return null;

  const href = explorerTxUrl(hash);

  return (
    <div className="flex flex-wrap items-center gap-2 text-[12px]">
      <span
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
          status === "failed"
            ? "border-error/25 bg-error-container text-on-error-container"
            : status === "confirmed"
              ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-800"
              : "border-line bg-surface-variant text-ink-muted"
        }`}
      >
        {status !== "failed" && status !== "confirmed" && (
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-muted" />
        )}
        {copy[status]}
      </span>
      {hash &&
        (href ? (
          <a
            className="font-mono text-ink-muted underline decoration-line underline-offset-2 hover:text-ink"
            href={href}
            target="_blank"
            rel="noreferrer"
          >
            {shortAddress(hash, 6)}
          </a>
        ) : (
          <span className="font-mono text-ink-muted">{shortAddress(hash, 6)}</span>
        ))}
      {error && <span className="text-ink-muted">{error}</span>}
    </div>
  );
}
