import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import { hasPendingConfirmations } from "@/background/confirmations";
import { persistConfirmation } from "@/background/confirmation-store";
import { getOriginPermission, isApprovedWebAppOrigin } from "@/background/permission-store";
import { clearConnectBackoffs } from "@/background/connect-rejections";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

// An approval popup that goes away without an answer is not a refusal: the page
// has to be able to tell the two apart, and ask again after the first.

const ORIGIN = "https://dapp.example";
const DOMAIN = "dapp.example";
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// The window-removed listener is registered once per module instance, so one
// shared mock keeps hold of it across tests.
const onRemovedListeners = vi.fn();
let nextWindowId = 100;

function setup() {
  const adapter = { protocolName: "SPARK", isConnected: () => true };
  const manager = {
    getActiveProtocol: () => "SPARK",
    getActiveAdapter: vi.fn(() => adapter),
    getSupportedProtocols: () => ["SPARK"],
    getAdapter: vi.fn(() => adapter),
  };
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => MNEMONIC,
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string) => {
    const p = handlers.handleWebAppRequest({
      type,
      params: {},
      origin: ORIGIN,
      domain: DOMAIN,
    });
    p.catch(() => {});
    return p;
  };
  const enable = () => request("ENABLE");
  return { handlers, enable, request };
}

async function connectPrompt(ignoreId?: string): Promise<{ requestId: string; windowId: number }> {
  let requestId = "";
  await vi.waitFor(async () => {
    const stored = await chrome.storage.session.get("pendingConfirmations");
    const entries = Object.values(
      (stored.pendingConfirmations ?? {}) as Record<string, { type: string; requestId: string }>,
    );
    const found = entries.find((c) => c.type === "CONNECT_WEBAPP" && c.requestId !== ignoreId);
    expect(found).toBeDefined();
    requestId = found!.requestId;
  });
  // The window for THIS request: earlier tests' calls share the same mock.
  const createMock = vi.mocked(chrome.windows.create);
  let index = -1;
  await vi.waitFor(() => {
    const matches = createMock.mock.calls
      .map((call, i) => (String((call[0] as { url?: string }).url).includes(requestId) ? i : -1))
      .filter((i) => i >= 0);
    index = matches.at(-1) ?? -1;
    expect(index).toBeGreaterThanOrEqual(0);
  });
  const created = createMock.mock.results[index].value as Promise<{ id: number }>;
  return { requestId, windowId: (await created).id };
}

function closeWindow(windowId: number) {
  const listener = onRemovedListeners.mock.calls[0]?.[0] as ((id: number) => void) | undefined;
  expect(listener, "window-removed listener registered").toBeTypeOf("function");
  listener!(windowId);
}

beforeAll(() => {
  Object.assign(chrome, {
    windows: {
      create: vi.fn(async () => ({ id: nextWindowId++ })),
      remove: vi.fn().mockResolvedValue(undefined),
      getLastFocused: vi.fn().mockRejectedValue(new Error("no window")),
      getAll: vi.fn().mockResolvedValue([]),
      onRemoved: { addListener: onRemovedListeners },
    },
    runtime: {
      ...chrome.runtime,
      getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
    },
  });
});

beforeEach(async () => {
  await clearStorage();
});

describe("a closed approval window versus an explicit denial", () => {
  it("rejects with POPUP_CLOSED, not a denial, when the window is closed unanswered", async () => {
    const { enable } = setup();
    const pending = enable();
    const { windowId } = await connectPrompt();

    closeWindow(windowId);

    const error = await pending.then(
      () => null,
      (e: Error & { code?: string }) => e,
    );
    expect(error).not.toBeNull();
    expect(error!.code).toBe("POPUP_CLOSED");
    // The page treats these words as a refusal and would block further calls.
    expect(error!.message).not.toMatch(/cancel|denied|reject/i);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
  });

  it("still reports an explicit Deny as a denial", async () => {
    const { enable, handlers } = setup();
    const pending = enable();
    const { requestId } = await connectPrompt();

    await handlers.handleConfirmationResponse({ approved: false, requestId });

    const error = await pending.then(
      () => null,
      (e: Error & { code?: string }) => e,
    );
    expect(error!.message).toBe("Website connection cancelled by user");
    expect(error!.code).toBeUndefined();
  });

  it("holds back a page that asks again on its own after the window was closed", async () => {
    const { enable } = setup();
    const first = enable();
    const { windowId } = await connectPrompt();
    closeWindow(windowId);
    await first.catch(() => {});

    await expect(enable()).rejects.toMatchObject({ code: "CONNECT_BACKOFF" });
    const stored = await chrome.storage.session.get("pendingConfirmations");
    expect(Object.keys(stored.pendingConfirmations ?? {})).toHaveLength(0);
  });

  it("lets the page ask again once the closed-window back-off is cleared", async () => {
    const { enable, handlers } = setup();
    const first = enable();
    const { windowId } = await connectPrompt();
    closeWindow(windowId);
    await first.catch(() => {});

    await clearConnectBackoffs(ORIGIN);
    const second = enable();
    await vi.waitFor(async () => {
      const stored = await chrome.storage.session.get("pendingConfirmations");
      expect(Object.keys(stored.pendingConfirmations ?? {})).toHaveLength(1);
    });
    const { requestId } = await connectPrompt();
    await handlers.handleConfirmationResponse({ approved: true, requestId });
    await expect(second).resolves.toMatchObject({ enabled: true });
  });

  it("shares one prompt between concurrent enable() calls", async () => {
    const { enable, handlers } = setup();
    const calls = [enable(), enable(), enable()];
    const { requestId } = await connectPrompt();

    const stored = await chrome.storage.session.get("pendingConfirmations");
    expect(Object.keys(stored.pendingConfirmations ?? {})).toHaveLength(1);

    await handlers.handleConfirmationResponse({ approved: true, requestId });
    for (const call of calls) {
      await expect(call).resolves.toMatchObject({ enabled: true });
    }
  });

  it("does not prompt again right after an explicit Deny", async () => {
    const { enable, handlers } = setup();
    const first = enable();
    const { requestId } = await connectPrompt();
    await handlers.handleConfirmationResponse({ approved: false, requestId });
    await first.catch(() => {});

    const error = await enable().then(
      () => null,
      (e: Error & { code?: string }) => e,
    );
    expect(error?.code).toBe("CONNECT_BACKOFF");
    // Not a fresh refusal: the page must not read it as one.
    expect(error?.message).not.toMatch(/cancel|denied|reject/i);
    const stored = await chrome.storage.session.get("pendingConfirmations");
    expect(Object.keys(stored.pendingConfirmations ?? {})).toHaveLength(0);
  });

  it("connects after the back-off is cleared in settings", async () => {
    const { enable, handlers } = setup();
    const first = enable();
    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: (await connectPrompt()).requestId,
    });
    await first.catch(() => {});

    await clearConnectBackoffs(ORIGIN);
    const second = enable();
    const { requestId } = await connectPrompt();
    await handlers.handleConfirmationResponse({ approved: true, requestId });
    await expect(second).resolves.toMatchObject({ enabled: true });
  });

  it("does not hold back WebLN after the Nostr prompt was declined", async () => {
    const { enable, request, handlers } = setup();
    const nostr = request("NOSTR_GET_PUBLIC_KEY");
    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: (await connectPrompt()).requestId,
    });
    await expect(nostr).rejects.toThrow("Website connection cancelled by user");
    await expect(request("NOSTR_GET_PUBLIC_KEY")).rejects.toMatchObject({
      code: "CONNECT_BACKOFF",
    });

    const webln = enable();
    const { requestId } = await connectPrompt();
    await handlers.handleConfirmationResponse({ approved: true, requestId });
    await expect(webln).resolves.toMatchObject({ enabled: true });
  });

  it("reports an open prompt so the service worker is kept alive", async () => {
    const { enable, handlers } = setup();
    expect(hasPendingConfirmations()).toBe(false);

    const pending = enable();
    const { requestId } = await connectPrompt();
    expect(hasPendingConfirmations()).toBe(true);

    await handlers.handleConfirmationResponse({ approved: false, requestId });
    await pending.catch(() => {});
    expect(hasPendingConfirmations()).toBe(false);
  });
});

describe("opening the approval window", () => {
  const offscreenReference = { left: 1800, top: 900, width: 600, height: 400 };

  it("falls back to default placement when Chrome refuses the bounds", async () => {
    vi.mocked(chrome.windows.getLastFocused).mockResolvedValueOnce(offscreenReference as never);
    vi.mocked(chrome.windows.create).mockRejectedValueOnce(
      new Error(
        "Invalid value for bounds. Bounds must be at least 50% within visible screen space.",
      ),
    );
    const { enable, handlers } = setup();
    const pending = enable();

    const { requestId } = await connectPrompt();

    const calls = vi.mocked(chrome.windows.create).mock.calls.slice(-2);
    expect(calls[0][0]).toMatchObject({ left: expect.any(Number), top: expect.any(Number) });
    expect(calls[1][0]).not.toHaveProperty("left");
    expect(calls[1][0]).toMatchObject({ width: 400, height: 560, focused: true });

    await handlers.handleConfirmationResponse({ approved: true, requestId });
    await expect(pending).resolves.toMatchObject({ enabled: true });
  });

  it("reports POPUP_CLOSED, not a denial, when no window can be opened", async () => {
    vi.mocked(chrome.windows.create).mockRejectedValueOnce(new Error("no window"));
    const { enable } = setup();

    const error = await enable().then(
      () => null,
      (e: Error & { code?: string }) => e,
    );

    expect(error?.code).toBe("POPUP_CLOSED");
    expect(error?.message).not.toMatch(/cancel|denied|reject/i);
  });
});

describe("an approval given after the service worker restarted", () => {
  // The live resolver is gone, so only the persisted record remains.
  async function orphanedPrompt(params: Record<string, unknown>) {
    const requestId = `confirmation_orphan_${Math.random().toString(36).slice(2)}`;
    await persistConfirmation({
      type: "CONNECT_WEBAPP",
      domain: DOMAIN,
      params,
      requestId,
      timestamp: Date.now(),
    });
    return requestId;
  }

  it("records the connection so the page's retry needs no second prompt", async () => {
    const { handlers } = setup();
    const requestId = await orphanedPrompt({ origin: ORIGIN });

    const result = await handlers.handleConfirmationResponse({
      approved: true,
      requestId,
      responseData: { methods: ["sendPayment"] },
    });

    expect(result).toEqual({ success: true });
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(true);
    expect((await getOriginPermission(ORIGIN))?.methods).toEqual(["sendPayment"]);
  });

  it("replaces the orphaned prompt when the page asks again", async () => {
    const { enable } = setup();
    const orphanId = await orphanedPrompt({ origin: ORIGIN });
    vi.mocked(chrome.windows.getAll).mockResolvedValueOnce([
      {
        id: 4242,
        tabs: [
          {
            url: `chrome-extension://test-extension-id/confirmation-popup.html?requestId=${orphanId}`,
          },
        ],
      },
    ] as never);

    const pending = enable();
    pending.catch(() => {});
    const { requestId } = await connectPrompt(orphanId);

    expect(requestId).not.toBe(orphanId);
    expect(chrome.windows.remove).toHaveBeenCalledWith(4242);
    const stored = await chrome.storage.session.get("pendingConfirmations");
    expect(Object.keys(stored.pendingConfirmations ?? {})).toEqual([requestId]);
  });

  it("does not connect the origin on a denial", async () => {
    const { handlers } = setup();
    const requestId = await orphanedPrompt({ origin: ORIGIN });

    await handlers.handleConfirmationResponse({ approved: false, requestId });

    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
  });

  it("leaves Nostr connect prompts to their own flow", async () => {
    const { handlers } = setup();
    const requestId = await orphanedPrompt({ origin: ORIGIN, nostr: true });

    await handlers.handleConfirmationResponse({ approved: true, requestId });

    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
  });
});
