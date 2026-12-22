import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import {
  CONNECT_REJECTION_TTL_MS,
  CONNECT_TIMEOUT_BACKOFF_MS,
  clearConnectBackoffs,
  clearConnectRejection,
  coalesceConnectPrompt,
  getConnectBackoff,
  isConnectRejected,
  listConnectBackoffs,
  recordConnectClosed,
  recordConnectRejection,
  recordConnectTimeout,
  type ConnectScope,
} from "@/background/connect-rejections";

// Denying a Nostr client's connect prompt must not reopen it on retry.

const ORIGIN = "https://primal.net";
const NOSTR: ConnectScope = { provider: "nostr", origin: ORIGIN };
const WEBAPP: ConnectScope = { provider: "webapp", origin: ORIGIN };

describe("connect rejections", () => {
  beforeEach(() => clearStorage());

  it("remembers a denial per origin until the TTL lapses", async () => {
    const now = 1_000_000;
    await recordConnectRejection(NOSTR, now);

    expect(await getConnectBackoff(NOSTR, now + 1)).toBe("denied");
    expect(
      await isConnectRejected({ provider: "nostr", origin: "https://other.example" }, now + 1),
    ).toBe(false);
    expect(await isConnectRejected(NOSTR, now + CONNECT_REJECTION_TTL_MS)).toBe(false);
  });

  it("keeps the Nostr and wallet connect prompts apart", async () => {
    const now = 1_000_000;
    await recordConnectRejection(NOSTR, now);
    expect(await isConnectRejected(WEBAPP, now + 1)).toBe(false);

    await recordConnectClosed(WEBAPP, now);
    expect(await getConnectBackoff(WEBAPP, now + 1)).toBe("closed");
    expect(await getConnectBackoff(NOSTR, now + 1)).toBe("denied");
  });

  it("holds back re-prompts after a timeout or a close only for the short backoff", async () => {
    const now = 1_000_000;
    await recordConnectTimeout(NOSTR, now);
    await recordConnectClosed(WEBAPP, now);

    expect(await getConnectBackoff(NOSTR, now + 1)).toBe("timedOut");
    for (const scope of [NOSTR, WEBAPP]) {
      expect(await isConnectRejected(scope, now + 4 * 60_000)).toBe(true);
      expect(await isConnectRejected(scope, now + CONNECT_TIMEOUT_BACKOFF_MS)).toBe(false);
    }
  });

  it("ignores malformed entries", async () => {
    const now = Date.now();
    await chrome.storage.session.set({ connectBackoffs: { [ORIGIN]: now } });
    expect(await getConnectBackoff(NOSTR, now + 1)).toBeUndefined();
    expect(await listConnectBackoffs(now + 1)).toEqual([]);
  });

  it("does not lose another site's backoff when recording concurrent outcomes", async () => {
    const another: ConnectScope = { provider: "nostr", origin: "https://another.example" };
    await Promise.all([recordConnectRejection(NOSTR), recordConnectTimeout(another)]);
    expect(await getConnectBackoff(NOSTR)).toBe("denied");
    expect(await getConnectBackoff(another)).toBe("timedOut");
  });

  it("forgets a denial once cleared", async () => {
    await recordConnectRejection(NOSTR);
    await clearConnectRejection(NOSTR);
    expect(await isConnectRejected(NOSTR)).toBe(false);
  });

  it("lists active backoffs and clears every one of a site", async () => {
    const now = Date.now();
    const other: ConnectScope = { provider: "webapp", origin: "https://other.example" };
    await recordConnectRejection(NOSTR, now);
    await recordConnectClosed(WEBAPP, now);
    await recordConnectTimeout(other, now);

    expect(await listConnectBackoffs(now + 1)).toEqual(
      expect.arrayContaining([
        {
          origin: ORIGIN,
          provider: "nostr",
          reason: "denied",
          until: now + CONNECT_REJECTION_TTL_MS,
        },
        {
          origin: ORIGIN,
          provider: "webapp",
          reason: "closed",
          until: now + CONNECT_TIMEOUT_BACKOFF_MS,
        },
      ]),
    );

    await clearConnectBackoffs(ORIGIN);
    expect(await isConnectRejected(NOSTR)).toBe(false);
    expect(await isConnectRejected(WEBAPP)).toBe(false);
    expect(await isConnectRejected(other)).toBe(true);
  });

  it("shares one prompt between concurrent calls from the same origin", async () => {
    let release!: () => void;
    const prompt = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));

    const first = coalesceConnectPrompt(ORIGIN, prompt);
    const second = coalesceConnectPrompt(ORIGIN, prompt);
    release();
    await Promise.all([first, second]);
    expect(prompt).toHaveBeenCalledTimes(1);

    await coalesceConnectPrompt(ORIGIN, async () => {});
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("rejects every caller sharing a denied prompt", async () => {
    const prompt = () => Promise.reject(new Error("Website connection cancelled by user"));
    const results = await Promise.allSettled([
      coalesceConnectPrompt(ORIGIN, prompt),
      coalesceConnectPrompt(ORIGIN, prompt),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  });
});

type Reply = { payload?: Record<string, unknown>; error?: { message: string; code?: string } };
type NostrProvider = {
  getPublicKey(): Promise<string>;
  signEvent(event: Record<string, unknown>): Promise<unknown>;
};

async function loadNostr(answer: (type: string) => Reply) {
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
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
  return { nostr: win.nostr as NostrProvider, requests };
}

const EVENT = { kind: 1, content: "hi", tags: [], created_at: 0 };

describe("window.nostr after a denied connect", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("stops reaching the background once the connect prompt is denied", async () => {
    const { nostr, requests } = await loadNostr(() => ({
      error: { message: "Website connection cancelled by user", code: "USER_REJECTED" },
    }));

    await expect(nostr.getPublicKey()).rejects.toMatchObject({ code: "USER_REJECTED" });
    await expect(nostr.getPublicKey()).rejects.toMatchObject({ code: "USER_REJECTED" });
    await expect(nostr.signEvent(EVENT)).rejects.toMatchObject({ code: "USER_REJECTED" });
    expect(requests).toEqual(["NOSTR_GET_PUBLIC_KEY"]);
  });

  it("keeps working after a single denied operation on a connected site", async () => {
    let signed = 0;
    const { nostr, requests } = await loadNostr((type) => {
      if (type === "NOSTR_SIGN_EVENT" && signed++ === 0) {
        return { error: { message: "Event signing cancelled by user", code: "USER_REJECTED" } };
      }
      return { payload: { pubkey: "ab".repeat(32), event: EVENT } };
    });

    await expect(nostr.signEvent(EVENT)).rejects.toMatchObject({ code: "USER_REJECTED" });
    await expect(nostr.signEvent(EVENT)).resolves.toEqual(EVENT);
    await expect(nostr.getPublicKey()).resolves.toBe("ab".repeat(32));
    expect(requests).toEqual(["NOSTR_SIGN_EVENT", "NOSTR_SIGN_EVENT", "NOSTR_GET_PUBLIC_KEY"]);
  });
});
