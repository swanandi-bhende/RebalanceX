export type ReceiptOutcome = "confirmed" | "failed" | "pending";

export function receiptOutcome(status?: string): ReceiptOutcome {
  if (status === "success") return "confirmed";
  if (status === "reverted") return "failed";
  return "pending";
}

export function receiptUnavailableMessage(details: string): string {
  return `The transaction was submitted, but its receipt is not available yet. Check the explorer before retrying. ${details}`;
}
