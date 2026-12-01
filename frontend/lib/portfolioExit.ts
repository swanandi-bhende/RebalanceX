/**
 * Emergency exit is owner-only and stays available while the vault is Active (1) or Paused (2).
 * An open round freezes membership and configuration. It does not freeze `exitAll`.
 */
export function canEmergencyExit(input: {
  connected: boolean;
  supportedChain: boolean;
  isOwner: boolean;
  status: number;
}): boolean {
  return input.connected && input.supportedChain && input.isOwner && (input.status === 1 || input.status === 2);
}
