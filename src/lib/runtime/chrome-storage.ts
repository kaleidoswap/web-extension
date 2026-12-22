import { log } from "@/lib/log";
/**
 * Helper to safely access Chrome storage APIs.
 * Returns empty objects in dev mode (browser context without extension).
 */

export const isChromeExtension = (): boolean => {
  return typeof chrome !== "undefined" && !!chrome.storage;
};

export const chromeStorage = {
  async get<T = Record<string, unknown>>(keys: string | string[]): Promise<T> {
    if (!isChromeExtension()) {
      log.info("[Dev Mode] chrome.storage.get called with:", keys);
      return {} as T;
    }
    return chrome.storage.local.get(keys) as Promise<T>;
  },

  async set(items: Record<string, unknown>): Promise<void> {
    if (!isChromeExtension()) {
      log.info("[Dev Mode] chrome.storage.set called with:", Object.keys(items));
      return;
    }
    return chrome.storage.local.set(items);
  },

  async remove(keys: string | string[]): Promise<void> {
    if (!isChromeExtension()) {
      log.info("[Dev Mode] chrome.storage.remove called with:", keys);
      return;
    }
    return chrome.storage.local.remove(keys);
  },
};
