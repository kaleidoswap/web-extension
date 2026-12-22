import { afterEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://dapp.example";

type Reply = { payload?: Record<string, unknown>; error?: { message: string; code?: string } };

async function loadInjected(answer: (type: string) => Reply, preset: Record<string, unknown> = {}) {
  const win = Object.assign(new EventTarget(), preset) as EventTarget & Record<string, unknown>;
  const requests: string[] = [];
  win.location = { origin: ORIGIN };
  win.postMessage = (data: Record<string, unknown>) => {
    if (data.type !== "RGB_LIGHTNING_REQUEST") return;
    const { type } = data.payload as { type: string };
    requests.push(type);
    const reply = answer(type);
    queueMicrotask(() => {
      const event = new MessageEvent("message", {
        origin: ORIGIN,
        data: {
          application: "KaleidoSwap",
          type: "RGB_LIGHTNING_RESPONSE",
          requestId: data.requestId,
          ...reply,
        },
      });
      Object.defineProperty(event, "source", { value: win });
      win.dispatchEvent(event);
    });
  };
  vi.stubGlobal("window", win);
  vi.resetModules();
  await import("@/injected");
  return { win, requests };
}

const DENIED: Reply = {
  error: { message: "Website connection cancelled by user", code: "USER_REJECTED" },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("provider install", () => {
  it("leaves a provider another wallet already defined", async () => {
    const otherWebln = { name: "other-wallet" };
    const { win } = await loadInjected(() => ({}), { webln: otherWebln });
    expect(win.webln).toBe(otherWebln);
    expect(win.webbtc).toBeDefined();
  });

  it("lets a wallet injected later define its own provider", async () => {
    const { win } = await loadInjected(() => ({}));
    const later = { name: "later-wallet" };
    Object.defineProperty(win, "webln", { value: later });
    expect(win.webln).toBe(later);
  });
});

describe("provider events", () => {
  it("removes Bitcoin and WebRGB listeners independently for the same event name", async () => {
    const { win } = await loadInjected(() => ({}));
    type Listener = (payload: unknown) => void;
    const bitcoin = win.bitcoin as {
      on(name: string, listener: Listener): void;
      removeListener(name: string, listener: Listener): void;
    };
    const rgb = win.rgb as {
      on(name: string, listener: Listener): void;
      off(name: string, listener: Listener): void;
    };
    const name = "transferReceived";
    const emit = (event: string) => {
      const message = new MessageEvent("message", {
        origin: ORIGIN,
        data: { application: "KaleidoSwap", type: "RGB_LIGHTNING_EVENT", event, payload: event },
      });
      Object.defineProperty(message, "source", { value: win });
      win.dispatchEvent(message);
    };
    const listener = vi.fn();
    bitcoin.on(name, listener);
    rgb.on(name, listener);
    bitcoin.removeListener(name, listener);
    emit(name);
    emit(`rgb:${name}`);
    expect(listener.mock.calls).toEqual([[`rgb:${name}`]]);
    rgb.off(name, listener);
    emit(`rgb:${name}`);
    expect(listener).toHaveBeenCalledOnce();
  });
});

describe("retry after a denied connect", () => {
  it("prompts again for webln.enable() once the short cooldown has passed", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let denied = false;
    const { win, requests } = await loadInjected(() => {
      if (!denied) {
        denied = true;
        return DENIED;
      }
      return { payload: { enabled: true } };
    });
    const webln = win.webln as { enable(): Promise<unknown>; enabled: boolean };

    await expect(webln.enable()).rejects.toMatchObject({ code: "USER_REJECTED" });
    await expect(webln.enable()).rejects.toMatchObject({ code: "USER_REJECTED" });
    expect(requests).toEqual(["WEBLN_ENABLE"]);

    now += 5_000;
    await webln.enable();
    expect(webln.enabled).toBe(true);
    expect(requests).toEqual(["WEBLN_ENABLE", "WEBLN_ENABLE"]);
  });

  it("lets window.nostr reach the background again after the cooldown", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { win, requests } = await loadInjected(() => DENIED);
    const nostr = win.nostr as { getPublicKey(): Promise<string> };

    await expect(nostr.getPublicKey()).rejects.toMatchObject({ code: "USER_REJECTED" });
    await expect(nostr.getPublicKey()).rejects.toMatchObject({ code: "USER_REJECTED" });
    expect(requests).toEqual(["NOSTR_GET_PUBLIC_KEY"]);

    now += 5_000;
    await expect(nostr.getPublicKey()).rejects.toMatchObject({ code: "USER_REJECTED" });
    expect(requests).toEqual(["NOSTR_GET_PUBLIC_KEY", "NOSTR_GET_PUBLIC_KEY"]);
  });
});
