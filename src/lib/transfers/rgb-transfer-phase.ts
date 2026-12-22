/**
 * Where an unsettled RGB transfer stands, in words a user can act on.
 * rgb-lib reports one status for both directions; the kind says which side
 * the wallet is on. Settled and failed transfers have no phase.
 * `waitingSafeHeight`: rgb-lib holds the transfer until the asset's earlier
 * transactions are confirmed deeply enough (sender history, not this transfer).
 */
export type RgbTransferPhase =
  | "preparing"
  | "awaitingRecipient"
  | "awaitingPayment"
  | "waitingSafeHeight"
  | "broadcasting"
  | "confirming"
  | "checkingBridge";

/** rgb-lib enums arrive as strings or {Variant: …} objects depending on build. */
function enumName(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return Object.keys(value as object)[0] ?? "";
  return "";
}

export function isRgbReceiveKind(kind: unknown): boolean {
  const k = enumName(kind);
  return k === "ReceiveBlind" || k === "ReceiveWitness";
}

export function isRgbWaitingCounterparty(status: unknown): boolean {
  return enumName(status).toLowerCase() === "waitingcounterparty";
}

/** `mintLockPending`: a received BFA mint, checked, waiting for its bridge lock. */
export function rgbTransferPhase(
  status: unknown,
  kind: unknown,
  mintLockPending = false,
): RgbTransferPhase | null {
  switch (enumName(status).toLowerCase()) {
    case "initiated":
      return "preparing";
    case "waitingcounterparty":
      if (!isRgbReceiveKind(kind)) return "awaitingRecipient";
      return mintLockPending ? "checkingBridge" : "awaitingPayment";
    case "waitingsafeheight":
      return "waitingSafeHeight";
    case "waitingbroadcast":
      return "broadcasting";
    case "waitingconfirmations":
      return "confirming";
    default:
      return null;
  }
}

export function isRgbSendKind(kind: unknown): boolean {
  return enumName(kind) === "Send";
}

/**
 * This wallet's own send to `recipientId` that has not failed: the invoice is
 * already paid, or will be once its pending send goes out.
 */
export function findRgbSendToRecipient<
  T extends { recipient_id?: unknown; kind?: unknown; status?: unknown },
>(transfers: readonly T[] | null | undefined, recipientId: string): T | null {
  return (
    transfers?.find(
      (t) =>
        t.recipient_id === recipientId &&
        isRgbSendKind(t.kind) &&
        enumName(t.status).toLowerCase() !== "failed",
    ) ?? null
  );
}
