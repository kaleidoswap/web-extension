/**
 * Redacted RGB-L1 transfer snapshot for the diagnostics export.
 *
 * The Activity list collapses `WaitingCounterparty`, `WaitingBroadcast` and
 * `WaitingConfirmations` into one "Pending", so a stuck transfer cannot be told
 * apart from the UI or from the log. The background worker records the raw rows
 * of every unsettled transfer after each refresh; the export (built in the
 * popup) reads them back from `storage.session`.
 *
 * Only identifiers that are public or already one-way are kept: no keys, seeds,
 * amounts' owners or full addresses. Recipient ids are shortened.
 */

import { redactSensitive } from "@/lib/redaction";

export const RGB_L1_SNAPSHOT_KEY = "kaleidoswap:rgbL1Snapshot";

const MAX_TRANSFERS = 50;

export interface RgbL1SnapshotTransfer {
  idx?: number;
  kind?: string;
  status?: string;
  txid?: string;
  recipientId?: string;
  expiration?: number | null;
  broadcastDeadline?: number | null;
}

export interface RgbL1Snapshot {
  capturedAt: number;
  network?: string;
  indexerUrl?: string;
  transportEndpoints?: string[];
  transfers: RgbL1SnapshotTransfer[];
}

export interface RgbL1SnapshotConfig {
  network?: string;
  indexerUrl?: string;
  transportEndpoints?: string[];
}

const SETTLED = /^(settled|failed)$/i;

function str(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function num(value: unknown): number | null | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Origin + path only: drops credentials, query and fragment (also for rpc:// / rpcs://). */
export function safeEndpoint(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.host && /^(?:https?|wss?|rpcs?|tcp|ssl):$/i.test(url.protocol)) {
      return `${url.protocol}//${url.host}${url.pathname}`;
    }
  } catch {
    /* fall through to credential-stripped redaction */
  }
  const stripped = raw.replace(/[^/\s@]+@/, "<REDACTED>@");
  return redactSensitive(stripped);
}

/** First 8 and last 6 characters; enough to match a row, not to reuse the id. */
export function shortenId(id: string): string {
  return id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
}

/** Normalize raw rgb-lib transfers (camelCase or snake_case) into the unsettled snapshot. */
export function buildRgbL1Snapshot(
  rawTransfers: unknown,
  config: RgbL1SnapshotConfig,
  now: number = Date.now(),
): RgbL1Snapshot {
  const list = Array.isArray(rawTransfers)
    ? rawTransfers
    : ((rawTransfers as { transfers?: unknown[] } | null)?.transfers ?? []);
  const transfers: RgbL1SnapshotTransfer[] = [];
  for (const raw of list as Record<string, unknown>[]) {
    if (!raw || typeof raw !== "object") continue;
    const status = str(raw.status);
    if (status !== undefined && SETTLED.test(status)) continue;
    const recipient = str(raw.recipientId ?? raw.recipient_id);
    transfers.push({
      idx: num(raw.idx) ?? undefined,
      kind: str(raw.kind),
      status,
      txid: str(raw.txid),
      recipientId: recipient ? shortenId(recipient) : undefined,
      expiration: num(raw.expiration),
      broadcastDeadline: num(raw.broadcastDeadline ?? raw.broadcast_deadline),
    });
    if (transfers.length >= MAX_TRANSFERS) break;
  }
  return {
    capturedAt: now,
    network: config.network,
    indexerUrl: config.indexerUrl ? safeEndpoint(config.indexerUrl) : undefined,
    transportEndpoints: config.transportEndpoints?.map(safeEndpoint),
    transfers,
  };
}

function ts(value: number | null | undefined): string {
  if (value === undefined || value === null) return "-";
  // rgb-lib stamps seconds; tolerate milliseconds.
  const ms = value < 1e12 ? value * 1000 : value;
  try {
    return new Date(ms).toISOString();
  } catch {
    return String(value);
  }
}

/** Lines for the export, already redacted. Empty when no snapshot was ever recorded. */
export function formatRgbL1Snapshot(snapshot: RgbL1Snapshot | undefined): string[] {
  if (!snapshot) return [];
  const lines = [
    "",
    "RGB-L1 snapshot (unsettled transfers, redacted):",
    "----------------------------------------------------------------",
    `Captured:     ${new Date(snapshot.capturedAt).toISOString()}`,
    `Network:      ${snapshot.network ?? "-"}`,
    `Indexer:      ${snapshot.indexerUrl ?? "-"}`,
    `Proxy:        ${snapshot.transportEndpoints?.join(", ") || "-"}`,
  ];
  if (snapshot.transfers.length === 0) lines.push("Transfers:    none unsettled");
  for (const t of snapshot.transfers) {
    lines.push(
      `#${t.idx ?? "?"} kind=${t.kind ?? "-"} status=${t.status ?? "-"} txid=${t.txid ?? "-"} ` +
        `recipient=${t.recipientId ?? "-"} expires=${ts(t.expiration)} broadcastDeadline=${ts(t.broadcastDeadline)}`,
    );
  }
  return lines.map(redactSensitive);
}

function storageArea(): chrome.storage.StorageArea | undefined {
  const storage = (globalThis as typeof globalThis & { chrome?: typeof chrome }).chrome?.storage;
  return storage?.session ?? storage?.local;
}

export async function readRgbL1Snapshot(): Promise<RgbL1Snapshot | undefined> {
  try {
    const area = storageArea();
    const stored = await area?.get(RGB_L1_SNAPSHOT_KEY);
    const value = stored?.[RGB_L1_SNAPSHOT_KEY] as RgbL1Snapshot | undefined;
    return value && Array.isArray(value.transfers) ? value : undefined;
  } catch {
    return undefined;
  }
}

export async function writeRgbL1Snapshot(snapshot: RgbL1Snapshot): Promise<void> {
  try {
    const area = storageArea();
    await area?.set({ [RGB_L1_SNAPSHOT_KEY]: snapshot });
  } catch {
    // Diagnostics must never break a refresh.
  }
}
