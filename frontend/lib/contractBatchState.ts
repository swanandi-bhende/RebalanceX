export type ContractBatchState = "loading" | "error" | "ready";

export function contractBatchState(input: {
  loading: boolean;
  error: boolean;
  required: number;
  results?: readonly {status?: string}[];
}): ContractBatchState {
  if (input.error) return "error";
  if (!input.results) return input.loading ? "loading" : "error";
  if (input.results.length !== input.required) return input.loading ? "loading" : "error";
  if (input.results.some((result) => result.status !== "success")) return "error";
  return "ready";
}
