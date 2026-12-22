/**
 * What a site can get signed through window.nostr: raw Schnorr signing is
 * opt-in per site. Spending budgets and identity consent are independent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hexToBytes } from "@noble/hashes/utils.js";

import { createBackgroundMessageHandlers } from "@/background/messages";
import {
  approveWebAppOrigin,
  getOriginPermission,
  setNostrConsent,
  setNostrConsentPreset,
  setSpendingAllowance,
} from "@/background/permission-store";
import { setNostrIdentitySecret } from "@/background/session";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

const ORIGIN = "https://nostr-client.example";
const DOMAIN = "nostr-client.example";
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FRIEND = "ab".repeat(32);

function setup() {
  const adapter = { protocolName: "SPARK", isConnected: () => true };
  const manager = {
    getActiveProtocol: () => "SPARK",
    getActiveAdapter: () => adapter,
    getSupportedProtocols: () => ["SPARK"],
    getAdapter: () => adapter,
  };
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => MNEMONIC,
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string, params: Record<string, unknown> = {}) => {
    const p = handlers.handleWebAppRequest({ type, params, origin: ORIGIN, domain: DOMAIN });
    p.catch(() => {});
    return p;
  };
  return { handlers, request };
}

async function confirmationOfType(type: string): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> | undefined;
  await vi.waitFor(async () => {
    for (const area of [chrome.storage.session, chrome.storage.local]) {
      const rec = (await area.get("pendingConfirmations")).pendingConfirmations as
        Record<string, Record<string, unknown>> | undefined;
      found ??= rec && Object.values(rec).find((c) => c.type === type);
    }
    expect(found).toBeDefined();
  });
  return found!;
}

function promptCount(): number {
  return (chrome.windows.create as ReturnType<typeof vi.fn>).mock.calls.length;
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
  setNostrIdentitySecret(null);
  await approveWebAppOrigin(ORIGIN, ["nostr", "sendPayment"]);
  await setNostrConsentPreset(ORIGIN, "paranoid");
});

afterEach(() => setNostrIdentitySecret(null));

describe("signSchnorr opt-in", () => {
  it("is refused with METHOD_NOT_SUPPORTED, without a prompt, until the user turns it on", async () => {
    const { request } = setup();
    await expect(request("NOSTR_SIGN_SCHNORR", { sigHash: "12".repeat(32) })).rejects.toMatchObject(
      { code: "METHOD_NOT_SUPPORTED" },
    );
    await expect(request("NOSTR_SIGN_SCHNORR", { message: "hello" })).rejects.toMatchObject({
      code: "METHOD_NOT_SUPPORTED",
    });
    expect(promptCount()).toBe(0);
  });

  it("legacy full trust does not turn it on", async () => {
    await setNostrConsentPreset(ORIGIN, "all");
    const { request } = setup();
    await expect(request("NOSTR_SIGN_SCHNORR", { sigHash: "12".repeat(32) })).rejects.toMatchObject(
      { code: "METHOD_NOT_SUPPORTED" },
    );
  });

  it("once on for the site, still prompts and signs after approval", async () => {
    await setNostrConsent(ORIGIN, { schnorr: true });
    expect((await getOriginPermission(ORIGIN))?.nostrConsent?.schnorr).toBe(true);
    const { request, handlers } = setup();
    const { pubkey } = (await request("NOSTR_GET_PUBLIC_KEY")) as { pubkey: string };
    const sigHash = "12".repeat(32);
    const pending = request("NOSTR_SIGN_SCHNORR", { sigHash });
    const prompt = await confirmationOfType("NOSTR_SIGN_SCHNORR");
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: prompt.requestId as string,
    });
    const { signature } = (await pending) as { signature: string };
    expect(schnorr.verify(hexToBytes(signature), hexToBytes(sigHash), hexToBytes(pubkey))).toBe(
      true,
    );
  });

  it("is scoped to the site it was turned on for", async () => {
    await approveWebAppOrigin("https://other.example", ["nostr"]);
    await setNostrConsent("https://other.example", { schnorr: true });
    const { request } = setup();
    await expect(request("NOSTR_SIGN_SCHNORR", { sigHash: "12".repeat(32) })).rejects.toMatchObject(
      { code: "METHOD_NOT_SUPPORTED" },
    );
  });
});

describe("zap requests under a spending budget", () => {
  const zap = (tags: string[][], content = "") => ({
    event: { kind: 9734, content, tags, created_at: Math.floor(Date.now() / 1000) },
  });

  it("prompts for a complete zap request even with a payment budget", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 1000);
    const { request } = setup();
    void request(
      "NOSTR_SIGN_EVENT",
      zap([
        ["p", FRIEND],
        ["amount", "21000"],
        ["relays", "wss://relay.example"],
      ]),
    );
    const prompt = await confirmationOfType("NOSTR_SIGN_EVENT");
    expect(prompt.params).toMatchObject({ kind: 9734, zapRecipient: FRIEND, zapAmountSats: 21 });
  });

  it("prompts for a zap request without an amount", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 1000);
    const { request } = setup();
    void request(
      "NOSTR_SIGN_EVENT",
      zap(
        [
          ["p", FRIEND],
          ["relays", "wss://relay.example"],
        ],
        "any text",
      ),
    );
    const prompt = await confirmationOfType("NOSTR_SIGN_EVENT");
    expect(prompt.params).toMatchObject({ kind: 9734, zapRecipient: FRIEND });
  });

  it("prompts for a zap request with an unusable amount", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 1000);
    const { request } = setup();
    void request(
      "NOSTR_SIGN_EVENT",
      zap([
        ["p", FRIEND],
        ["amount", "zero"],
        ["relays", "wss://relay.example"],
      ]),
    );
    await confirmationOfType("NOSTR_SIGN_EVENT");
  });

  it("refuses a zap request without a recipient", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 1000);
    const { request } = setup();
    await expect(
      request(
        "NOSTR_SIGN_EVENT",
        zap([
          ["amount", "21000"],
          ["relays", "wss://relay.example"],
        ]),
      ),
    ).rejects.toThrow(/recipient p tag/);
    expect(promptCount()).toBe(0);
  });

  it("prompts for a complete zap request when there is no budget", async () => {
    const { request } = setup();
    void request(
      "NOSTR_SIGN_EVENT",
      zap([
        ["p", FRIEND],
        ["amount", "21000"],
        ["relays", "wss://relay.example"],
      ]),
    );
    await confirmationOfType("NOSTR_SIGN_EVENT");
  });
});

describe("signing prompt details", () => {
  it("includes the entire follow list in the prompt", async () => {
    const { request } = setup();
    const tags = Array.from({ length: 250 }, (_, i) => ["p", i.toString(16).padStart(64, "0")]);
    void request("NOSTR_SIGN_EVENT", {
      event: { kind: 3, content: "", tags, created_at: Math.floor(Date.now() / 1000) },
    });
    const prompt = await confirmationOfType("NOSTR_SIGN_EVENT");
    const params = prompt.params as { followCount: number; tags: unknown[]; tagsCount: number };
    expect(params.followCount).toBe(250);
    expect(params.tagsCount).toBe(250);
    expect(params.tags).toEqual(tags);
  });

  it("passes the note's text to the prompt", async () => {
    const { request } = setup();
    void request("NOSTR_SIGN_EVENT", {
      event: { kind: 1, content: "gm nostr", tags: [], created_at: Math.floor(Date.now() / 1000) },
    });
    const prompt = await confirmationOfType("NOSTR_SIGN_EVENT");
    expect(prompt.params).toMatchObject({ kind: 1, content: "gm nostr" });
    expect(prompt.params).not.toHaveProperty("followCount");
  });
});

describe("getRelays", () => {
  it("returns the relays configured in the wallet", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.NOSTR_RELAYS]: ["wss://mine.example", "wss://backup.example"],
    });
    const { request } = setup();
    await expect(request("NOSTR_GET_RELAYS")).resolves.toEqual({
      relays: {
        "wss://mine.example": { read: true, write: true },
        "wss://backup.example": { read: true, write: true },
      },
    });
  });
});
