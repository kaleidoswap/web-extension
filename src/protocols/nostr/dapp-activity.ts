import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const MAX_NOSTR_DAPP_ACTIVITY = 80;

export type NostrDappActivityType =
  | "zap_request_signed"
  | "nwc_payment_prompted"
  | "nwc_payment_paid"
  | "nwc_payment_failed"
  | "nwc_payment_cancelled";

export interface NostrDappActivityEntry {
  id: string;
  type: NostrDappActivityType;
  createdAt: number;
  origin?: string;
  label?: string;
  method?: string;
  clientPubkey?: string;
  relay?: string;
  amountMsat?: number;
  amountSats?: number;
  invoicePreview?: string;
  destination?: string;
  budget?: {
    scope: string;
    reserved: boolean;
    hasAllowance: boolean;
    remaining?: number;
  };
  zap?: {
    requestId: string;
    senderPubkey: string;
    recipient: string;
    relays: string[];
    eventId?: string;
    addressableCoordinate?: string;
    contentPreview?: string;
    /**
     * Whether the recipient's LNURL service has published a matching NIP-57
     * zap receipt (kind 9735) on relays. Starts absent/"pending" once the
     * payment settles; a best-effort relay watch (see nwc.ts) fills in
     * "verified" or "missing". Purely informational — never gates funds.
     */
    receiptStatus?: "pending" | "verified" | "missing";
  };
  result?: {
    paymentHash?: string;
    preimage?: string;
    feesPaidMsat?: number;
    /** Spark transfer behind the payment; Activity merges the two rows on it. */
    sparkTransferId?: string;
  };
  error?: {
    code?: string;
    message: string;
  };
}

type NewNostrDappActivity = Omit<NostrDappActivityEntry, "id" | "createdAt">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function normalizeEntry(value: unknown): NostrDappActivityEntry | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || typeof value.type !== "string") return null;
  if (typeof value.createdAt !== "number") return null;
  return value as unknown as NostrDappActivityEntry;
}

function makeActivityId(type: string): string {
  return `${type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function previewInvoice(invoice: string | undefined): string | undefined {
  if (!invoice) return undefined;
  const trimmed = invoice.trim();
  if (trimmed.length <= 36) return trimmed;
  return `${trimmed.slice(0, 20)}...${trimmed.slice(-10)}`;
}

export async function getNostrDappActivity(): Promise<NostrDappActivityEntry[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.NOSTR_DAPP_ACTIVITY);
  const value = stored[STORAGE_KEYS.NOSTR_DAPP_ACTIVITY];
  if (!Array.isArray(value)) return [];
  return value.map(normalizeEntry).filter((entry): entry is NostrDappActivityEntry => !!entry);
}

let activityWriteQueue: Promise<unknown> = Promise.resolve();

function serializeActivityWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (locks?.request) {
      return (await locks.request("kaleidoswap:nostr-dapp-activity", fn)) as T;
    }
    return fn();
  };
  const next = activityWriteQueue.then(run, run);
  activityWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function recordNostrDappActivity(
  input: NewNostrDappActivity,
): Promise<NostrDappActivityEntry> {
  return serializeActivityWrite(async () => {
    const current = await getNostrDappActivity();
    const entry: NostrDappActivityEntry = {
      ...input,
      id: makeActivityId(input.type),
      createdAt: Date.now(),
    };
    await chrome.storage.local.set({
      [STORAGE_KEYS.NOSTR_DAPP_ACTIVITY]: [entry, ...current].slice(0, MAX_NOSTR_DAPP_ACTIVITY),
    });
    return entry;
  });
}

/**
 * Patch the zap receipt status on a previously recorded activity entry. A
 * no-op if the entry has since aged out of the ring buffer (MAX_NOSTR_DAPP_ACTIVITY)
 * — there's nothing left to annotate.
 */
export async function updateNostrDappActivityZapReceipt(
  id: string,
  receiptStatus: "verified" | "missing",
): Promise<void> {
  return serializeActivityWrite(async () => {
    const current = await getNostrDappActivity();
    const idx = current.findIndex((entry) => entry.id === id);
    if (idx === -1 || !current[idx].zap) return;
    current[idx] = { ...current[idx], zap: { ...current[idx].zap!, receiptStatus } };
    await chrome.storage.local.set({ [STORAGE_KEYS.NOSTR_DAPP_ACTIVITY]: current });
  });
}
