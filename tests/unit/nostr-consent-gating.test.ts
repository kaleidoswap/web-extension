import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import {
  approveWebAppOrigin,
  getOriginPermission,
  setNostrConsentPreset,
} from "@/background/permission-store";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { CONNECT_TIMEOUT_BACKOFF_MS, isConnectRejected } from "@/background/connect-rejections";
import { clearStorage } from "./setup";

// A site connected through WebLN/WebBTC never answered a Nostr prompt, so its
// first window.nostr call must ask instead of inheriting auto-sign consent.

const ORIGIN = "https://webln-only.example";
const DOMAIN = "webln-only.example";
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const EVENT = { kind: 1, content: "hi", tags: [], created_at: 1_700_000_000 };

it("always reviews HTTP authorizations without remembering the answer", async () => {
  await approveWebAppOrigin(ORIGIN, ["nostr"]);
  await setNostrConsentPreset(ORIGIN, "all");
  const { request, handlers } = setup();
  const event = {
    kind: 27235,
    content: "",
    tags: [
      ["u", "https://service.example/auth"],
      ["method", "POST"],
    ],
    created_at: Math.floor(Date.now() / 1000),
  };
  const pending = request("NOSTR_SIGN_EVENT", { event });
  const prompt = await confirmationOfType("NOSTR_SIGN_EVENT");
  expect(prompt).toMatchObject({
    params: { requireNostrReview: true, httpAuth: { method: "POST", url: event.tags[0][1] } },
  });
  await handlers.handleConfirmationResponse({
    approved: false,
    requestId: prompt.requestId as string,
    responseData: { remember: true },
  });
  await expect(pending).rejects.toThrow("cancelled");
  expect((await getOriginPermission(ORIGIN))?.nostrConsent).toEqual({ all: true });
});

function setup(mnemonic: string | null = MNEMONIC) {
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
    getWalletMnemonic: () => mnemonic,
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string, params: Record<string, unknown> = {}) => {
    const p = handlers.handleWebAppRequest({ type, params, origin: ORIGIN, domain: DOMAIN });
    p.catch(() => {});
    return p;
  };
  return { handlers, request };
}

async function pendingConfirmations(): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const area of [chrome.storage.session, chrome.storage.local]) {
    const stored = await area.get("pendingConfirmations");
    const record = stored.pendingConfirmations as Record<string, Record<string, unknown>>;
    if (record) out.push(...Object.values(record));
  }
  return out;
}

async function confirmationOfType(type: string): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> | undefined;
  await vi.waitFor(async () => {
    found = (await pendingConfirmations()).find((c) => c.type === type);
    expect(found).toBeDefined();
  });
  return found!;
}

beforeEach(async () => {
  Object.assign(chrome, {
    windows: {
      create: vi.fn().mockResolvedValue({ id: 1 }),
      remove: vi.fn().mockResolvedValue(undefined),
      onRemoved: { addListener: vi.fn() },
    },
    runtime: {
      ...chrome.runtime,
      getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
    },
  });
  await clearStorage();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Nostr consent for an origin connected without Nostr", () => {
  it.each(["ENABLE", "BITCOINWALLET_CONNECT", "NOSTR_GET_PUBLIC_KEY"])(
    "rejects %s before prompting when there is no wallet",
    async (method) => {
      const { request } = setup(null);
      await expect(request(method)).rejects.toMatchObject({ code: "NO_WALLET" });
      expect(chrome.windows.create).not.toHaveBeenCalled();
      expect(await getOriginPermission(ORIGIN)).toBeNull();
    },
  );

  it("prompts with the Nostr connect screen before the first signEvent", async () => {
    await approveWebAppOrigin(ORIGIN);
    const { request, handlers } = setup();

    const pending = request("NOSTR_SIGN_EVENT", { event: EVENT });
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    expect(prompt).toMatchObject({ params: { origin: ORIGIN, nostr: true, nostrOnly: true } });
    // Nothing is written while the question is open.
    expect((await getOriginPermission(ORIGIN))?.nostrConsent).toBeUndefined();

    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: prompt.requestId as string,
    });
    await expect(pending).rejects.toThrow("Website connection cancelled by user");

    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.origin).toBe(ORIGIN);
    expect(perm?.nostrConsent).toBeUndefined();
  });

  it("backs off only briefly when the connect prompt times out", async () => {
    const { request, handlers } = setup();

    const pending = request("NOSTR_GET_PUBLIC_KEY");
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: prompt.requestId as string,
      responseData: { timedOut: true },
    });
    await expect(pending).rejects.toMatchObject({ code: "CONNECTION_TIMED_OUT" });
    await expect(request("NOSTR_GET_PUBLIC_KEY")).rejects.toMatchObject({
      code: "CONNECT_BACKOFF",
    });

    const now = Date.now();
    const scope = { provider: "nostr", origin: ORIGIN } as const;
    expect(await isConnectRejected(scope, now)).toBe(true);
    expect(await isConnectRejected(scope, now + CONNECT_TIMEOUT_BACKOFF_MS + 1_000)).toBe(false);
  });

  it("does not reveal the public key without the Nostr prompt", async () => {
    await approveWebAppOrigin(ORIGIN);
    const { request, handlers } = setup();

    const pending = request("NOSTR_GET_PUBLIC_KEY");
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: prompt.requestId as string,
    });
    await expect(pending).rejects.toThrow("Website connection cancelled by user");
  });

  it("records only the chosen preset and keeps the method allowlist", async () => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment", "nostr"]);
    const { request, handlers } = setup();

    const pending = request("NOSTR_SIGN_EVENT", { event: EVENT });
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: prompt.requestId as string,
      responseData: { nostrPreset: "paranoid", methods: ["makeInvoice"] },
    });

    // "Ask every time" → the sign request itself still asks.
    const sign = await confirmationOfType("NOSTR_SIGN_EVENT");
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent).toEqual({});
    expect(perm?.methods).toEqual(["sendPayment", "nostr"]);

    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: sign.requestId as string,
    });
    await expect(pending).rejects.toThrow();
  });
});

describe("Nostr connect default", () => {
  it("asks every time when the user makes no preset choice", async () => {
    await approveWebAppOrigin(ORIGIN);
    const { request, handlers } = setup();

    const pending = request("NOSTR_SIGN_EVENT", { event: EVENT });
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: prompt.requestId as string,
    });

    const sign = await confirmationOfType("NOSTR_SIGN_EVENT");
    expect((await getOriginPermission(ORIGIN))?.nostrConsent).toEqual({});

    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: sign.requestId as string,
    });
    await expect(pending).rejects.toThrow();
  });
});

describe("Nostr reads under a method allowlist", () => {
  it.each(["NOSTR_GET_PUBLIC_KEY", "NOSTR_GET_RELAYS"])(
    "%s is rejected when the allowlist excludes nostr",
    async (type) => {
      await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
      const { request } = setup();

      await expect(request(type)).rejects.toThrow('This site is not permitted to use "nostr".');
      expect(await pendingConfirmations()).toEqual([]);
    },
  );
});
it.each(["ENABLE", "NOSTR_GET_PUBLIC_KEY"])(
  "uses a closed-window cooldown for %s",
  async (method) => {
    const { request, handlers } = setup();
    const pending = request(method);
    const popup = await confirmationOfType("CONNECT_WEBAPP");
    await handlers.handleConfirmationResponse({
      requestId: popup.requestId as string,
      approved: false,
      responseData: { closed: true },
    });
    await expect(pending).rejects.toMatchObject({ code: "POPUP_CLOSED" });
    await expect(request(method)).rejects.toMatchObject({ code: "CONNECT_BACKOFF" });
    expect(chrome.windows.create).toHaveBeenCalledTimes(1);
  },
);
