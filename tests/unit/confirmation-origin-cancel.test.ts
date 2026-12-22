import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import {
  cancelConfirmationsForOrigin,
  handleConfirmationResponse,
  showDappConfirmation,
  showUserConfirmationDetailed,
} from "@/background/confirmations";
import {
  getPersistedConfirmation,
  listPersistedConfirmations,
  persistConfirmation,
} from "@/background/confirmation-store";

const SITE = "https://shop.example";
const OTHER = "https://other.example";

function requestIdOf(call: number): string {
  const { url } = vi.mocked(chrome.windows.create).mock.calls[call][0] as { url: string };
  return new URLSearchParams(url.split("?")[1]).get("requestId")!;
}

describe("confirmations bound to a site", () => {
  const chromeGlobal = globalThis as unknown as { chrome: Record<string, unknown> };
  let originalWindows: unknown;
  let originalRuntime: Record<string, unknown>;
  let nextWindowId = 20;

  beforeEach(() => {
    clearStorage();
    originalWindows = chromeGlobal.chrome.windows;
    originalRuntime = chromeGlobal.chrome.runtime as Record<string, unknown>;
    chromeGlobal.chrome.windows = {
      create: vi.fn().mockImplementation(async () => ({ id: nextWindowId++ })),
      remove: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn().mockResolvedValue([]),
      getLastFocused: vi.fn().mockResolvedValue({ left: 0, top: 0, width: 1200, height: 800 }),
    };
    chromeGlobal.chrome.runtime = { ...originalRuntime, getURL: (path: string) => path };
  });

  afterEach(() => {
    chromeGlobal.chrome.windows = originalWindows;
    chromeGlobal.chrome.runtime = originalRuntime;
  });

  it("denies a revoked site's open action prompt and closes its window", async () => {
    const result = showDappConfirmation(
      { type: "WEBLN_SEND_PAYMENT", domain: "shop.example", params: {} },
      SITE,
    );
    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledTimes(1));
    const requestId = requestIdOf(0);
    const windowId = (await vi.mocked(chrome.windows.create).mock.results[0].value).id;

    await cancelConfirmationsForOrigin(SITE);

    await expect(result).resolves.toBe(false);
    expect(chrome.windows.remove).toHaveBeenCalledWith(windowId);
    await expect(handleConfirmationResponse({ approved: true, requestId })).resolves.toMatchObject({
      success: false,
    });
    await vi.waitFor(async () => expect(await getPersistedConfirmation(requestId)).toBeUndefined());
  });

  it("ends a revoked site's connect prompt as closed, not denied", async () => {
    const result = showUserConfirmationDetailed({
      type: "CONNECT_WEBAPP",
      domain: "shop.example",
      params: { origin: SITE, nostr: true },
    });
    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledTimes(1));
    await cancelConfirmationsForOrigin(SITE);
    await expect(result).resolves.toMatchObject({ approved: false, closed: true });
  });

  it("leaves other sites' prompts open", async () => {
    const result = showDappConfirmation(
      { type: "WEBLN_SEND_PAYMENT", domain: "other.example", params: {} },
      OTHER,
    );
    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledTimes(1));
    await cancelConfirmationsForOrigin(SITE);
    expect(chrome.windows.remove).not.toHaveBeenCalled();
    await handleConfirmationResponse({ approved: true, requestId: requestIdOf(0) });
    await expect(result).resolves.toBe(true);
  });

  it("closes a revoked site's prompt left open by a restarted worker", async () => {
    await persistConfirmation({
      type: "WEBLN_SIGN_MESSAGE",
      domain: "shop.example",
      params: {},
      origin: SITE,
      requestId: "orphan",
      timestamp: Date.now(),
      dappAction: true,
    });
    await persistConfirmation({
      type: "WEBLN_SIGN_MESSAGE",
      domain: "other.example",
      params: {},
      origin: OTHER,
      requestId: "kept",
      timestamp: Date.now(),
      dappAction: true,
    });
    vi.mocked(chrome.windows.getAll).mockResolvedValue([
      { id: 5, tabs: [{ url: "confirmation-popup.html?requestId=orphan" }] },
      { id: 6, tabs: [{ url: "confirmation-popup.html?requestId=kept" }] },
    ] as chrome.windows.Window[]);

    await cancelConfirmationsForOrigin(SITE);

    expect((await listPersistedConfirmations()).map((entry) => entry.requestId)).toEqual(["kept"]);
    expect(chrome.windows.remove).toHaveBeenCalledExactlyOnceWith(5);
  });

  it("opens a connect prompt unfocused while another site's payment is pending", async () => {
    const payment = showDappConfirmation(
      { type: "WEBLN_SEND_PAYMENT", domain: "shop.example", params: {} },
      SITE,
    );
    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledTimes(1));
    expect(chrome.windows.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ focused: true }),
    );

    const connect = showUserConfirmationDetailed({
      type: "CONNECT_WEBAPP",
      domain: "other.example",
      params: { origin: OTHER },
    });
    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledTimes(2));
    expect(chrome.windows.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ focused: false }),
    );

    await handleConfirmationResponse({ approved: true, requestId: requestIdOf(0) });
    await expect(payment).resolves.toBe(true);
    await handleConfirmationResponse({ approved: false, requestId: requestIdOf(1) });
    await expect(connect).resolves.toMatchObject({ approved: false });

    const later = showUserConfirmationDetailed({
      type: "CONNECT_WEBAPP",
      domain: "other.example",
      params: { origin: OTHER },
    });
    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledTimes(3));
    expect(chrome.windows.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ focused: true }),
    );
    await handleConfirmationResponse({ approved: false, requestId: requestIdOf(2) });
    await later;
  });
});
