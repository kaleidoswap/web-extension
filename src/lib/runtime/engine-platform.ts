/**
 * Wallet-engine platform injection.
 *
 * The engine (@kaleidoswap/wallet-engine) is platform-agnostic: modules that
 * persist state (e.g. the Spark token send-outbox) read `getPlatform().storage`,
 * and all engine logging goes through `getPlatform().logger`. The extension
 * supplies a chrome.storage.local-backed `IStorageProvider` + a crypto/Date
 * runtime + our logger. Call `initEnginePlatform()` once during service-worker
 * startup, before any engine wallet operation runs.
 */

import {
  setPlatform,
  type IStorageProvider,
  type IRuntimeProvider,
  type Logger,
} from "@kaleidoswap/wallet-engine";
import { log } from "@/lib/log";

const chromeStorage: IStorageProvider = {
  async get(key: string): Promise<string | null> {
    const res = await chrome.storage.local.get(key);
    const value = res?.[key];
    return typeof value === "string" ? value : null;
  },
  async set(key: string, value: string): Promise<void> {
    await chrome.storage.local.set({ [key]: value });
  },
  async remove(key: string): Promise<void> {
    await chrome.storage.local.remove(key);
  },
  async keys(): Promise<string[]> {
    const all = await chrome.storage.local.get(null);
    return Object.keys(all ?? {});
  },
};

const runtime: IRuntimeProvider = {
  host: "extension",
  randomBytes(length: number): Uint8Array {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return bytes;
  },
  now(): number {
    return Date.now();
  },
};

const logger: Logger = {
  debug: (...args: unknown[]) => log.debug?.(...args),
  info: (...args: unknown[]) => log.info(...args),
  warn: (...args: unknown[]) => log.warn(...args),
  error: (...args: unknown[]) => log.error(...args),
};

let initialized = false;

/** Inject the extension's platform into the wallet-engine. Idempotent. */
export function initEnginePlatform(): void {
  if (initialized) return;
  setPlatform({ storage: chromeStorage, runtime, logger });
  initialized = true;
}
