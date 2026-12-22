/**
 * Background refresh for outgoing RGB transfers.
 *
 * A send made with `donation = false` is recorded as WaitingCounterparty and
 * broadcast only by a later rgb-lib refresh, once the recipient has accepted.
 * The send screen polls while it is open; this alarm advances the transfer
 * after the popup closes. It is armed after a send and on unlock, and clears
 * itself once no outgoing transfer is pending or no RGB wallet is connected.
 */
import { log } from "@/lib/log";
import { isRgbSendKind } from "@/lib/transfers/rgb-transfer-phase";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolType } from "@/protocols/types/base";
import { rgbTransfersFrom } from "./rgb-dapp-events";

export const RGB_PENDING_SENDS_ALARM = "rgbPendingSendsRefresh";
const PERIOD_MINUTES = 1;

const PENDING_STATUSES = new Set([
  "initiated",
  "waitingcounterparty",
  "waitingbroadcast",
  "waitingconfirmations",
]);

type RgbProtocol = "RGB_L1" | "RGB_LN";

export interface RgbPendingSendsDeps {
  protocolManager: ProtocolManager;
  /** Sync the wallet and run rgb-lib's refresh, which broadcasts accepted sends. */
  refresh: (protocol: RgbProtocol) => Promise<void>;
}

/** Safe to call repeatedly: an alarm already scheduled keeps its countdown. */
export async function startRgbPendingSendsAlarm(): Promise<void> {
  try {
    if (await chrome.alarms.get(RGB_PENDING_SENDS_ALARM)) return;
    await chrome.alarms.create(RGB_PENDING_SENDS_ALARM, {
      delayInMinutes: PERIOD_MINUTES,
      periodInMinutes: PERIOD_MINUTES,
    });
  } catch (error) {
    log.warn("[RGB pending sends] could not arm the refresh alarm:", error);
  }
}

function connectedRgbProtocol(protocolManager: ProtocolManager): RgbProtocol | null {
  for (const protocol of ["RGB_L1", "RGB_LN"] as const) {
    try {
      if (protocolManager.getAdapter(protocol as ProtocolType).isConnected()) return protocol;
    } catch {
      /* not registered */
    }
  }
  return null;
}

function statusName(value: unknown): string {
  if (typeof value === "string") return value.toLowerCase();
  if (value && typeof value === "object") return (Object.keys(value)[0] ?? "").toLowerCase();
  return "";
}

export function countPendingRgbSends(transfers: unknown): number {
  return rgbTransfersFrom(transfers).filter((raw) => {
    const t = (raw ?? {}) as { kind?: unknown; status?: unknown };
    return isRgbSendKind(t.kind) && PENDING_STATUSES.has(statusName(t.status));
  }).length;
}

/** One tick. Returns the pending outgoing transfers seen; never throws. */
export async function handleRgbPendingSendsAlarm(deps: RgbPendingSendsDeps): Promise<number> {
  try {
    const protocol = connectedRgbProtocol(deps.protocolManager);
    if (!protocol) {
      await chrome.alarms.clear(RGB_PENDING_SENDS_ALARM);
      return 0;
    }
    await deps.refresh(protocol);

    const adapter = deps.protocolManager.getAdapter(protocol as ProtocolType);
    const assets = await adapter.listAssets();
    let pending = 0;
    let unread = false;
    for (const asset of assets) {
      const assetId = (asset as { id?: string }).id;
      if (!assetId?.startsWith("rgb:")) continue;
      const listed = await adapter.listTransfers({ asset_id: assetId }).catch(() => null);
      if (listed === null) unread = true;
      else pending += countPendingRgbSends(listed);
    }
    // A listing that failed proves nothing: keep ticking.
    if (pending === 0 && !unread) await chrome.alarms.clear(RGB_PENDING_SENDS_ALARM);
    return pending;
  } catch (error) {
    log.warn("[RGB pending sends] refresh tick failed:", error);
    return 0;
  }
}
