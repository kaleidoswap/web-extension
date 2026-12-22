import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import { CONFIRMATION_TIMEOUT_MS } from "@/lib/confirmation-timing";
import {
  ensureConfirmationLifecycleRegistered,
  handleConfirmationResponse,
  setConfirmationSlowPathCompleter,
  setConnectSlowPathApprover,
  showDappConfirmation,
  showUserConfirmationDetailed,
} from "@/background/confirmations";
import { getPersistedConfirmation, persistConfirmation } from "@/background/confirmation-store";

const REQUEST = { type: "CONNECT_WEBAPP", domain: "primal.net", params: { nostr: true } };

function open() {
  let requestId = "";
  const result = showUserConfirmationDetailed(REQUEST, (id) => {
    requestId = id;
  });
  return { result, requestId: () => requestId };
}

describe("confirmation timeouts", () => {
  const chromeGlobal = globalThis as unknown as { chrome: Record<string, unknown> };
  let originalWindows: unknown;
  let originalRuntime: Record<string, unknown>;

  beforeEach(() => {
    clearStorage();
    originalWindows = chromeGlobal.chrome.windows;
    originalRuntime = chromeGlobal.chrome.runtime as Record<string, unknown>;
    chromeGlobal.chrome.windows = {
      create: vi.fn().mockResolvedValue({ id: 7 }),
      remove: vi.fn().mockResolvedValue(undefined),
      getLastFocused: vi.fn().mockResolvedValue({ left: 0, top: 0, width: 1200, height: 800 }),
    };
    chromeGlobal.chrome.runtime = { ...originalRuntime, getURL: (path: string) => path };
  });

  afterEach(() => {
    setConfirmationSlowPathCompleter(null);
    setConnectSlowPathApprover(null);
    vi.useRealTimers();
    chromeGlobal.chrome.windows = originalWindows;
    chromeGlobal.chrome.runtime = originalRuntime;
  });

  it("marks an unanswered prompt as timed out", async () => {
    vi.useFakeTimers();
    const { result } = open();
    await vi.advanceTimersByTimeAsync(CONFIRMATION_TIMEOUT_MS + 1);
    await expect(result).resolves.toEqual({
      approved: false,
      data: undefined,
      timedOut: true,
    });
  });

  it("releases the timeout after an explicit response", async () => {
    vi.useFakeTimers();
    const { result, requestId } = open();
    await vi.advanceTimersByTimeAsync(0);
    await handleConfirmationResponse({ approved: true, requestId: requestId() });
    await expect(result).resolves.toMatchObject({ approved: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects approval at the absolute deadline even if the timer has not run", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const { result, requestId } = open();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(start + CONFIRMATION_TIMEOUT_MS);
    await expect(
      handleConfirmationResponse({ approved: true, requestId: requestId() }),
    ).resolves.toMatchObject({ success: false });
    await expect(result).resolves.toMatchObject({ approved: false, timedOut: true });
    expect(chrome.windows.remove).toHaveBeenCalledWith(7);
  });

  it("discards an expired response after a worker restart and rejects its relay continuation", async () => {
    const requestId = "expired-persisted";
    await persistConfirmation({
      ...REQUEST,
      requestId,
      params: { origin: "https://primal.net" },
      timestamp: Date.now() - CONFIRMATION_TIMEOUT_MS,
    });
    const connect = vi.fn().mockResolvedValue(undefined);
    const complete = vi.fn().mockResolvedValue(undefined);
    setConnectSlowPathApprover(connect);
    setConfirmationSlowPathCompleter(complete);

    await expect(handleConfirmationResponse({ approved: true, requestId })).resolves.toMatchObject({
      success: false,
    });
    expect(connect).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledExactlyOnceWith(requestId, false);
    expect(await getPersistedConfirmation(requestId)).toBeUndefined();
  });

  it("consumes concurrent responses after a restart exactly once", async () => {
    const requestId = "current-persisted";
    await persistConfirmation({ ...REQUEST, requestId, timestamp: Date.now() });
    const complete = vi.fn().mockResolvedValue(undefined);
    setConfirmationSlowPathCompleter(complete);

    const responses = await Promise.all([
      handleConfirmationResponse({ approved: true, requestId }),
      handleConfirmationResponse({ approved: true, requestId }),
    ]);
    expect(responses.map((response) => response.success)).toEqual([true, false]);
    expect(complete).toHaveBeenCalledExactlyOnceWith(requestId, true);
  });

  it("rejects a payment on focus dismissal without treating it as explicit user denial", async () => {
    const result = showDappConfirmation(
      { type: "WEBLN_SEND_PAYMENT", domain: "primal.net", params: {} },
      "https://primal.net",
    );
    const expected = expect(result).rejects.toMatchObject({ code: "POPUP_CLOSED" });
    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledTimes(1));
    const call = vi.mocked(chrome.windows.create).mock.calls[0][0] as { url: string };
    const requestId = new URLSearchParams(call.url.split("?")[1]).get("requestId")!;
    await handleConfirmationResponse({
      approved: false,
      requestId,
      responseData: { closed: true },
    });
    await expected;
  });

  it("closes a window that finishes opening after its request expired", async () => {
    vi.useFakeTimers();
    Object.assign(chrome.windows, { onRemoved: { addListener: vi.fn() } });
    let finishOpening!: (popup: chrome.windows.Window) => void;
    vi.mocked(chrome.windows.create).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOpening = resolve;
        }),
    );
    ensureConfirmationLifecycleRegistered();
    const { result } = open();
    await vi.advanceTimersByTimeAsync(2 * CONFIRMATION_TIMEOUT_MS);
    await expect(result).resolves.toMatchObject({ approved: false, timedOut: true });
    finishOpening({ id: 12 } as chrome.windows.Window);
    await vi.advanceTimersByTimeAsync(0);
    expect(chrome.windows.remove).toHaveBeenCalledWith(12);
  });

  it("marks the popup's own countdown expiry as timed out", async () => {
    const { result, requestId } = open();
    await vi.waitFor(() => expect(requestId()).not.toBe(""));
    await handleConfirmationResponse({
      approved: false,
      requestId: requestId(),
      responseData: { timedOut: true },
    });
    await expect(result).resolves.toMatchObject({ approved: false, timedOut: true });
  });

  it("does not mark an explicit denial as timed out", async () => {
    const { result, requestId } = open();
    await vi.waitFor(() => expect(requestId()).not.toBe(""));
    await handleConfirmationResponse({ approved: false, requestId: requestId() });
    const settled = await result;
    expect(settled.approved).toBe(false);
    expect(settled.timedOut).toBeUndefined();
  });
});
