/**
 * Centralized logger.
 *
 * Two outputs:
 *   1. `console.*` for dev visibility — stripped from production builds via
 *      esbuild `drop: ['console']` (popup + background/content bundles).
 *   2. An in-memory ring buffer that survives in production. The feedback /
 *      crash-report flow exports this buffer so users can attach diagnostics
 *      without us running a remote logging endpoint.
 *
 * Defense-in-depth: every arg passes through `redactValue` before being
 * stored in the ring buffer or printed. This catches funds-sensitive
 * material (mnemonic phrases, addresses, invoices, hex/base64 blobs) and
 * known-secret object keys (`mnemonic`, `password`, `seed`, `privKey`, …)
 * even if a caller accidentally includes one in a log line.
 *
 * Use `log.scope("Background")` to namespace messages.
 */

import { redactValue } from "@/lib/redaction";

export type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * Which extension realm produced an entry.
 *
 * `scope` is free-form and set by each call site, so it cannot be relied on to
 * say where a line came from — a diagnostics reader needs to know whether a
 * failure happened in the service worker or in the popup. This is stamped
 * automatically, so no call site has to remember it.
 */
export type LogContext = "background" | "popup" | "confirmation" | "content" | "page";

export interface LogEntry {
  ts: number;
  level: LogLevel;
  scope?: string;
  message: string;
  /** Realm that produced the entry; absent on entries persisted before this existed. */
  context?: LogContext;
}

const RING_BUFFER_SIZE = 2000;
const STORAGE_KEY = "kaleidoswap:recentLogs";
const ringBuffer: LogEntry[] = [];
let persistTimer: ReturnType<typeof setTimeout> | undefined;

let cachedContext: LogContext | undefined;
let contextResolved = false;

function detectContext(): LogContext | undefined {
  try {
    // No window at all: the MV3 service worker.
    if (typeof window === "undefined") return "background";

    const loc = globalThis.location;
    if (loc?.protocol === "chrome-extension:") {
      // Both extension pages; the signing surface is worth telling apart
      // because "what did the user actually approve" is its own question.
      return loc.pathname?.includes("confirmation") ? "confirmation" : "popup";
    }

    // On a web page. The content script can see chrome.runtime.id; the
    // page-world script injected via <script> cannot.
    const ext = (globalThis as typeof globalThis & { chrome?: typeof chrome }).chrome;
    return ext?.runtime?.id ? "content" : "page";
  } catch {
    return undefined;
  }
}

function getContext(): LogContext | undefined {
  if (!contextResolved) {
    cachedContext = detectContext();
    contextResolved = true;
  }
  return cachedContext;
}

type StorageApi = { session?: chrome.storage.StorageArea; local?: chrome.storage.StorageArea };

function getStorage(): StorageApi | undefined {
  return (globalThis as typeof globalThis & { chrome?: typeof chrome }).chrome?.storage;
}

const REALMS: LogContext[] = ["background", "popup", "confirmation", "content", "page"];

/**
 * Each realm persists to its own session key. One shared key made the realms
 * overwrite each other: the last one to log replaced what the others saved, so
 * a popup export showed no service-worker lines. The legacy shared key is still
 * read so entries written by older builds are not lost.
 */
function realmKey(context: LogContext | undefined): string {
  return `${STORAGE_KEY}:${context ?? "unknown"}`;
}

/**
 * The service worker also mirrors its buffer to `storage.local`, which survives
 * a browser restart and an extension reload/crash (`storage.session` does not).
 * Capped well below the ring buffer: it is a crash trail, not a full log.
 */
const BACKGROUND_LOCAL_KEY = "kaleidoswap:backgroundLogs";
const BACKGROUND_LOCAL_MAX = 1000;

function isLogEntry(value: unknown): value is LogEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<LogEntry>;
  return (
    typeof entry.ts === "number" &&
    (entry.level === "debug" ||
      entry.level === "info" ||
      entry.level === "warn" ||
      entry.level === "error") &&
    typeof entry.message === "string" &&
    (entry.scope === undefined || typeof entry.scope === "string") &&
    (entry.context === undefined || typeof entry.context === "string")
  );
}

function normalizeEntries(value: unknown): LogEntry[] {
  return Array.isArray(value) ? value.filter(isLogEntry).slice(-RING_BUFFER_SIZE) : [];
}

function entryKey(entry: LogEntry): string {
  return `${entry.ts}|${entry.level}|${entry.scope ?? ""}|${entry.context ?? ""}|${entry.message}`;
}

function mergeEntries(...lists: LogEntry[][]): LogEntry[] {
  const byKey = new Map<string, LogEntry>();
  for (const list of lists) for (const entry of list) byKey.set(entryKey(entry), entry);
  return [...byKey.values()].sort((a, b) => a.ts - b.ts);
}

async function readKeys(
  area: chrome.storage.StorageArea | undefined,
  keys: string[],
): Promise<LogEntry[]> {
  if (!area) return [];
  try {
    const stored = await area.get(keys);
    return mergeEntries(...keys.map((k) => normalizeEntries(stored?.[k])));
  } catch {
    return [];
  }
}

async function readPersisted(): Promise<LogEntry[]> {
  const storage = getStorage();
  if (!storage) return [];
  const sessionKeys = [STORAGE_KEY, ...REALMS.map(realmKey), realmKey(undefined)];
  const [session, local] = await Promise.all([
    // Without a session area, fall back to local (old behaviour).
    readKeys(storage.session ?? storage.local, sessionKeys),
    readKeys(storage.local, [BACKGROUND_LOCAL_KEY]),
  ]);
  return mergeEntries(session, local);
}

let persistChain: Promise<void> = Promise.resolve();

async function persistNow(): Promise<void> {
  const storage = getStorage();
  const area = storage?.session ?? storage?.local;
  if (!storage || !area) return;
  const context = getContext();
  const key = realmKey(context);
  try {
    // Merge with what this realm already stored: a restarted service worker
    // starts with an empty buffer and must not wipe the pre-restart trail.
    const merged = mergeEntries(await readKeys(area, [key]), ringBuffer).slice(-RING_BUFFER_SIZE);
    await area.set({ [key]: merged });
    if (context === "background" && storage.local) {
      const local = mergeEntries(await readKeys(storage.local, [BACKGROUND_LOCAL_KEY]), ringBuffer);
      await storage.local.set({ [BACKGROUND_LOCAL_KEY]: local.slice(-BACKGROUND_LOCAL_MAX) });
    }
  } catch {
    // Diagnostics must never break the caller.
  }
}

function schedulePersist(): void {
  if (!getStorage()) return;

  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = undefined;
    persistChain = persistChain.then(persistNow);
  }, 100);
}

function safeStringify(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Error) {
    return value.stack ?? `${value.name}: ${value.message}`;
  }
  try {
    return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function record(level: LogLevel, scope: string | undefined, args: unknown[]): void {
  const entry: LogEntry = {
    ts: Date.now(),
    level,
    scope,
    message: args.map(safeStringify).join(" "),
    context: getContext(),
  };
  ringBuffer.push(entry);
  if (ringBuffer.length > RING_BUFFER_SIZE) ringBuffer.shift();
  schedulePersist();
}

function emit(level: LogLevel, scope: string | undefined, args: unknown[]): void {
  // Redact once, before either output sees the data. We accept that this
  // means dev console also shows redacted values for sensitive patterns —
  // protecting against accidental leaks (screenshots, screen-share, paste
  // into a bug report) outweighs the minor dev-ergonomics hit.
  const safeArgs = args.map((a) => redactValue(a));
  record(level, scope, safeArgs);

  const prefix = scope ? `[${scope}]` : "";
  const payload = prefix ? [prefix, ...safeArgs] : safeArgs;

  // The console calls below are stripped from production builds by esbuild
  // (`drop: ['console']`). The ring-buffer write above is preserved.
  if (level === "error") console.error(...payload);
  else if (level === "warn") console.warn(...payload);
  else if (level === "debug") console.debug(...payload);
  else console.log(...payload);
}

export interface Logger {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

function makeLogger(scope?: string): Logger {
  return {
    debug: (...a) => emit("debug", scope, a),
    info: (...a) => emit("info", scope, a),
    warn: (...a) => emit("warn", scope, a),
    error: (...a) => emit("error", scope, a),
  };
}

export const log = {
  ...makeLogger(),
  scope: makeLogger,
  /** Snapshot of the in-memory ring buffer, oldest first. */
  getRecent(): LogEntry[] {
    return ringBuffer.slice();
  },
  /** Snapshot merged from this context and extension-wide session storage. */
  async getRecentPersisted(): Promise<LogEntry[]> {
    return mergeEntries(await readPersisted(), ringBuffer).slice(-RING_BUFFER_SIZE);
  },
  /** Drop all buffered entries. */
  clear(): void {
    ringBuffer.length = 0;
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = undefined;
    }
    const storage = getStorage();
    const area = storage?.session ?? storage?.local;
    void area?.remove([STORAGE_KEY, ...REALMS.map(realmKey), realmKey(undefined)]).catch(() => {});
    void storage?.local?.remove(BACKGROUND_LOCAL_KEY).catch(() => {});
  },
};

/** Re-run realm detection. Tests only — the realm is fixed at runtime. */
export function _resetLogContextForTests(): void {
  cachedContext = undefined;
  contextResolved = false;
}
