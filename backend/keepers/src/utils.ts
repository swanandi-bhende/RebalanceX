import {appendFile, mkdir} from "node:fs/promises";
import {dirname, resolve} from "node:path";

export function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/** Retries transient RPC failures with exponential backoff. */
export async function withRetry<T>(
  label: string,
  fn: () => Promise<T>,
  attempts = 4,
  baseDelayMs = 500,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      const delay = baseDelayMs * 2 ** (attempt - 1);
      console.warn(`[retry] ${label} failed (attempt ${attempt}/${attempts}), retrying in ${delay}ms`);
      await sleep(delay);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const details = error as Error & {shortMessage?: string; details?: string};
    return details.shortMessage ?? details.message;
  }
  return String(error);
}

export interface TxRecord {
  ts: string;
  agent: string;
  action: string;
  status: "sent" | "confirmed" | "failed" | "skipped" | "dry-run";
  mandateId?: string;
  roundId?: string;
  hash?: string;
  detail?: string;
}

const logFile = resolve(process.env.KEEPER_LOG_FILE ?? ".data/keeper-transactions.jsonl");

/** Appends one JSON line per action so a demo run leaves an auditable transcript. */
export async function recordTx(record: TxRecord): Promise<void> {
  await mkdir(dirname(logFile), {recursive: true});
  await appendFile(logFile, `${JSON.stringify(record)}\n`, "utf8");
}

export function logger(agent: string) {
  const tag = `[keeper:${agent}]`;
  return {
    info: (message: string) => console.log(`${tag} ${message}`),
    warn: (message: string) => console.warn(`${tag} ${message}`),
    error: (message: string) => console.error(`${tag} ${message}`),
  };
}
