import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import { approveWebAppOrigin } from "@/background/permission-store";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

const ORIGIN = "https://rgb-ln-dapp.example";
const ASSET = "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd";
const INVOICE = "lnbcrt30u1p5rgbtest";

function rgbAdapter(decoded: Record<string, unknown> | Error = {}) {
  return {
    isConnected: () => true,
    createInvoice: vi.fn().mockResolvedValue({
      invoice: INVOICE,
      paymentHash: "hash",
      expiresAt: 1_800_000_000_000,
    }),
    decodeInvoice: vi.fn(() =>
      decoded instanceof Error
        ? Promise.reject(decoded)
        : Promise.resolve({
            paymentHash: "hash",
            amountMsat: 3_000_000,
            amount: 3000,
            description: "tickets",
            expiresAt: 1_800_000_000_000,
            destination: "02payee",
            asset_id: ASSET,
            asset_amount: 5,
            ...decoded,
          }),
    ),
    sendPayment: vi.fn().mockResolvedValue({
      paymentHash: "hash",
      preimage: "pre",
      amount: 3000,
      fee: 0,
      status: "COMPLETED",
      timestamp: 1,
    }),
    getConnectionInfo: vi.fn().mockResolvedValue({ network: "regtest" }),
  };
}

function setup(protocol: "RGB_L1" | "RGB_LN", decoded?: Record<string, unknown> | Error) {
  const rgb = rgbAdapter(decoded);
  const spark = { isConnected: () => true, sendPayment: vi.fn(), createInvoice: vi.fn() };
  const manager = {
    getActiveProtocol: () => "SPARK",
    getActiveAdapter: vi.fn(() => spark),
    getSupportedProtocols: () => ["SPARK", protocol],
    getAdapter: vi.fn((p: string) => {
      if (p === "SPARK") return spark;
      if (p === protocol) return rgb;
      throw new Error("Not registered");
    }),
    sendPayment: spark.sendPayment,
    createInvoice: spark.createInvoice,
  };
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => "test mnemonic",
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string, params: Record<string, unknown> = {}, origin = ORIGIN) => {
    const p = handlers.handleWebAppRequest({
      type,
      params,
      origin,
      domain: "rgb-ln-dapp.example",
    });
    // Callers assert on `p` after answering the prompt; a rejection that lands
    // first must not surface as an unhandled rejection in the meantime.
    p.catch(() => {});
    return p;
  };
  return { rgb, spark, request, handlers };
}

/** Answer the newest queued confirmation popup the way the user would. */
async function answerConfirmation(
  handlers: ReturnType<typeof createBackgroundMessageHandlers>,
  approved: boolean,
): Promise<Record<string, unknown>> {
  let pending: Record<string, unknown> | undefined;
  await vi.waitFor(async () => {
    for (const area of [chrome.storage.session, chrome.storage.local]) {
      const stored = await area.get("pendingConfirmations");
      const record = stored.pendingConfirmations as Record<string, Record<string, unknown>>;
      const entries = record ? Object.values(record) : [];
      if (entries.length) {
        entries.sort((a, b) => ((b.timestamp as number) ?? 0) - ((a.timestamp as number) ?? 0));
        pending = entries[0];
      }
    }
    expect(pending?.requestId).toEqual(expect.stringMatching(/^confirmation_/));
  });
  await handlers.handleConfirmationResponse({
    approved,
    requestId: pending!.requestId as string,
  });
  return pending!;
}

describe("window.rgb over Lightning", () => {
  beforeEach(async () => {
    // The popup is opened with chrome.windows.create; the shared setup mock
    // stubs only runtime/storage, and a missing `create` reads as "declined".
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
    await approveWebAppOrigin(ORIGIN);
  });

  it("advertises the Lightning methods only when the RGB wallet is a node", async () => {
    const ln = await setup("RGB_LN").request("RGB_GET_INFO");
    expect(ln).toMatchObject({ ready: true, protocol: "RGB_LN" });
    expect((ln as { methods: string[] }).methods).toEqual(
      expect.arrayContaining(["makeLnInvoice", "payLnInvoice"]),
    );

    const l1 = await setup("RGB_L1").request("RGB_GET_INFO");
    expect((l1 as { methods: string[] }).methods).not.toEqual(
      expect.arrayContaining(["makeLnInvoice"]),
    );
  });

  it.each(["RGB_LN_MAKE_INVOICE", "RGB_LN_PAY_INVOICE"])(
    "%s refuses a node-less RGB-L1 wallet as unsupported",
    async (type) => {
      const { request, rgb, spark } = setup("RGB_L1");
      await expect(request(type, { assetId: ASSET, invoice: INVOICE })).rejects.toThrow(
        /not supported/,
      );
      expect(rgb.createInvoice).not.toHaveBeenCalled();
      expect(rgb.sendPayment).not.toHaveBeenCalled();
      expect(spark.sendPayment).not.toHaveBeenCalled();
    },
  );

  it("creates an asset invoice on the RLN adapter after the user approves", async () => {
    const { request, rgb, spark, handlers } = setup("RGB_LN");
    const pending = request("RGB_LN_MAKE_INVOICE", {
      assetId: ASSET,
      assetAmount: 5,
      description: "tickets",
    });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.type).toBe("RGB_LN_MAKE_INVOICE");
    // The node's 3000-sat HTLC floor is what the invoice will carry.
    expect(prompt.params).toMatchObject({ assetId: ASSET, assetAmount: 5, amountSats: 3000 });

    await expect(pending).resolves.toMatchObject({
      invoice: INVOICE,
      paymentHash: "hash",
      assetId: ASSET,
      assetAmount: 5,
    });
    expect(rgb.createInvoice).toHaveBeenCalledWith({
      asset: ASSET,
      assetAmount: 5,
      amount: 3000,
      description: "tickets",
      expirySeconds: 3600,
    });
    expect(spark.createInvoice).not.toHaveBeenCalled();
  });

  it("does not create the invoice when the user declines", async () => {
    const { request, rgb, handlers } = setup("RGB_LN");
    const pending = request("RGB_LN_MAKE_INVOICE", { assetId: ASSET });
    await answerConfirmation(handlers, false);
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(rgb.createInvoice).not.toHaveBeenCalled();
  });

  it("pays an asset invoice with the decoded asset and amount shown to the user", async () => {
    const { request, rgb, spark, handlers } = setup("RGB_LN");
    const pending = request("RGB_LN_PAY_INVOICE", { invoice: INVOICE });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.type).toBe("RGB_LN_PAY_INVOICE");
    expect(prompt.params).toMatchObject({
      invoice: INVOICE,
      assetId: ASSET,
      assetAmount: 5,
      amountSats: 3000,
      destination: "02payee",
    });

    await expect(pending).resolves.toMatchObject({
      paymentHash: "hash",
      preimage: "pre",
      assetId: ASSET,
      assetAmount: 5,
      amountSats: 3000,
    });
    expect(rgb.sendPayment).toHaveBeenCalledWith({ invoice: INVOICE });
    expect(spark.sendPayment).not.toHaveBeenCalled();
  });

  it("refuses a plain Bitcoin invoice instead of paying it as an asset", async () => {
    const { request, rgb } = setup("RGB_LN", { asset_id: undefined, asset_amount: undefined });
    await expect(request("RGB_LN_PAY_INVOICE", { invoice: INVOICE })).rejects.toThrow(
      /does not carry an RGB asset/,
    );
    expect(rgb.sendPayment).not.toHaveBeenCalled();
  });

  it("fails closed on an any-amount asset invoice", async () => {
    const { request, rgb } = setup("RGB_LN", { asset_amount: undefined });
    await expect(request("RGB_LN_PAY_INVOICE", { invoice: INVOICE })).rejects.toThrow(
      /Zero-amount/,
    );
    expect(rgb.sendPayment).not.toHaveBeenCalled();
  });

  it("reports an undecodable invoice without touching the node", async () => {
    const { request, rgb } = setup("RGB_LN", new Error("bad bech32"));
    await expect(request("RGB_LN_PAY_INVOICE", { invoice: "garbage" })).rejects.toThrow(
      "Invalid Lightning invoice",
    );
    expect(rgb.sendPayment).not.toHaveBeenCalled();
  });

  it("does not pay when the user declines", async () => {
    const { request, rgb, handlers } = setup("RGB_LN");
    const pending = request("RGB_LN_PAY_INVOICE", { invoice: INVOICE });
    await answerConfirmation(handlers, false);
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(rgb.sendPayment).not.toHaveBeenCalled();
  });

  it.each(["RGB_LN_MAKE_INVOICE", "RGB_LN_PAY_INVOICE"])(
    "authorizes the origin before %s",
    async (type) => {
      const { request, rgb } = setup("RGB_LN");
      await expect(
        request(type, { assetId: ASSET, invoice: INVOICE }, "https://unapproved.example"),
      ).rejects.toThrow("Website is not connected");
      expect(rgb.createInvoice).not.toHaveBeenCalled();
      expect(rgb.sendPayment).not.toHaveBeenCalled();
    },
  );
});
