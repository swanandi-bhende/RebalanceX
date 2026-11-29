import {appendFile, mkdir, readFile} from "node:fs/promises";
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
  /** V2 portfolio id; present instead of `mandateId` for portfolio actions. */
  portfolioId?: string;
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

/**
 * Reads the JSONL transcript back, newest last. Used by the SDK's `history()` and by operators
 * auditing a run without the frontend.
 */
export async function readTxHistory(options: {file?: string; limit?: number} = {}): Promise<TxRecord[]> {
  const file = resolve(options.file ?? logFile);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return [];
  }
  const records: TxRecord[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as TxRecord);
    } catch {
      // A torn final line from a killed process must not hide the rest of the transcript.
    }
  }
  const limit = options.limit ?? records.length;
  return records.slice(Math.max(0, records.length - limit));
}

export function logger(agent: string) {
  const tag = `[keeper:${agent}]`;
  return {
    info: (message: string) => console.log(`${tag} ${message}`),
    warn: (message: string) => console.warn(`${tag} ${message}`),
    error: (message: string) => console.error(`${tag} ${message}`),
  };
}
