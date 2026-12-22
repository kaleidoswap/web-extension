import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  POPUP_VIEW_URL,
  TAB_VIEW_URL,
  canOpenInTab,
  isPopupView,
  isTabView,
  openInTab,
} from "@/lib/runtime/view-context";

// view-context reads `window.location` and the chrome.tabs/windows APIs, none
// of which tests/unit/setup.ts provides (the unit env is plain node). Each test
// installs what it needs onto globalThis and afterEach tears it back down, so a
// surface left behind by one test can't leak into the next.

type GlobalWithSurfaces = {
  window?: unknown;
  chrome: Record<string, unknown>;
};

const g = globalThis as unknown as GlobalWithSurfaces;

/** Fake just enough of `window` for isTabView() + the self-close. */
function installWindow(search: string): { close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  g.window = { location: { search }, close };
  return { close };
}

function installTabs(overrides: Record<string, unknown> = {}) {
  const tabs = {
    query: vi.fn().mockResolvedValue([]),
    create: vi.fn().mockResolvedValue({ id: 1 }),
    update: vi.fn().mockResolvedValue({}),
    ...overrides,
  };
  const windows = { update: vi.fn().mockResolvedValue({}) };
  g.chrome.tabs = tabs;
  g.chrome.windows = windows;
  g.chrome.runtime = {
    ...(g.chrome.runtime as Record<string, unknown>),
    getURL: (path: string) => `chrome-extension://abc/${path}`,
  };
  return { tabs, windows };
}

beforeEach(() => {
  installWindow("");
});

afterEach(() => {
  vi.restoreAllMocks();
  delete g.window;
  delete g.chrome.tabs;
  delete g.chrome.windows;
});

describe("isTabView", () => {
  it("is false in the side panel / popup (no marker on the URL)", () => {
    installWindow("");
    expect(isTabView()).toBe(false);
  });

  it("is true for the expanded full-tab view", () => {
    installWindow("?view=tab");
    expect(isTabView()).toBe(true);
  });

  it("recognises the marker alongside other query params", () => {
    installWindow("?foo=1&view=tab&bar=2");
    expect(isTabView()).toBe(true);
  });

  it("ignores a different value for the same param", () => {
    installWindow("?view=panel");
    expect(isTabView()).toBe(false);
  });

  it("is false when there is no window at all (service-worker import)", () => {
    delete g.window;
    expect(isTabView()).toBe(false);
  });
});

describe("isPopupView", () => {
  it("is true only for the explicit popup marker", () => {
    installWindow("?view=popup");
    expect(isPopupView()).toBe(true);
    installWindow("");
    expect(isPopupView()).toBe(false);
    installWindow("?view=tab");
    expect(isPopupView()).toBe(false);
  });

  it("matches the popup URL installed by the background fallback", () => {
    installWindow(`?${POPUP_VIEW_URL.split("?")[1]}`);
    expect(isPopupView()).toBe(true);
  });
});

describe("TAB_VIEW_URL", () => {
  it("carries the marker isTabView() looks for", () => {
    // Guards against the constant and the parser drifting apart — a rename on
    // one side alone would silently disable the widened tab layout.
    installWindow(`?${TAB_VIEW_URL.split("?")[1]}`);
    expect(isTabView()).toBe(true);
  });
});

describe("canOpenInTab", () => {
  it("is true in the side panel when chrome.tabs is available", () => {
    installWindow("");
    installTabs();
    expect(canOpenInTab()).toBe(true);
  });

  it("is false once already in the expanded tab", () => {
    // The affordance must hide itself there — otherwise the tab offers to
    // re-open itself.
    installWindow("?view=tab");
    installTabs();
    expect(canOpenInTab()).toBe(false);
  });

  it("is false when chrome.tabs is unavailable", () => {
    installWindow("");
    expect(canOpenInTab()).toBe(false);
  });
});

describe("openInTab", () => {
  it("opens a new tab at the marked URL when none is open", async () => {
    const { close } = installWindow("");
    const { tabs } = installTabs();

    await openInTab();

    expect(tabs.create).toHaveBeenCalledWith({
      url: `chrome-extension://abc/${TAB_VIEW_URL}`,
    });
    expect(close).toHaveBeenCalled();
  });

  it("focuses an existing expanded tab instead of duplicating it", async () => {
    const { close } = installWindow("");
    const { tabs, windows } = installTabs({
      query: vi.fn().mockResolvedValue([{ id: 42, windowId: 7 }]),
    });

    await openInTab();

    expect(tabs.update).toHaveBeenCalledWith(42, { active: true });
    expect(windows.update).toHaveBeenCalledWith(7, { focused: true });
    expect(tabs.create).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("still opens a tab when query throws (missing tabs permission)", async () => {
    const { close } = installWindow("");
    const { tabs } = installTabs({
      query: vi.fn().mockRejectedValue(new Error("no permission")),
    });

    await openInTab();

    expect(tabs.create).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("does not close the expanded tab itself", async () => {
    // Guard: the button is hidden in the tab view, but the helper must stay
    // safe if it's ever wired up somewhere else.
    const { close } = installWindow("?view=tab");
    installTabs();

    await openInTab();

    expect(close).not.toHaveBeenCalled();
  });

  it("is a no-op without chrome.tabs", async () => {
    const { close } = installWindow("");

    await expect(openInTab()).resolves.toBeUndefined();
    expect(close).not.toHaveBeenCalled();
  });

  it("survives a surface that refuses to self-close", async () => {
    installWindow("");
    const { tabs } = installTabs();
    (g.window as { close: () => void }).close = () => {
      throw new Error("cannot close");
    };

    await expect(openInTab()).resolves.toBeUndefined();
    expect(tabs.create).toHaveBeenCalled();
  });
});
