import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { bolt11DescriptionHash, decodeBolt11Locally } from "@/lib/transfers/invoice-decode";

const ZAP_REQUEST_KIND = 9734;
const ZAP_RECEIPT_KIND = 9735;
const ZAP_CONTEXT_TTL_MS = 10 * 60 * 1000;
const HEX_32 = /^[0-9a-f]{64}$/i;

export interface ZapRequestContext {
  origin: string;
  signedAt: number;
  id: string;
  pubkey: string;
  amountMsat?: number;
  amountSats?: number;
  recipient: string;
  relays: string[];
  lnurl?: string;
  eventId?: string;
  addressableCoordinate?: string;
  targetKind?: string;
  contentPreview?: string;
  /**
   * SHA-256 of the signed zap request as clients commonly serialize it. A
   * NIP-57 invoice commits to the zap request in its `description_hash`.
   */
  descriptionHashes?: string[];
}

export interface ZapRequestSummary {
  id: string;
  pubkey: string;
  amountMsat?: number;
  amountSats?: number;
  recipient: string;
  relays: string[];
  lnurl?: string;
  eventId?: string;
  addressableCoordinate?: string;
  targetKind?: string;
  contentPreview?: string;
}

export interface ParsedZapRequest {
  summary: ZapRequestSummary;
  errors: string[];
  warnings: string[];
}

export interface ParsedZapReceipt {
  id: string;
  pubkey: string;
  bolt11?: string;
  description?: ZapRequestSummary;
  errors: string[];
  warnings: string[];
}

interface NostrEventLike {
  id?: string;
  pubkey?: string;
  kind: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  sig?: string;
}

/**
 * Field orders a client may use when it serializes the signed zap request for
 * the LNURL callback: as returned by signEvent, NIP-01 order, NDK's raw-event
 * order, nostr-tools' order and alphabetical. JSON.stringify keeps the order.
 */
const ZAP_REQUEST_FIELD_ORDERS: readonly (readonly string[])[] = [
  ["id", "pubkey", "created_at", "kind", "tags", "content", "sig"],
  ["created_at", "content", "tags", "kind", "pubkey", "id", "sig"],
  ["kind", "content", "tags", "created_at", "pubkey", "id", "sig"],
  ["content", "created_at", "id", "kind", "pubkey", "sig", "tags"],
];

function sha256Hex(text: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

/** Candidate `description_hash` values for a signed zap request. */
export function zapRequestDescriptionHashes(event: NostrEventLike): string[] {
  const record = event as unknown as Record<string, unknown>;
  const serialized = new Set([JSON.stringify(event)]);
  for (const order of ZAP_REQUEST_FIELD_ORDERS) {
    if (!order.every((key) => key in record)) continue;
    serialized.add(JSON.stringify(Object.fromEntries(order.map((key) => [key, record[key]]))));
  }
  return [...serialized].map(sha256Hex);
}

function tagValues(tags: string[][], name: string): string[] {
  return tags
    .filter((tag) => tag[0] === name)
    .map((tag) => tag[1])
    .filter(Boolean);
}

function parseAmountMsat(tags: string[][]): number | undefined {
  const raw = tags.find((tag) => tag[0] === "amount")?.[1];
  if (!raw) return undefined;
  const amount = Number(raw);
  return Number.isFinite(amount) && amount > 0 ? Math.floor(amount) : undefined;
}

function sanitizeRelays(tags: string[][]): string[] {
  return (
    tags
      .find((tag) => tag[0] === "relays")
      ?.slice(1)
      .filter((relay) => /^wss?:\/\//i.test(relay)) ?? []
  );
}

function recentOnly(
  record: Record<string, ZapRequestContext[]>,
): Record<string, ZapRequestContext[]> {
  const cutoff = Date.now() - ZAP_CONTEXT_TTL_MS;
  return Object.fromEntries(
    Object.entries(record)
      .map(([origin, entries]) => [origin, entries.filter((entry) => entry.signedAt >= cutoff)])
      .filter(([, entries]) => entries.length > 0),
  );
}

async function readRecentZapRequests(): Promise<Record<string, ZapRequestContext[]>> {
  const area = chrome.storage.session ?? chrome.storage.local;
  const stored = await area.get(STORAGE_KEYS.NOSTR_RECENT_ZAP_REQUESTS);
  const value = stored[STORAGE_KEYS.NOSTR_RECENT_ZAP_REQUESTS];
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return recentOnly(value as Record<string, ZapRequestContext[]>);
}

async function writeRecentZapRequests(record: Record<string, ZapRequestContext[]>): Promise<void> {
  const area = chrome.storage.session ?? chrome.storage.local;
  await area.set({ [STORAGE_KEYS.NOSTR_RECENT_ZAP_REQUESTS]: recentOnly(record) });
}

export function parseZapRequestEvent(event: NostrEventLike): ParsedZapRequest | null {
  if (event.kind !== ZAP_REQUEST_KIND) return null;
  const tags = Array.isArray(event.tags) ? event.tags : [];
  const pTags = tagValues(tags, "p");
  const eTags = tagValues(tags, "e");
  const pTagTags = tagValues(tags, "P");
  const relays = sanitizeRelays(tags);
  const amountMsat = parseAmountMsat(tags);
  const recipient = pTags[0] ?? "";
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!event.id || !HEX_32.test(event.id)) errors.push("missing signed event id");
  if (!event.pubkey || !HEX_32.test(event.pubkey)) errors.push("missing sender pubkey");
  if (pTags.length !== 1 || !HEX_32.test(recipient)) {
    errors.push("zap request must include exactly one recipient p tag");
  }
  if (eTags.length > 1) errors.push("zap request must include at most one e tag");
  if (pTagTags.length > 1) errors.push("zap request must include at most one P tag");
  if (relays.length === 0) errors.push("zap request must include at least one relay");
  if (amountMsat === undefined) warnings.push("zap request has no amount tag");
  if (!tags.find((tag) => tag[0] === "lnurl")?.[1]) warnings.push("zap request has no lnurl tag");

  return {
    summary: {
      id: event.id ?? "",
      pubkey: event.pubkey ?? "",
      amountMsat,
      amountSats: amountMsat ? Math.floor(amountMsat / 1000) : undefined,
      recipient,
      relays,
      lnurl: tags.find((tag) => tag[0] === "lnurl")?.[1],
      eventId: eTags[0],
      addressableCoordinate: tags.find((tag) => tag[0] === "a")?.[1],
      targetKind: tags.find((tag) => tag[0] === "k")?.[1],
      contentPreview: event.content ? event.content.slice(0, 120) : undefined,
    },
    errors,
    warnings,
  };
}

export function validateZapRequestDraft(event: NostrEventLike): ParsedZapRequest | null {
  const parsed = parseZapRequestEvent({
    ...event,
    id: "0".repeat(64),
    pubkey: "0".repeat(64),
  });
  if (!parsed) return null;
  return {
    ...parsed,
    summary: {
      ...parsed.summary,
      id: event.id ?? "",
      pubkey: event.pubkey ?? "",
    },
  };
}

export function parseZapReceiptEvent(event: NostrEventLike): ParsedZapReceipt | null {
  if (event.kind !== ZAP_RECEIPT_KIND) return null;
  const tags = Array.isArray(event.tags) ? event.tags : [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const bolt11 = tags.find((tag) => tag[0] === "bolt11")?.[1];
  const descriptionJson = tags.find((tag) => tag[0] === "description")?.[1];
  let description: ZapRequestSummary | undefined;

  if (!event.id || !HEX_32.test(event.id)) errors.push("missing receipt event id");
  if (!event.pubkey || !HEX_32.test(event.pubkey)) errors.push("missing zapper pubkey");
  if (!bolt11) errors.push("zap receipt must include a bolt11 tag");
  if (!descriptionJson) {
    errors.push("zap receipt must include a description tag");
  } else {
    try {
      const parsed = parseZapRequestEvent(JSON.parse(descriptionJson) as NostrEventLike);
      if (!parsed || parsed.errors.length > 0) {
        errors.push(...(parsed?.errors ?? ["description is not a valid zap request"]));
      } else {
        description = parsed.summary;
        warnings.push(...parsed.warnings);
      }
    } catch {
      errors.push("description tag must be valid zap request JSON");
    }
  }

  return {
    id: event.id ?? "",
    pubkey: event.pubkey ?? "",
    bolt11,
    description,
    errors,
    warnings,
  };
}

export function validateZapReceiptForRequest(
  receipt: NostrEventLike,
  request: Pick<ZapRequestContext, "id" | "pubkey" | "recipient" | "amountMsat">,
): ParsedZapReceipt | null {
  const parsed = parseZapReceiptEvent(receipt);
  if (!parsed || !parsed.description) return parsed;
  if (parsed.description.id !== request.id) {
    parsed.errors.push("zap receipt description does not match request id");
  }
  if (parsed.description.pubkey !== request.pubkey) {
    parsed.errors.push("zap receipt description does not match sender pubkey");
  }
  if (parsed.description.recipient !== request.recipient) {
    parsed.errors.push("zap receipt description does not match recipient pubkey");
  }
  if (
    parsed.description.amountMsat !== undefined &&
    request.amountMsat !== undefined &&
    parsed.description.amountMsat !== request.amountMsat
  ) {
    parsed.errors.push("zap receipt amount does not match request amount");
  }
  return parsed;
}

export async function recordSignedZapRequest(
  origin: string,
  event: NostrEventLike,
): Promise<ZapRequestContext | null> {
  const parsed = parseZapRequestEvent(event);
  if (!parsed || parsed.errors.length > 0) return null;
  const record = await readRecentZapRequests();
  const entry: ZapRequestContext = {
    origin,
    signedAt: Date.now(),
    ...parsed.summary,
    descriptionHashes: zapRequestDescriptionHashes(event),
  };
  record[origin] = [entry, ...(record[origin] ?? [])].slice(0, 8);
  await writeRecentZapRequests(record);
  return entry;
}

/**
 * The zap request a site signed for this invoice, if any. NIP-57 invoices
 * commit to the zap request through `description_hash`; an invoice without
 * one, or whose hash matches no recent zap request from the origin, gets no
 * zap context. The amount must agree too when both carry one.
 */
export async function findRecentZapRequest(
  origin: string | undefined,
  invoice: string | undefined,
): Promise<ZapRequestContext | undefined> {
  if (!origin || !invoice) return undefined;
  const descriptionHash = bolt11DescriptionHash(invoice);
  if (!descriptionHash) return undefined;
  const { amountMsat } = decodeBolt11Locally(invoice);
  const record = await readRecentZapRequests();
  return (record[origin] ?? []).find(
    (entry) =>
      entry.descriptionHashes?.includes(descriptionHash) === true &&
      (entry.amountMsat === undefined ||
        amountMsat === undefined ||
        entry.amountMsat === amountMsat),
  );
}
