import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "@/lib/log";
import { clearStorage, seedSessionStorage } from "./setup";

type Store = Record<string, unknown>;
const chromeStorage = () =>
  (
    globalThis as unknown as {
      chrome: { storage: Record<"session" | "local", chrome.storage.StorageArea> };
    }
  ).chrome.storage;

async function stored(area: "session" | "local"): Promise<Store> {
  return (await chromeStorage()[area].get(null)) as Store;
}

describe("log persistence", () => {
  beforeEach(() => {
    log.clear();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    log.clear();
    clearStorage();
    vi.restoreAllMocks();
  });

  it("persists the service worker buffer to storage.local as a crash trail", async () => {
    log.info("sw breadcrumb");
    await vi.waitFor(async () => {
      const local = await stored("local");
      expect(JSON.stringify(local["kaleidoswap:backgroundLogs"])).toContain("sw breadcrumb");
    });
  });

  it("does not overwrite entries another realm persisted", async () => {
    seedSessionStorage({
      "kaleidoswap:recentLogs:popup": [
        { ts: 1, level: "info", scope: "UI", message: "popup line", context: "popup" },
      ],
    });
    log.info("background line");
    await vi.waitFor(async () => {
      const session = await stored("session");
      expect(JSON.stringify(session["kaleidoswap:recentLogs:background"])).toContain(
        "background line",
      );
    });
    const merged = (await log.getRecentPersisted()).map((e) => e.message);
    expect(merged).toContain("popup line");
    expect(merged).toContain("background line");
  });

  it("keeps entries stored before a restart when the empty buffer next persists", async () => {
    seedSessionStorage({
      "kaleidoswap:recentLogs:background": [
        { ts: 1, level: "error", message: "before crash", context: "background" },
      ],
    });
    log.info("after restart");
    await vi.waitFor(async () => {
      const session = await stored("session");
      const text = JSON.stringify(session["kaleidoswap:recentLogs:background"]);
      expect(text).toContain("before crash");
      expect(text).toContain("after restart");
    });
  });

  it("still reads the legacy shared key", async () => {
    seedSessionStorage({
      "kaleidoswap:recentLogs": [{ ts: 5, level: "warn", message: "legacy entry" }],
    });
    expect((await log.getRecentPersisted()).map((e) => e.message)).toContain("legacy entry");
  });
});
