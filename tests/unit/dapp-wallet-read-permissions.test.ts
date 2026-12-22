import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import {
  approveWebAppOrigin,
  getOriginPermission,
  GRANTABLE_CAPABILITIES,
  setNostrConsentPreset,
} from "@/background/permission-store";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

// A Nostr-only connect gives a site Nostr and nothing else; wallet reads need
// the wallet connect, and balances and history also need `readWallet`.

const ORIGIN = "https://reads.example";
const DOMAIN = "reads.example";
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function setup() {
  const adapter = {
    protocolName: "SPARK",
    isConnected: () => true,
    getReceiveAddress: vi.fn().mockResolvedValue("bc1qaddress"),
    getNodeInfo: vi.fn().mockResolvedValue({ pubkey: "02nodepubkey", alias: "node" }),
    getBtcBalance: vi.fn().mockResolvedValue({ confirmed: 1000, unconfirmed: 0, total: 1000 }),
    listPayments: vi.fn().mockResolvedValue([{ paymentHash: "aa" }]),
  };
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
  const request = (type: string, params: Record<string, unknown> = {}) => {
    const p = handlers.handleWebAppRequest({ type, params, origin: ORIGIN, domain: DOMAIN });
    p.catch(() => {});
    return p;
  };
  return { adapter, handlers, request };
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

const windowsOpened = () => (chrome.windows.create as ReturnType<typeof vi.fn>).mock.calls.length;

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

describe("Nostr-only connect", () => {
  it("grants only the Nostr capability, even when the answer carries a wallet list", async () => {
    const { request, handlers } = setup();
    const pending = request("NOSTR_GET_PUBLIC_KEY");
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    expect(prompt).toMatchObject({ params: { nostr: true, nostrOnly: true } });
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: prompt.requestId as string,
      responseData: { nostrPreset: "paranoid", methods: [...GRANTABLE_CAPABILITIES] },
    });
    await pending;
    expect((await getOriginPermission(ORIGIN))?.methods).toEqual(["nostr"]);
  });

  it.each([
    "GET_ADDRESS",
    "GET_NODE_INFO",
    "WEBLN_GET_INFO",
    "WEBBTC_GET_ADDRESS",
    "GET_WALLET_STATE",
    "WEBLN_GET_BALANCE",
    "GET_BALANCE",
    "LIST_PAYMENTS",
  ])("refuses %s without a prompt", async (type) => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    await setNostrConsentPreset(ORIGIN, "paranoid");
    const { request, adapter } = setup();
    await expect(request(type)).rejects.toThrow(/not connected/);
    expect(windowsOpened()).toBe(0);
    expect(adapter.getReceiveAddress).not.toHaveBeenCalled();
    expect(adapter.getNodeInfo).not.toHaveBeenCalled();
    expect(adapter.getBtcBalance).not.toHaveBeenCalled();
  });

  it("webln.enable() asks for wallet access and keeps the Nostr choice", async () => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    await setNostrConsentPreset(ORIGIN, "reasonable");
    const { request, handlers } = setup();

    const pending = request("WEBLN_ENABLE");
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    expect((prompt.params as Record<string, unknown>).nostr).toBeUndefined();
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: prompt.requestId as string,
    });
    await expect(pending).resolves.toMatchObject({ enabled: true });

    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.methods).toEqual([...GRANTABLE_CAPABILITIES]);
    expect(perm?.nostrConsent).toEqual({ signKinds: [22242] });
    await expect(request("GET_ADDRESS")).resolves.toBe("bc1qaddress");
  });
});

describe("balance and payment history reads", () => {
  it.each([
    ["WEBLN_GET_BALANCE", {}],
    ["GET_BALANCE", {}],
    ["LIST_PAYMENTS", {}],
    ["WEBLN_REQUEST", { method: "listPayments" }],
  ])("%s needs readWallet", async (type, params) => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment", "makeInvoice"]);
    const { request, adapter } = setup();
    await expect(request(type, params)).rejects.toThrow('not permitted to use "readWallet"');
    expect(adapter.getBtcBalance).not.toHaveBeenCalled();
    expect(adapter.listPayments).not.toHaveBeenCalled();
    expect(windowsOpened()).toBe(0);
  });

  it("keeps node info and addresses open to a wallet connection without readWallet", async () => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
    const { request } = setup();
    await expect(request("WEBLN_REQUEST", { method: "getNodeInfo" })).resolves.toMatchObject({
      pubkey: "02nodepubkey",
    });
    await expect(request("GET_ADDRESS")).resolves.toBe("bc1qaddress");
  });

  it("answers once readWallet is granted", async () => {
    await approveWebAppOrigin(ORIGIN, ["readWallet"]);
    const { request } = setup();
    await expect(request("WEBLN_GET_BALANCE")).resolves.toEqual({
      balance: 1000,
      currency: "sats",
    });
    await expect(request("WEBLN_REQUEST", { method: "listPayments" })).resolves.toEqual([
      { paymentHash: "aa" },
    ]);
  });

  it("a full-access connect includes readWallet", async () => {
    const { request, handlers } = setup();
    const pending = request("WEBLN_ENABLE");
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: prompt.requestId as string,
    });
    await pending;
    expect((await getOriginPermission(ORIGIN))?.methods).toContain("readWallet");
    await expect(request("WEBLN_GET_BALANCE")).resolves.toMatchObject({ balance: 1000 });
  });
});
