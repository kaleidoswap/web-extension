import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BackgroundApiError,
  createRgbInvoice,
  connectProtocol,
  getBackgroundMessageTimeoutMs,
  getNodeInfo,
  lightningLndConnect,
  lightningLndDisconnect,
  lightningNwcConnect,
  lightningNwcCreateInvoice,
  lightningNwcDisconnect,
  lightningNwcGetBalance,
  lightningNwcGetStatus,
  lightningNwcListHistory,
  lightningNwcLookupInvoice,
  lightningNwcLookupPayment,
  lightningNwcPayInvoice,
  selectExternalLightningNode,
} from "@/lib/runtime/background-api-protocol";
import { ErrorCode } from "@/protocols/types/base";
import { mockSendMessage } from "./setup";

describe("background-api-protocol", () => {
  beforeEach(() => {
    mockSendMessage.mockReset();
  });

  afterEach(() => vi.useRealTimers());

  it.each([false, true])(
    "awaits a slow RGB network switch and preserves its result (error=%s)",
    async (failed) => {
      vi.useFakeTimers();
      let reply!: (response: unknown) => void;
      mockSendMessage.mockImplementation((_message, callback) => {
        reply = callback;
      });
      const settled = vi.fn();
      const request = connectProtocol("RGB_L1", {
        protocol: "RGB_L1",
        network: "signet",
        indexerUrl: "https://example.test/api",
      });
      void request.then(settled, settled);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(settled).not.toHaveBeenCalled();
      expect(mockSendMessage).toHaveBeenCalledTimes(1);
      reply(failed ? { error: "Indexer unavailable", code: "NETWORK_ERROR" } : { success: true });
      if (failed)
        await expect(request).rejects.toMatchObject({
          message: "Indexer unavailable",
          code: "NETWORK_ERROR",
        });
      else await expect(request).resolves.toEqual({ success: true });
      expect(getBackgroundMessageTimeoutMs("CONNECT_PROTOCOL", "RGB_LN")).toBe(30_000);
      expect(getBackgroundMessageTimeoutMs("GET_NODE_INFO", "RGB_L1")).toBe(30_000);
      expect(getBackgroundMessageTimeoutMs("RGB_L1_REPAIR_STORE")).toBeNull();
    },
  );

  it("preserves structured background error metadata", async () => {
    mockSendMessage.mockImplementation((_message, callback) => {
      callback({
        error: "Node not configured",
        code: ErrorCode.NOT_CONFIGURED,
        protocol: "RGB_LN",
      });
    });

    await expect(getNodeInfo("RGB_LN")).rejects.toMatchObject({
      name: "BackgroundApiError",
      message: "Node not configured",
      code: ErrorCode.NOT_CONFIGURED,
      protocol: "RGB_LN",
      data: {
        error: "Node not configured",
        code: ErrorCode.NOT_CONFIGURED,
        protocol: "RGB_LN",
      },
    });
    await expect(getNodeInfo("RGB_LN")).rejects.toBeInstanceOf(BackgroundApiError);
  });

  it("does not apply an ambiguous client timeout to irreversible operations", () => {
    expect(getBackgroundMessageTimeoutMs("SEND_BTC")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("SEND_ASSET")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("SEND_PAYMENT")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("LIGHTNING_NWC_CREATE_INVOICE")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("LIGHTNING_NWC_PAY_INVOICE")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("EXECUTE_SWAP")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("UI_LNURL_AUTH")).toBeNull();
    // A maker lockup, hold-invoice payment or refund keeps running after a
    // popup-side timeout; reporting failure would invite a second send.
    expect(getBackgroundMessageTimeoutMs("MAKER_V2_CREATE_CHAIN")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("MAKER_V2_CREATE_REVERSE")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("MAKER_V2_QUOTE_SUBMARINE")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("MAKER_V2_FUND_SUBMARINE")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("MAKER_V2_PAY_REVERSE")).toBeNull();
    expect(getBackgroundMessageTimeoutMs("MAKER_V2_REFUND_SUBMARINE")).toBeNull();
    for (const action of [
      "ARK_ISSUE_ASSET",
      "BARK_BOARD_ALL",
      "CREATE_RGB_UTXOS",
      "LIQUID_ISSUE_ASSET",
      "RGB_INSTANT_OFFER_CANCEL",
      "RGB_ISSUE_ASSET_INTERNAL",
    ] as const) {
      expect(getBackgroundMessageTimeoutMs(action)).toBeNull();
    }
    expect(getBackgroundMessageTimeoutMs("GET_NODE_INFO")).toBe(30_000);
  });

  it("preserves an explicit zero-confirmation RGB invoice request", async () => {
    mockSendMessage.mockImplementation((_message, callback) => callback({ invoice: "rgb:test" }));

    await createRgbInvoice("rgb:asset", true, { type: "Fungible", value: 1 }, 0, 0);

    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE_RGB_INVOICE_INTERNAL",
        data: expect.objectContaining({ durationSeconds: 3600, minConfirmations: 0 }),
      }),
      expect.any(Function),
    );
  });

  it("uses dedicated request envelopes for the three Lightning NWC actions", async () => {
    const uri = `nostr+walletconnect://${"11".repeat(32)}?relay=${encodeURIComponent("wss://relay.example")}&secret=${"22".repeat(32)}`;
    mockSendMessage.mockImplementation((message, callback) => {
      callback(
        message.action === "LIGHTNING_NWC_CONNECT"
          ? { configured: true, connected: true, network: "regtest", capabilities: ["payInvoice"] }
          : { configured: false, connected: false },
      );
    });

    const connected = await lightningNwcConnect(uri);
    await lightningNwcGetStatus();
    await lightningNwcDisconnect();

    expect(mockSendMessage).toHaveBeenNthCalledWith(
      1,
      { action: "LIGHTNING_NWC_CONNECT", data: { connectionUri: uri } },
      expect.any(Function),
    );
    expect(mockSendMessage).toHaveBeenNthCalledWith(
      2,
      { action: "LIGHTNING_NWC_STATUS", data: {} },
      expect.any(Function),
    );
    expect(mockSendMessage).toHaveBeenNthCalledWith(
      3,
      { action: "LIGHTNING_NWC_DISCONNECT", data: {} },
      expect.any(Function),
    );
    expect(JSON.stringify(connected)).not.toContain("relay.example");
    expect(JSON.stringify(connected)).not.toContain("secret=");
  });

  it("uses dedicated request envelopes for direct LND setup and external-node selection", async () => {
    mockSendMessage.mockImplementation((message, callback) => {
      callback(
        message.action === "LIGHTNING_LND_CONNECT"
          ? { configured: true, connected: true, network: "regtest", selectedNode: "lnd" }
          : { configured: false, connected: false },
      );
    });

    await lightningLndConnect({
      baseUrl: "https://lnd.example:8080",
      macaroon: "aa".repeat(32),
    });
    await selectExternalLightningNode("lnd");
    await lightningLndDisconnect();

    expect(mockSendMessage).toHaveBeenNthCalledWith(
      1,
      {
        action: "LIGHTNING_LND_CONNECT",
        data: {
          baseUrl: "https://lnd.example:8080",
          macaroon: "aa".repeat(32),
        },
      },
      expect.any(Function),
    );
    expect(mockSendMessage).toHaveBeenNthCalledWith(
      2,
      { action: "LIGHTNING_NWC_SELECT_NODE", data: { node: "lnd" } },
      expect.any(Function),
    );
    expect(mockSendMessage).toHaveBeenNthCalledWith(
      3,
      { action: "LIGHTNING_LND_DISCONNECT", data: {} },
      expect.any(Function),
    );
  });

  it("routes Lightning operations through dedicated background actions", async () => {
    const paymentHash = "ab".repeat(32);
    mockSendMessage.mockImplementation((message, callback) => {
      const responses: Record<string, unknown> = {
        LIGHTNING_NWC_GET_BALANCE: {
          balanceMsat: "21000",
          balanceSats: "21",
        },
        LIGHTNING_NWC_CREATE_INVOICE: {
          bolt11: "lnbcrt1created",
          paymentHash,
          amountMsat: "21000",
          amountSats: "21",
          status: "unpaid",
          createdAtUnixSeconds: 1,
          expiresAtUnixSeconds: 2,
        },
        LIGHTNING_NWC_PAY_INVOICE: {
          paymentHash,
          amountMsat: "21000",
          amountSats: "21",
          status: "succeeded",
        },
        LIGHTNING_NWC_LOOKUP_INVOICE: { paymentHash, status: "paid" },
        LIGHTNING_NWC_LOOKUP_PAYMENT: { paymentHash, status: "succeeded" },
        LIGHTNING_NWC_LIST_HISTORY: { supported: true, items: [] },
      };
      callback(responses[String(message.action)]);
    });

    await lightningNwcGetBalance();
    await lightningNwcCreateInvoice({
      amountSats: 21,
      description: "deposit",
      expirySeconds: 600,
      requestId: "invoice-1",
    });
    const paid = await lightningNwcPayInvoice({
      bolt11: "lnbcrt1fixture",
      amountSats: 21,
      requestId: "payment-1",
    });
    await lightningNwcLookupInvoice(paymentHash);
    await lightningNwcLookupPayment(paymentHash);
    await lightningNwcListHistory({ limit: 20, offset: 0 });

    expect(mockSendMessage.mock.calls.map(([message]) => message)).toEqual([
      { action: "LIGHTNING_NWC_GET_BALANCE", data: {} },
      {
        action: "LIGHTNING_NWC_CREATE_INVOICE",
        data: {
          amountSats: 21,
          description: "deposit",
          expirySeconds: 600,
          requestId: "invoice-1",
        },
      },
      {
        action: "LIGHTNING_NWC_PAY_INVOICE",
        data: { bolt11: "lnbcrt1fixture", amountSats: 21, requestId: "payment-1" },
      },
      {
        action: "LIGHTNING_NWC_LOOKUP_INVOICE",
        data: { paymentHash },
      },
      {
        action: "LIGHTNING_NWC_LOOKUP_PAYMENT",
        data: { paymentHash },
      },
      {
        action: "LIGHTNING_NWC_LIST_HISTORY",
        data: { limit: 20, offset: 0 },
      },
    ]);
    expect(paid).not.toHaveProperty("preimage");
  });
});
