import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const MAX_ACTIVE_PER_CLIENT = 25;
const MAX_ACTIVE_INVOICES = 100;
const MAX_TERMINAL_PER_CLIENT = 50;
const MAX_TERMINAL_INVOICES = 200;
// Together with the entry limits this leaves most of storage.local for wallet data.
const MAX_RECORD_BYTES = 8 * 1024;
// Allow a payment made just before expiry to settle before freeing its slot.
const INVOICE_EXPIRY_GRACE_SECONDS = 60 * 60;
const encoder = new TextEncoder();
const pendingCreations = new Map<symbol, string | undefined>();

let mutationTail: Promise<unknown> = Promise.resolve();
function mutateInvoices<T>(fn: () => Promise<T>): Promise<T> {
  const result = mutationTail.then(fn);
  mutationTail = result.catch(() => undefined);
  return result;
}

/** An invoice issued through NWC make_invoice. Times are unix seconds, as NIP-47. */
export interface NwcIssuedInvoice {
  paymentHash: string;
  invoice: string;
  amountMsat: number;
  description: string;
  createdAt: number;
  expiresAt: number;
  /** Optional for invoices saved before per-client limits. */
  clientPubkey?: string;
  settledAt?: number;
  failed?: boolean;
  preimage?: string;
  sparkRequestId?: string;
  sparkTransferId?: string;
}

export type NwcInvoicePatch = Partial<
  Pick<NwcIssuedInvoice, "settledAt" | "failed" | "preimage" | "sparkRequestId" | "sparkTransferId">
>;

function isIssuedInvoice(value: unknown): value is NwcIssuedInvoice {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.paymentHash === "string" &&
    !!entry.paymentHash &&
    typeof entry.invoice === "string" &&
    !!entry.invoice &&
    typeof entry.expiresAt === "number" &&
    Number.isSafeInteger(entry.expiresAt) &&
    entry.expiresAt > 0
  );
}

function isWithinRecordSize(entry: NwcIssuedInvoice): boolean {
  return encoder.encode(JSON.stringify(entry)).byteLength <= MAX_RECORD_BYTES;
}

function isActive(entry: NwcIssuedInvoice, now: number): boolean {
  return !entry.settledAt && !entry.failed && entry.expiresAt >= now - INVOICE_EXPIRY_GRACE_SECONDS;
}

function retainInvoices(values: unknown[], now: number): NwcIssuedInvoice[] {
  const valid = values.filter(
    (entry): entry is NwcIssuedInvoice => isIssuedInvoice(entry) && isWithinRecordSize(entry),
  );
  const clientLimit = (key: string) => (key ? MAX_TERMINAL_PER_CLIENT : MAX_TERMINAL_INVOICES);
  // Count per-client settled entries first so a single noisy client issuing
  // many short-lived invoices cannot evict another client's settled records.
  const settledPerClient = new Map<string, number>();
  for (const entry of valid) {
    if (!entry.settledAt) continue;
    const key = entry.clientPubkey ?? "";
    settledPerClient.set(key, Math.min((settledPerClient.get(key) ?? 0) + 1, clientLimit(key)));
  }
  let totalSettledBudget = 0;
  for (const count of settledPerClient.values()) totalSettledBudget += count;
  const globalSettledCap = Math.min(totalSettledBudget, MAX_TERMINAL_INVOICES);

  let active = 0;
  let retainedSettled = 0;
  let otherTerminal = 0;
  const retainedSettledByClient = new Map<string, number>();
  const retainedOtherByClient = new Map<string, number>();

  return valid.filter((entry) => {
    const key = entry.clientPubkey ?? "";
    const cap = clientLimit(key);
    if (entry.settledAt) {
      const clientCount = retainedSettledByClient.get(key) ?? 0;
      if (clientCount >= cap || retainedSettled >= globalSettledCap) {
        return false;
      }
      retainedSettledByClient.set(key, clientCount + 1);
      retainedSettled++;
      return true;
    }
    if (isActive(entry, now)) return active++ < MAX_ACTIVE_INVOICES;
    const clientSettledQuota = settledPerClient.get(key) ?? 0;
    const clientOtherCount = retainedOtherByClient.get(key) ?? 0;
    if (
      clientOtherCount >= cap - clientSettledQuota ||
      otherTerminal >= MAX_TERMINAL_INVOICES - globalSettledCap
    ) {
      return false;
    }
    retainedOtherByClient.set(key, clientOtherCount + 1);
    otherTerminal++;
    return true;
  });
}

async function saveNwcIssuedInvoices(entries: NwcIssuedInvoice[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.NWC_ISSUED_INVOICES]: entries });
}

async function readNwcIssuedInvoices(now: number): Promise<NwcIssuedInvoice[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.NWC_ISSUED_INVOICES);
  const value = stored[STORAGE_KEYS.NWC_ISSUED_INVOICES];
  if (!Array.isArray(value)) return [];
  const retained = retainInvoices(value, now);
  // Compact older unbounded stores even when the client only reads its history.
  if (retained.length < value.length) await saveNwcIssuedInvoices(retained);
  return retained;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function getNwcIssuedInvoices(): Promise<NwcIssuedInvoice[]> {
  return mutateInvoices(() => readNwcIssuedInvoices(nowSeconds()));
}

export async function issueNwcInvoice(
  clientPubkey: string | undefined,
  create: () => Promise<NwcIssuedInvoice>,
): Promise<NwcIssuedInvoice> {
  const reservation = Symbol();
  await mutateInvoices(async () => {
    const now = nowSeconds();
    const existing = await readNwcIssuedInvoices(now);
    const active = existing.filter((entry) => isActive(entry, now));
    const pendingForClient = [...pendingCreations.values()].filter(
      (key) => key === clientPubkey,
    ).length;
    const activeForClient = active.filter((entry) => entry.clientPubkey === clientPubkey).length;
    if (
      active.length + pendingCreations.size >= MAX_ACTIVE_INVOICES ||
      activeForClient + pendingForClient >= MAX_ACTIVE_PER_CLIENT
    ) {
      throw Object.assign(new Error("Too many outstanding NWC invoices"), { code: "RATE_LIMITED" });
    }
    pendingCreations.set(reservation, clientPubkey);
  });

  try {
    const entry = { ...(await create()), clientPubkey };
    if (!isIssuedInvoice(entry) || !isWithinRecordSize(entry)) {
      throw new Error("Issued invoice is invalid or too large to store");
    }
    await mutateInvoices(async () => {
      const now = nowSeconds();
      const current = await readNwcIssuedInvoices(now);
      // Other issuers cannot check capacity until this storage write finishes.
      pendingCreations.delete(reservation);
      await saveNwcIssuedInvoices(
        retainInvoices(
          [entry, ...current.filter((existing) => existing.paymentHash !== entry.paymentHash)],
          now,
        ),
      );
    });
    return entry;
  } finally {
    pendingCreations.delete(reservation);
  }
}

export async function findNwcIssuedInvoice(query: {
  paymentHash?: string;
  invoice?: string;
}): Promise<NwcIssuedInvoice | undefined> {
  const hash = query.paymentHash?.toLowerCase();
  const invoice = query.invoice?.trim().toLowerCase();
  return (await getNwcIssuedInvoices()).find(
    (entry) =>
      (!!hash && entry.paymentHash.toLowerCase() === hash) ||
      (!!invoice && entry.invoice.toLowerCase() === invoice),
  );
}

export async function updateNwcIssuedInvoices(
  patches: ReadonlyMap<string, NwcInvoicePatch>,
): Promise<void> {
  if (!patches.size) return;
  await mutateInvoices(async () => {
    const now = nowSeconds();
    const current = await readNwcIssuedInvoices(now);
    let changed = false;
    const updated = current.map((entry) => {
      const patch = patches.get(entry.paymentHash);
      if (!patch) return entry;
      const updatedEntry = { ...entry, ...patch };
      if (!isWithinRecordSize(updatedEntry)) return entry;
      changed = true;
      return updatedEntry;
    });
    if (changed) await saveNwcIssuedInvoices(retainInvoices(updated, now));
  });
}
