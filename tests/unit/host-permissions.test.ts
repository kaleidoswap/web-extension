import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureOriginPermission,
  ensureOriginsPermission,
  getOriginPermissionPattern,
  hasOriginPermission,
} from "@/lib/runtime/host-permissions";

// host-permissions doesn't take chrome.permissions through tests/unit/setup.ts,
// so each test installs its own mock under globalThis.chrome.permissions.
// Restored via vi.restoreAllMocks + manual deletion in afterEach.

type PermsMock = {
  contains?: ReturnType<typeof vi.fn>;
  request?: ReturnType<typeof vi.fn>;
};

function installChromePermissions(perms: PermsMock | null): void {
  const chromeAny = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
  if (perms === null) {
    delete chromeAny.permissions;
  } else {
    chromeAny.permissions = perms;
  }
}

describe("getOriginPermissionPattern", () => {
  it("returns the canonical {origin}/* host pattern for a fully-qualified URL", () => {
    expect(getOriginPermissionPattern("https://example.com/foo/bar")).toBe(
      "https://example.com/*",
    );
    expect(getOriginPermissionPattern("https://example.com")).toBe(
      "https://example.com/*",
    );
    // Different scheme, default port included
    expect(getOriginPermissionPattern("http://example.com:8080/")).toBe(
      "http://example.com:8080/*",
    );
  });

  it("strips path, query, and fragment", () => {
    expect(
      getOriginPermissionPattern("https://example.com/path?q=1#frag"),
    ).toBe("https://example.com/*");
  });

  it("maps WebSocket relay schemes to Chrome host-permission schemes", () => {
    expect(getOriginPermissionPattern("wss://relay.example.com/socket")).toBe(
      "https://relay.example.com/*",
    );
    expect(getOriginPermissionPattern("ws://127.0.0.1:3001/socket")).toBe(
      "http://127.0.0.1:3001/*",
    );
  });

  it("throws a labeled error on an unparseable URL", () => {
    expect(() => getOriginPermissionPattern("not-a-url")).toThrow(
      /Invalid URL: not-a-url/,
    );
    expect(() => getOriginPermissionPattern("")).toThrow(/Invalid URL:/);
  });
});

describe("hasOriginPermission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    installChromePermissions(null);
  });

  it("returns true (permissive default) when chrome.permissions is unavailable", async () => {
    // Web-page context (popup running under jsdom) — no chrome.permissions
    // is the documented "trust by default" path.
    installChromePermissions(null);
    expect(await hasOriginPermission("https://example.com")).toBe(true);
  });

  it("returns true when chrome.permissions.contains resolves true", async () => {
    const contains = vi.fn().mockResolvedValue(true);
    installChromePermissions({ contains });
    expect(await hasOriginPermission("https://example.com")).toBe(true);
    expect(contains).toHaveBeenCalledWith({
      origins: ["https://example.com/*"],
    });
  });

  it("returns false when chrome.permissions.contains resolves false", async () => {
    const contains = vi.fn().mockResolvedValue(false);
    installChromePermissions({ contains });
    expect(await hasOriginPermission("https://other.example")).toBe(false);
  });

  it("returns false (defensive) when chrome.permissions.contains throws", async () => {
    const contains = vi.fn().mockRejectedValue(new Error("perms broken"));
    installChromePermissions({ contains });
    // Better to refuse the action than to surface a confusing error.
    expect(await hasOriginPermission("https://example.com")).toBe(false);
  });
});

describe("ensureOriginPermission / ensureOriginsPermission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    installChromePermissions(null);
  });

  it("no-ops on an empty/whitespace URL", async () => {
    await ensureOriginPermission("");
    await ensureOriginPermission("   ");
    // No chrome.permissions installed → still resolved cleanly via the
    // early-return rather than an "Invalid URL" throw deeper down.
  });

  it("no-ops when chrome.permissions is unavailable (web-page context)", async () => {
    installChromePermissions(null);
    await expect(
      ensureOriginPermission("https://example.com"),
    ).resolves.toBeUndefined();
  });

  it("requests a single origin pattern when user accepts", async () => {
    const contains = vi.fn().mockResolvedValue(true);
    const request = vi.fn().mockResolvedValue(true);
    installChromePermissions({ contains, request });

    await ensureOriginPermission("https://example.com/path");

    expect(contains).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith({
      origins: ["https://example.com/*"],
    });
  });

  it("batches multiple origin patterns into one permission request", async () => {
    const request = vi.fn().mockResolvedValue(true);
    installChromePermissions({ request });

    await ensureOriginsPermission([
      "https://maker.example/path",
      "http://localhost:3001/api",
    ]);

    expect(request).toHaveBeenCalledWith({
      origins: ["https://maker.example/*", "http://localhost:3001/*"],
    });
  });

  it("trims blank URLs and deduplicates origin patterns", async () => {
    const request = vi.fn().mockResolvedValue(true);
    installChromePermissions({ request });

    await ensureOriginsPermission([
      "  https://example.com/a  ",
      "",
      "https://example.com/b",
      "   ",
    ]);

    expect(request).toHaveBeenCalledWith({
      origins: ["https://example.com/*"],
    });
  });

  it("gives up on a prompt nobody answers when given a timeout", async () => {
    vi.useFakeTimers();
    try {
      installChromePermissions({ request: vi.fn(() => new Promise(() => {})) });
      const pending = ensureOriginsPermission(["https://example.com"], { timeoutMs: 15_000 });
      const outcome = expect(pending).rejects.toThrow(/No answer to the permission prompt/);
      await vi.advanceTimersByTimeAsync(15_000);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects when the user denies the permission request", async () => {
    const contains = vi.fn().mockResolvedValue(false);
    const request = vi.fn().mockResolvedValue(false);
    installChromePermissions({ contains, request });

    await expect(
      ensureOriginPermission("https://example.com"),
    ).rejects.toThrow(/Permission denied for: https:\/\/example\.com/);
  });

  it("rejects with a clear error when chrome.permissions.request itself is unavailable", async () => {
    // Some Chromium derivatives expose `.contains` without `.request`.
    const contains = vi.fn().mockResolvedValue(false);
    installChromePermissions({ contains });

    await expect(
      ensureOriginPermission("https://example.com"),
    ).rejects.toThrow(/Missing host permission for https:\/\/example\.com\/\*/);
  });

  it("uses the canonical origin pattern for permission requests", async () => {
    const contains = vi.fn().mockResolvedValue(false);
    const request = vi.fn().mockResolvedValue(true);
    installChromePermissions({ contains, request });

    await ensureOriginPermission("https://example.com:8443/some/deep/path");

    const expected = "https://example.com:8443/*";
    expect(contains).not.toHaveBeenCalled();
    expect(request.mock.calls[0][0]).toEqual({ origins: [expected] });
  });
});
