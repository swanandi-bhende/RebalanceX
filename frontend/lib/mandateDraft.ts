import type {Address, Hex} from "viem";

/**
 * Durable form state for the create-mandate flow.
 *
 * Only the inputs and the generated mandate id are stored — never step completion. Resume progress
 * is re-derived from chain state, so a persisted draft cannot claim a step that never mined.
 */

export interface CreateMandateForm {
  requireTickContainment: string;
  targetWidth: string;
  minWidth: string;
  maxWidth: string;
  maxCenterDeviation: string;
  triggerBufferTicks: string;
  maxTickDrift: string;
  maxSlippageBps: string;
  maxKeeperReward: string;
  escrowAmount: string;
  cooldownSeconds: string;
  proposalWindowSeconds: string;
  widthWeight: string;
  centerWeight: string;
  rewardWeight: string;
}

export const initialMandateForm: CreateMandateForm = {
  requireTickContainment: "false",
  targetWidth: "1200",
  minWidth: "600",
  maxWidth: "2400",
  maxCenterDeviation: "300",
  triggerBufferTicks: "120",
  maxTickDrift: "60",
  maxSlippageBps: "100",
  maxKeeperReward: "1",
  escrowAmount: "5",
  cooldownSeconds: "60",
  proposalWindowSeconds: "45",
  widthWeight: "250000",
  centerWeight: "250000",
  rewardWeight: "500000",
};

export interface MandateDraft {
  version: 1;
  mandateId: Hex;
  vault?: Address;
  amount0: string;
  amount1: string;
  form: CreateMandateForm;
  savedAt: number;
}

const keyOf = (owner: string, chainId: number) =>
  `rebalancex:mandate-draft:v1:${chainId}:${owner.toLowerCase()}`;

export function readMandateDraft(owner: string, chainId: number): MandateDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(keyOf(owner, chainId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MandateDraft;
    if (parsed.version !== 1 || !parsed.mandateId || !parsed.form) return null;
    return {...parsed, form: {...initialMandateForm, ...parsed.form}};
  } catch {
    return null;
  }
}

export function writeMandateDraft(owner: string, chainId: number, draft: Omit<MandateDraft, "version" | "savedAt">) {
  if (typeof window === "undefined") return;
  try {
    const payload: MandateDraft = {...draft, version: 1, savedAt: Date.now()};
    window.localStorage.setItem(keyOf(owner, chainId), JSON.stringify(payload));
  } catch {
    // Storage can be full or blocked; the flow still works, it just will not resume.
  }
}

export function clearMandateDraft(owner: string, chainId: number) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(keyOf(owner, chainId));
  } catch {
    // Ignore: clearing is best-effort.
  }
}
