import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import { approveWebAppOrigin } from "@/background/permission-store";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

const ORIGIN = "https://requesting-dapp.example";
const DOMAIN = "requesting-dapp.example";
const SERVICE_URL = "https://lnurl-service.example/withdraw";

function setup() {
  const adapter = {
    protocolName: "SPARK",
    isConnected: () => true,
    getNodeInfo: vi.fn().mockResolvedValue({}),
  };
  const manager = {
    getActiveProtocol: () => "SPARK",
    getActiveAdapter: vi.fn(() => adapter),
    getSupportedProtocols: () => ["SPARK"],
    getAdapter: vi.fn(() => adapter),
    setActiveProtocol: vi.fn(),
    createInvoice: vi.fn(),
  };
  const saveActiveProtocol = vi.fn().mockResolvedValue(undefined);
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol,
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => "test mnemonic",
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string, params: Record<string, unknown> = {}) => {
    const p = handlers.handleWebAppRequest({ type, params, origin: ORIGIN, domain: DOMAIN });
    p.catch(() => {});
    return p;
  };
  return { manager, saveActiveProtocol, handlers, request };
}

async function newestConfirmation(): Promise<Record<string, unknown>> {
  let pending: Record<string, unknown> | undefined;
  await vi.waitFor(async () => {
    for (const area of [chrome.storage.session, chrome.storage.local]) {
      const stored = await area.get("pendingConfirmations");
      const record = stored.pendingConfirmations as Record<string, Record<string, unknown>>;
      const entries = record ? Object.values(record) : [];
      if (entries.length) pending = entries[0];
    }
    expect(pending?.requestId).toEqual(expect.stringMatching(/^confirmation_/));
  });
  return pending!;
}

describe("dApp LNURL and protocol-switch gating", () => {
  const fetchMock = vi.fn();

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
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["LNURL_AUTH", "signMessage"],
    ["LNURL_WITHDRAW", "makeInvoice"],
    ["LNURL_CHANNEL", "makeInvoice"],
  ])("%s requires the %s capability", async (type, capability) => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
    const { request } = setup();

    await expect(request(type, { lnurl: SERVICE_URL })).rejects.toThrow(
      `This site is not permitted to use "${capability}".`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not let a website change the active protocol", async () => {
    await approveWebAppOrigin(ORIGIN);
    const { request, manager, saveActiveProtocol } = setup();

    await expect(request("SET_ACTIVE_PROTOCOL", { protocol: "SPARK" })).rejects.toThrow(
      "Unknown request type",
    );
    expect(manager.setActiveProtocol).not.toHaveBeenCalled();
    expect(saveActiveProtocol).not.toHaveBeenCalled();
  });

  it("names the requesting site on an LNURL-withdraw prompt, with the service as detail", async () => {
    await approveWebAppOrigin(ORIGIN);
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          tag: "withdrawRequest",
          callback: "https://lnurl-service.example/callback",
          k1: "ab".repeat(32),
          minWithdrawable: 1000,
          maxWithdrawable: 100_000,
          defaultDescription: "withdraw",
        }),
      ),
    );
    const { request, handlers } = setup();

    const pending = request("LNURL_WITHDRAW", { lnurl: SERVICE_URL });
    const confirmation = await newestConfirmation();
    expect(confirmation).toMatchObject({
      type: "LNURL_WITHDRAW",
      domain: DOMAIN,
      params: { serviceDomain: "lnurl-service.example" },
    });
    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: confirmation.requestId as string,
    });
    await expect(pending).rejects.toThrow("LNURL-withdraw cancelled by user");
  });
});
