/**
 * Connect prompt back-off, per site and provider.
 *
 * NIP-07 has no enable() step: the first window.nostr call on an unapproved
 * origin opens the connect prompt itself. Clients such as Primal retry
 * getPublicKey() when it fails, and a page can call webln.enable() in a loop,
 * so without a memory of the last answer every retry opened a fresh prompt and
 * the user could not get rid of it. While a back-off is recorded, calls are
 * rejected with CONNECT_BACKOFF and no prompt.
 *
 * The Nostr prompt and the WebLN/WebBTC/window.bitcoin prompt are separate
 * questions, so each keeps its own back-off. A back-off ends when it expires
 * or when the user clears it from Settings → Connected sites; a retry from the
 * page, even from a click, never reopens the prompt early.
 *
 * State lives in chrome.storage.session: it survives service-worker evictions
 * and page reloads, and resets with the browser.
 */

import { createSerialQueue } from "@/lib/runtime/serial-queue";

const REJECTIONS_KEY = "connectBackoffs";
const updateRejections = createSerialQueue();
export const CONNECT_REJECTION_TTL_MS = 10 * 60_000;
/** An unanswered or closed prompt gets a quiet period without being treated as a denial. */
export const CONNECT_TIMEOUT_BACKOFF_MS = 5 * 60_000;

export type ConnectBackoff = "denied" | "timedOut" | "closed";

/** Which connect prompt a back-off holds back. */
export type ConnectProvider = "webapp" | "nostr" | "phone";

export interface ConnectScope {
  provider: ConnectProvider;
  origin: string;
  /** Paired phone client, for the phone connect prompt. */
  client?: string;
}

export interface ConnectBackoffView {
  origin: string;
  provider: ConnectProvider;
  reason: ConnectBackoff;
  until: number;
}

type RejectionEntry = ConnectBackoffView;
type RejectionRecord = Record<string, RejectionEntry>;

export function connectScopeKey(scope: ConnectScope): string {
  return scope.provider === "phone"
    ? `phone:${scope.client ?? ""}:${scope.origin}`
    : `${scope.provider}:${scope.origin}`;
}

function isEntry(value: unknown): value is RejectionEntry {
  const entry = value as Partial<RejectionEntry> | null;
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof entry.origin === "string" &&
    typeof entry.until === "number" &&
    typeof entry.reason === "string" &&
    typeof entry.provider === "string"
  );
}

async function readRejections(): Promise<RejectionRecord> {
  try {
    const stored = await chrome.storage.session.get(REJECTIONS_KEY);
    const raw = stored?.[REJECTIONS_KEY] as Record<string, unknown> | undefined;
    const record: RejectionRecord = {};
    for (const [key, value] of Object.entries(raw ?? {})) {
      if (isEntry(value)) record[key] = value;
    }
    return record;
  } catch {
    return {};
  }
}

async function writeRejections(record: RejectionRecord): Promise<void> {
  try {
    await chrome.storage.session.set({ [REJECTIONS_KEY]: record });
  } catch {
    /* session storage unavailable: the page-side latch still applies */
  }
}

function activeEntry(
  record: RejectionRecord,
  scope: ConnectScope,
  now: number,
): RejectionEntry | undefined {
  const entry = record[connectScopeKey(scope)];
  return entry && entry.until > now ? entry : undefined;
}

export async function getConnectBackoff(
  scope: ConnectScope,
  now = Date.now(),
): Promise<ConnectBackoff | undefined> {
  return activeEntry(await readRejections(), scope, now)?.reason;
}

export async function isConnectRejected(scope: ConnectScope, now = Date.now()): Promise<boolean> {
  return (await getConnectBackoff(scope, now)) !== undefined;
}

function recordBackoff(scope: ConnectScope, reason: ConnectBackoff, now: number): Promise<void> {
  return updateRejections(async () => {
    const record = await readRejections();
    for (const [key, entry] of Object.entries(record)) {
      if (entry.until <= now) delete record[key];
    }
    const duration = reason === "denied" ? CONNECT_REJECTION_TTL_MS : CONNECT_TIMEOUT_BACKOFF_MS;
    record[connectScopeKey(scope)] = {
      origin: scope.origin,
      provider: scope.provider,
      reason,
      until: now + duration,
    };
    await writeRejections(record);
  });
}

export function recordConnectRejection(scope: ConnectScope, now = Date.now()): Promise<void> {
  return recordBackoff(scope, "denied", now);
}

export function recordConnectTimeout(scope: ConnectScope, now = Date.now()): Promise<void> {
  return recordBackoff(scope, "timedOut", now);
}

export function recordConnectClosed(scope: ConnectScope, now = Date.now()): Promise<void> {
  return recordBackoff(scope, "closed", now);
}

export function clearConnectRejection(scope: ConnectScope): Promise<void> {
  return updateRejections(async () => {
    const record = await readRejections();
    const key = connectScopeKey(scope);
    if (!(key in record)) return;
    delete record[key];
    await writeRejections(record);
  });
}

/** Active back-offs, for the Connected Sites screen. */
export async function listConnectBackoffs(now = Date.now()): Promise<ConnectBackoffView[]> {
  return Object.values(await readRejections())
    .filter((entry) => entry.until > now)
    .map(({ origin, provider, reason, until }) => ({ origin, provider, reason, until }));
}

/** Clear every back-off recorded for a site ("connect anyway"). */
export function clearConnectBackoffs(origin: string): Promise<void> {
  return updateRejections(async () => {
    const record = await readRejections();
    let changed = false;
    for (const [key, entry] of Object.entries(record)) {
      if (entry.origin !== origin) continue;
      delete record[key];
      changed = true;
    }
    if (changed) await writeRejections(record);
  });
}

const inFlightPrompts = new Map<string, Promise<unknown>>();

/**
 * Share one connect prompt between concurrent calls from the same origin, so a
 * client that fires several window.nostr calls at startup gets one popup.
 */
export function coalesceConnectPrompt<T>(origin: string, prompt: () => Promise<T>): Promise<T> {
  const existing = inFlightPrompts.get(origin);
  if (existing) return existing as Promise<T>;
  const pending = prompt().finally(() => inFlightPrompts.delete(origin));
  inFlightPrompts.set(origin, pending);
  return pending;
}
