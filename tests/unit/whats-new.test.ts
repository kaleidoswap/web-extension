import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import { en } from "@/i18n/locales/en";
import {
  compareReleases,
  latestRelease,
  recordExtensionUpdate,
  releasesSince,
  WHATS_NEW,
} from "@/lib/whats-new";

const KEY = "whatsNewFrom";
const stored = async () => (await chrome.storage.local.get(KEY))[KEY];
const update = (previousVersion?: string) =>
  recordExtensionUpdate({ reason: "update" as chrome.runtime.OnInstalledReason, previousVersion });

describe("recordExtensionUpdate", () => {
  beforeEach(() => {
    clearStorage();
    chrome.runtime.getManifest = vi.fn(
      () => ({ version: "1.0.4.1000" }) as chrome.runtime.Manifest,
    );
  });

  it("records the version the user came from", async () => {
    await update("1.0.3.1002");
    expect(await stored()).toBe("1.0.3.1002");
  });

  it("ignores a new Store build of the same release", async () => {
    await update("1.0.4.999");
    expect(await stored()).toBeUndefined();
  });

  it("ignores a fresh install", async () => {
    await recordExtensionUpdate({ reason: "install" as chrome.runtime.OnInstalledReason });
    expect(await stored()).toBeUndefined();
  });

  it("keeps the older version while a notice is unread", async () => {
    await chrome.storage.local.set({ [KEY]: "1.0.2.1000" });
    await update("1.0.3.1002");
    expect(await stored()).toBe("1.0.2.1000");
  });
});

describe("release selection", () => {
  const releases = ["1.0.10", "1.0.4", "1.0.3"].map((version) => ({ version, items: [] }));

  it("compares numerically and ignores the build number and suffix", () => {
    expect(compareReleases("1.0.10", "1.0.9")).toBe(1);
    expect(compareReleases("1.0.4.1000", "1.0.4-beta.1")).toBe(0);
  });

  it("returns every release the user skipped, up to the installed one", () => {
    const versions = (from: string, to: string) =>
      releasesSince(from, to, releases).map((release) => release.version);
    expect(versions("1.0.2", "1.0.4")).toEqual(["1.0.4", "1.0.3"]);
    expect(versions("1.0.4", "1.0.4")).toEqual([]);
    expect(latestRelease("1.0.5", releases)?.version).toBe("1.0.4");
    expect(latestRelease("1.0.0", releases)).toBeNull();
  });

  it("lists releases newest first, each with existing texts", () => {
    WHATS_NEW.forEach(({ version, items }, index) => {
      const next = WHATS_NEW[index + 1] as { version: string } | undefined;
      if (next) expect(compareReleases(version, next.version)).toBe(1);
      expect(items.length).toBeGreaterThan(0);
      for (const key of items) {
        const text = key
          .split(".")
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], en);
        expect(text, key).toEqual(expect.any(String));
      }
    });
  });
});
