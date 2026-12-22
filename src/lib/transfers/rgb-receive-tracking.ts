import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { ProtocolType } from "@/protocols/types/base";

/**
 * Where the RGB on-chain invoice on screen stands:
 *   waiting   no payment yet (WaitingCounterparty)
 *   incoming  payer's consignment accepted, witness tx waiting to confirm
 *   held      accepted but held until earlier transactions of the asset are deep enough (WaitingSafeHeight)
 *   received  settled
 *   failed    expired or rejected
 */
export type RgbReceiveState = "waiting" | "held" | "incoming" | "received" | "failed";

/** rgb-lib enums arrive as strings or {Variant: …} objects depending on build. */
function statusName(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return Object.keys(value as object)[0] ?? "";
  return "";
}

export function rgbReceiveStateFromStatus(status: unknown): RgbReceiveState | null {
  switch (statusName(status).toLowerCase()) {
    case "waitingcounterparty":
      return "waiting";
    case "waitingsafeheight":
      return "held";
    case "waitingconfirmations":
      return "incoming";
    case "settled":
      return "received";
    case "failed":
      return "failed";
    default:
      return null;
  }
}

async function findInBucket(
  recipientId: string,
  assetId: string | undefined,
  protocol: ProtocolType,
): Promise<RgbReceiveState | null> {
  const { transfers } = await backgroundApi.listNodeTransfers(
    assetId ? { asset_id: assetId } : {},
    protocol,
  );
  const match = transfers?.find((t) => t.recipient_id === recipientId);
  return match ? rgbReceiveStateFromStatus(match.status) : null;
}

/**
 * Read the state of one RGB on-chain receive, matched by its recipient id.
 * The transfer listing syncs the RGB wallet first, which is what pulls the
 * payer's consignment in — without a sync the receive never moves.
 *
 * An invoice for an unspecified asset starts in the "no asset" bucket and moves
 * under its asset once paid, so for those the owned RGB assets are searched too.
 */
export async function readRgbReceiveState(args: {
  recipientId: string;
  assetId: string | null;
  protocol: ProtocolType;
}): Promise<RgbReceiveState | null> {
  const { recipientId, assetId, protocol } = args;
  if (assetId) return findInBucket(recipientId, assetId, protocol);

  const unassigned = await findInBucket(recipientId, undefined, protocol);
  if (unassigned) return unassigned;

  const assets = await backgroundApi.listAllAssets();
  for (const asset of assets) {
    if (asset.protocol !== protocol || !asset.id.startsWith("rgb:")) continue;
    const state = await findInBucket(recipientId, asset.id, protocol);
    if (state) return state;
  }
  return null;
}
