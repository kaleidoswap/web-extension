/**
 * window.rgb dApp event push — "transferReceived" / "transferSettled".
 *
 * A page that calls rgb.on(...) subscribes its origin here; a chrome.alarms
 * poll then refreshes the RGB wallet, diffs transfer statuses against the
 * previous snapshot, and forwards changes to the subscribed origins' tabs as
 * `WEBLN_EVENT` runtime messages (the content script already relays those to
 * the page as RGB_LIGHTNING_EVENT postMessages).
 *
 * Privacy: events carry wallet transfer data, so they are pushed ONLY to tabs
 * whose origin explicitly subscribed and holds the `readWallet` capability,
 * checked at the message router and again at each delivery. Origins
 * with no remaining open tab are pruned on every tick; the alarm itself is
 * cleared when no subscriber remains, so an idle wallet does no polling.
 *
 * State lives in chrome.storage.session: it survives MV3 service-worker
 * evictions but resets with the browser, matching the lifetime of the page
 * sessions that subscribed.
 */
import { log } from "@/lib/log";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolType } from "@/protocols/types/base";
import { isMethodAllowed } from "./permission-store";

export const RGB_DAPP_EVENTS_ALARM = "rgbDappEventsPoll";
const SUBSCRIPTIONS_KEY = "rgbDappEventSubscriptions";
const SNAPSHOT_KEY = "rgbDappEventTransferSnapshot";
const POLL_PERIOD_MINUTES = 1;

type SubscriptionRecord = Record<string, { subscribedAt: number }>;
/** transferKey → last seen status (lower-cased). */
type TransferSnapshot = Record<string, string>;

export interface RgbTransferEventPayload {
  assetId: string | null;
  /** rgb-lib transfer idx — stable per-wallet identifier for this transfer. */
  transferId: number | null;
  status: string;
  kind: string | null;
  amount: number | null;
  recipientId: string | null;
  txid: string | null;
}

async function readSessionRecord<T>(key: string): Promise<T | undefined> {
  try {
    const stored = await chrome.storage.session.get(key);
    return stored?.[key] as T | undefined;
  } catch {
    return undefined;
  }
}

export async function subscribeRgbDappEvents(origin: string): Promise<void> {
  const subs = (await readSessionRecord<SubscriptionRecord>(SUBSCRIPTIONS_KEY)) ?? {};
  subs[origin] = { subscribedAt: Date.now() };
  await chrome.storage.session.set({ [SUBSCRIPTIONS_KEY]: subs });
  chrome.alarms.create(RGB_DAPP_EVENTS_ALARM, { periodInMinutes: POLL_PERIOD_MINUTES });
}

export async function unsubscribeRgbDappEvents(origin: string): Promise<void> {
  const subs = (await readSessionRecord<SubscriptionRecord>(SUBSCRIPTIONS_KEY)) ?? {};
  delete subs[origin];
  await chrome.storage.session.set({ [SUBSCRIPTIONS_KEY]: subs });
  if (Object.keys(subs).length === 0) {
    await chrome.alarms.clear(RGB_DAPP_EVENTS_ALARM);
  }
}

/** Drop subscriptions whose origin no longer has any open tab. */
async function pruneClosedOrigins(subs: SubscriptionRecord): Promise<SubscriptionRecord> {
  let tabs: chrome.tabs.Tab[];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return subs; // can't verify — keep everything rather than dropping live pages
  }
  const openOrigins = new Set<string>();
  for (const tab of tabs) {
    if (!tab.url) continue;
    try {
      openOrigins.add(new URL(tab.url).origin);
    } catch {
      /* non-URL tab (chrome://, …) */
    }
  }
  const pruned: SubscriptionRecord = {};
  for (const [origin, entry] of Object.entries(subs)) {
    if (openOrigins.has(origin)) pruned[origin] = entry;
  }
  return pruned;
}

/** The connected RGB-capable adapter (RGB_L1 and RGB_LN are mutually exclusive). */
function getConnectedRgbAdapter(protocolManager: ProtocolManager) {
  for (const protocol of ["RGB_L1", "RGB_LN"] as ProtocolType[]) {
    try {
      const adapter = protocolManager.getAdapter(protocol);
      if (adapter.isConnected()) return adapter;
    } catch {
      /* protocol not registered */
    }
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** rgb-lib enums arrive as strings or {Variant: …} objects depending on build. */
function enumName(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const keys = Object.keys(value as object);
    if (keys.length === 1) return keys[0];
  }
  return null;
}

export function normalizeRgbTransfer(
  raw: unknown,
  assetId: string | null,
): RgbTransferEventPayload {
  const t = asRecord(raw);
  const assignment = asRecord(t.requested_assignment ?? t.requestedAssignment);
  const amountRaw = t.amount ?? assignment.value ?? (assignment as { Fungible?: unknown }).Fungible;
  const idx = t.idx ?? t.batch_transfer_idx ?? t.batchTransferIdx;
  return {
    assetId: (t.asset_id as string) ?? (t.assetId as string) ?? assetId,
    transferId: typeof idx === "number" ? idx : null,
    status: enumName(t.status) ?? "Unknown",
    kind: enumName(t.kind),
    amount: typeof amountRaw === "number" ? amountRaw : null,
    recipientId: ((t.recipient_id ?? t.recipientId) as string) ?? null,
    txid: (t.txid as string) ?? null,
  };
}

function transferKey(p: RgbTransferEventPayload, index: number): string {
  const id = p.transferId ?? p.recipientId ?? p.txid ?? `#${index}`;
  return `${p.assetId ?? "?"}:${id}`;
}

function readRgbTransfers(result: unknown): unknown[] | null {
  if (Array.isArray(result)) return result;
  const listed = asRecord(result).transfers;
  return Array.isArray(listed) ? listed : null;
}

export function rgbTransfersFrom(result: unknown): unknown[] {
  return readRgbTransfers(result) ?? [];
}

async function sendEventToOrigin(
  origin: string,
  event: string,
  payload: RgbTransferEventPayload | null,
): Promise<void> {
  let tabs: chrome.tabs.Tab[];
  try {
    tabs = await chrome.tabs.query({ url: `${origin}/*` });
  } catch {
    return;
  }
  // Read at delivery: the site may have lost its wallet reads since it
  // subscribed, or while a poll was refreshing balances.
  if (event !== "wallet:disconnected" && !(await isMethodAllowed(origin, "readWallet"))) return;
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined) return;
      await chrome.tabs
        .sendMessage(tab.id, { action: "WEBLN_EVENT", origin, event, payload }, { frameId: 0 })
        .catch(() => {}); // a discarded tab has no active content script
    }),
  );
}

/** Notify live provider instances and drop this site's RGB event subscription. */
export async function disconnectWebAppSessions(origin: string): Promise<void> {
  if (!/^https?:\/\//.test(origin)) return;
  await Promise.all([
    unsubscribeRgbDappEvents(origin).catch((error) =>
      log.warn("[RGB dApp events] unsubscribe failed", error),
    ),
    sendEventToOrigin(origin, "wallet:disconnected", null),
  ]);
}

/**
 * One poll tick: refresh the RGB wallet, diff transfer statuses against the
 * stored snapshot, push changes to subscribed origins. Never throws.
 */
export async function handleRgbDappEventsAlarm(protocolManager: ProtocolManager): Promise<void> {
  try {
    const stored = (await readSessionRecord<SubscriptionRecord>(SUBSCRIPTIONS_KEY)) ?? {};
    const subs = await pruneClosedOrigins(stored);
    const origins = Object.keys(subs);
    if (origins.length !== Object.keys(stored).length) {
      await chrome.storage.session.set({ [SUBSCRIPTIONS_KEY]: subs });
    }
    if (origins.length === 0) {
      await chrome.alarms.clear(RGB_DAPP_EVENTS_ALARM);
      return;
    }

    const adapter = getConnectedRgbAdapter(protocolManager);
    if (!adapter) return;

    // Pull counterparty consignments / chain confirmations so statuses move.
    await adapter.refreshBalances();

    const assets = await adapter.listAssets();
    if (!Array.isArray(assets)) return;
    const storedSnapshot = await chrome.storage.session.get(SNAPSHOT_KEY);
    const previous = storedSnapshot[SNAPSHOT_KEY] as TransferSnapshot | undefined;
    const current: TransferSnapshot = {};
    const byKey = new Map<string, RgbTransferEventPayload>();
    for (const asset of assets) {
      const assetId = asRecord(asset).id ?? asRecord(asset).asset_id;
      if (typeof assetId !== "string" || !assetId.startsWith("rgb:")) continue;
      const baselineKey = `!${assetId}`;
      const seedBaseline = !previous || Object.hasOwn(previous, baselineKey);
      const transfers = readRgbTransfers(
        await adapter.listTransfers({ asset_id: assetId }).catch(() => null),
      );
      if (transfers === null) {
        log.warn("[RGB dApp events] Transfer list unavailable");
        if (seedBaseline) current[baselineKey] = "";
        for (const [key, status] of Object.entries(previous ?? {})) {
          if (key.startsWith(`${assetId}:`)) current[key] = status;
        }
        continue;
      }
      for (const [i, raw] of transfers.entries()) {
        const payload = normalizeRgbTransfer(raw, assetId);
        const key = transferKey({ ...payload, assetId }, i);
        const status = payload.status.toLowerCase();
        if (!status || status === "unknown") {
          log.warn("[RGB dApp events] Transfer status unavailable");
          current[key] = previous?.[key] ?? "";
          continue;
        }
        current[key] = status;
        if (!seedBaseline) byKey.set(key, payload);
      }
    }

    await chrome.storage.session.set({ [SNAPSHOT_KEY]: current });
    // First tick after subscribing: record the baseline silently — replaying
    // the whole history as "events" would be noise.
    if (!previous) return;

    for (const [key, payload] of byKey.entries()) {
      const before = previous[key];
      const nowSettled = current[key] === "settled";
      const isIncoming = payload.kind !== null && /receive/i.test(payload.kind);
      const events: string[] = [];
      if (before === undefined && isIncoming) events.push("rgb:transferReceived");
      if (before !== undefined && before !== "settled" && nowSettled) {
        events.push("rgb:transferSettled");
      }
      // A transfer can appear already settled between two ticks — emit both.
      if (before === undefined && isIncoming && nowSettled) {
        events.push("rgb:transferSettled");
      }
      for (const event of [...new Set(events)]) {
        for (const origin of origins) {
          await sendEventToOrigin(origin, event, payload);
        }
      }
    }
  } catch (err) {
    log.warn("[RGB dApp events] poll tick failed:", err);
  }
}
