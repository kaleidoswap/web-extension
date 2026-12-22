import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import { approveWebAppOrigin } from "@/background/permission-store";
import { providerRequestErrorCode } from "@/background/provider-errors";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

const ORIGIN = "https://rgb-dapp.example";
function adapter() {
  return {
    isConnected: () => true,
    listAssets: vi.fn().mockResolvedValue([{ id: "rgb:test" }]),
    getAssetBalance: vi.fn().mockResolvedValue({ available: 7, total: 9 }),
    listTransfers: vi.fn().mockResolvedValue([{ idx: 2 }]),
  };
}
function setup(rgbProtocol: "RGB_L1" | "RGB_LN" | null = "RGB_L1") {
  const spark = adapter();
  const rgb = adapter();
  const manager = {
    getActiveProtocol: () => "SPARK",
    getActiveAdapter: vi.fn(() => spark),
    getSupportedProtocols: () => ["SPARK", ...(rgbProtocol ? [rgbProtocol] : [])],
    getAdapter: vi.fn((protocol: string) => {
      if (protocol === "SPARK") return spark;
      if (protocol === rgbProtocol) return rgb;
      throw new Error("Not registered");
    }),
  };
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => "test mnemonic",
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string, params: Record<string, unknown> = {}, origin = ORIGIN) =>
    handlers.handleWebAppRequest({ type, params, origin });
  return { spark, rgb, manager, request };
}

describe("RGB dApp adapter routing", () => {
  beforeEach(async () => {
    Object.assign(chrome, { windows: { onRemoved: { addListener: vi.fn() } } });
    await clearStorage();
    await approveWebAppOrigin(ORIGIN);
  });

  it.each(["RGB_L1", "RGB_LN"] as const)(
    "uses %s for dedicated reads with SPARK active",
    async (protocol) => {
      const { request, rgb, spark, manager } = setup(protocol);
      expect(await request("RGB_LIST_ASSETS")).toEqual([{ id: "rgb:test" }]);
      expect(await request("RGB_GET_ASSET_BALANCE", { assetId: "rgb:test" })).toEqual({
        asset_id: "rgb:test",
        balance: 7,
        pending: 0,
        raw: { available: 7, total: 9 },
      });
      expect(await request("RGB_LIST_TRANSFERS", { assetId: "rgb:test" })).toEqual([{ idx: 2 }]);
      expect(rgb.listTransfers).toHaveBeenCalledWith({ asset_id: "rgb:test" });
      expect(spark.listAssets).not.toHaveBeenCalled();
      expect(spark.getAssetBalance).not.toHaveBeenCalled();
      expect(spark.listTransfers).not.toHaveBeenCalled();
      expect(manager.getActiveAdapter).not.toHaveBeenCalled();
    },
  );

  it.each(["RGB_GET_TRANSFER_STATUS", "RGB_SUBSCRIBE_EVENTS", "RGB_LIST_TRANSFERS"])(
    "refuses %s to a site without wallet reads",
    async (type) => {
      const { request, rgb } = setup();
      const origin = "https://pay-only.example";
      await approveWebAppOrigin(origin, ["sendPayment"]);
      await expect(request(type, { transferId: "2", assetId: "rgb:test" }, origin)).rejects.toThrow(
        'not permitted to use "readWallet"',
      );
      expect(rgb.listTransfers).not.toHaveBeenCalled();
    },
  );

  it("offers reverse create only with a claim-capable engine on the maker network and keeps status readable", async () => {
    const { rgb, request } = setup();
    const methods = async () => ((await request("RGB_GET_INFO")) as { methods: string[] }).methods;
    const setNetwork = (network: string) =>
      chrome.storage.local.set({
        [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network } },
        [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
      });
    await setNetwork("mutinynet");
    expect(await methods()).not.toContain("createReverseSwap");
    Object.assign(rgb, {
      acceptRgbHtlcLock: vi.fn(),
      rgbHtlcPayoutAddress: vi.fn(),
      prepareRgbHtlcSpend: vi.fn(),
      getRgbHtlcOperation: vi.fn(),
      listRgbHtlcOperationsSpending: vi.fn(),
      markRgbHtlcBroadcast: vi.fn(),
      applyRgbHtlcOperation: vi.fn(),
      provideRgbHtlcReceive: vi.fn(),
      abortRgbHtlcOperation: vi.fn(),
      getConnectionInfo: async () => ({ network: "mutinynet" }),
    });
    expect(await methods()).toEqual(
      expect.arrayContaining(["createReverseSwap", "getReverseSwap"]),
    );
    await setNetwork("signet");
    expect(await methods()).not.toContain("createReverseSwap");
    expect(await methods()).toContain("getReverseSwap");
  });

  it("requires the site's trade permission to create a reverse swap", async () => {
    const readOnly = "https://read-only.example";
    await approveWebAppOrigin(readOnly, ["makeInvoice"]);
    const { request } = setup();
    await expect(
      request(
        "RGB_CREATE_REVERSE_SWAP",
        {
          to: "USDT-RGB",
          amountSats: 4000,
          minReceive: 50000,
        },
        readOnly,
      ),
    ).rejects.toThrow('not permitted to use "trade"');
  });

  it("preserves active-adapter behavior for generic reads and non-RGB ids", async () => {
    const { request, spark, rgb } = setup();
    await request("LIST_ASSETS");
    await request("GET_ASSET_BALANCE", { assetId: "spark:token" });
    expect(spark.listAssets).toHaveBeenCalledOnce();
    expect(spark.getAssetBalance).toHaveBeenCalledWith("spark:token");
    expect(rgb.getAssetBalance).not.toHaveBeenCalled();
  });

  it.each(["GET_BALANCE", "GET_ASSET_BALANCE"])(
    "routes %s RGB ids to node-less RGB with no RLN registration",
    async (type) => {
      const { request, spark, rgb } = setup();
      await request(type, { asset_id: "rgb:test" });
      expect(rgb.getAssetBalance).toHaveBeenCalledWith("rgb:test");
      expect(spark.getAssetBalance).not.toHaveBeenCalled();
    },
  );

  it.each(["GET_BALANCE", "GET_ASSET_BALANCE", "RGB_GET_ASSET_BALANCE"])(
    "never falls through to SPARK for %s without an RGB wallet",
    async (type) => {
      const { request, spark } = setup(null);
      await expect(request(type, { assetId: "rgb:test" })).rejects.toThrow(
        "No RGB wallet is connected",
      );
      expect(spark.getAssetBalance).not.toHaveBeenCalled();
    },
  );

  it.each(["RGB_LIST_ASSETS", "RGB_GET_ASSET_BALANCE", "RGB_LIST_TRANSFERS"])(
    "authorizes the origin before %s",
    async (type) => {
      const { request, rgb } = setup();
      await expect(
        request(type, { assetId: "rgb:test" }, "https://unapproved.example"),
      ).rejects.toThrow("Website is not connected");
      expect(rgb.listAssets).not.toHaveBeenCalled();
      expect(rgb.getAssetBalance).not.toHaveBeenCalled();
      expect(rgb.listTransfers).not.toHaveBeenCalled();
    },
  );

  describe("RGB_DECODE_INVOICE", () => {
    const INVOICE = "rgb:2dkSTbr-jFhznbPmo/RGB20/utxob:test";

    function setupDecode(decoded: Record<string, unknown> | Error | null) {
      const rgb = {
        ...adapter(),
        getConnectionInfo: vi.fn().mockResolvedValue({ network: "signet" }),
        ...(decoded === null
          ? {}
          : {
              decodeRgbInvoice: vi.fn(() =>
                decoded instanceof Error ? Promise.reject(decoded) : Promise.resolve(decoded),
              ),
            }),
      };
      const manager = {
        getActiveProtocol: () => "RGB_L1",
        getActiveAdapter: vi.fn(() => rgb),
        getSupportedProtocols: () => ["RGB_L1"],
        getAdapter: vi.fn(() => rgb),
      };
      const handlers = createBackgroundMessageHandlers({
        protocolManager: manager as unknown as ProtocolManager,
        saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
        isWalletLocked: vi.fn().mockResolvedValue(false),
        getWalletMnemonic: () => "test mnemonic",
        ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
      });
      return {
        rgb,
        request: (type: string, params: Record<string, unknown> = {}, origin = ORIGIN) =>
          handlers.handleWebAppRequest({ type, params, origin }),
      };
    }

    it("decodes without a confirmation and states the amount", async () => {
      const { request, rgb } = setupDecode({
        asset_id: "rgb:test",
        amount: 42,
        recipient_id: "utxob:them",
        transport_endpoints: ["rpc://proxy"],
      });
      const decoded = (await request("RGB_DECODE_INVOICE", {
        invoice: INVOICE,
      })) as Record<string, unknown>;
      expect(rgb.decodeRgbInvoice).toHaveBeenCalledWith({ invoice: INVOICE });
      expect(decoded).toMatchObject({
        assetId: "rgb:test",
        amount: 42,
        recipientId: "utxob:them",
        transportEndpoints: ["rpc://proxy"],
      });
    });

    // The figure a page shows must be the one the wallet would send, so the
    // amount comes from the shared derivation, assignment shapes included.
    it("reads an amount carried in the assignment", async () => {
      const { request } = setupDecode({ asset_id: "rgb:test", assignment: { Fungible: 7 } });
      expect(await request("RGB_DECODE_INVOICE", { invoice: INVOICE })).toMatchObject({
        amount: 7,
      });
    });

    it("reports an any-amount invoice as null rather than 0", async () => {
      const { request } = setupDecode({ asset_id: "rgb:test", assignment: "Any" });
      expect(await request("RGB_DECODE_INVOICE", { invoice: INVOICE })).toMatchObject({
        amount: null,
      });
    });

    it.each([["Any"], [{ Fungible: 0 }], [{ type: "Fungible", value: 0 }]])(
      "refuses to pay an any-amount invoice (%j) with INVALID_PARAMS",
      async (assignment) => {
        const { request } = setupDecode({
          asset_id: "rgb:test",
          recipient_id: "utxob:test",
          assignment,
        });
        const err = await request("PAY_RGB_INVOICE", { invoice: INVOICE }).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
        expect((err as Error).message).toMatch(/assetId, amount, recipientId/);
      },
    );

    it("refuses when the wallet cannot decode, in the wording the page maps to METHOD_NOT_SUPPORTED", async () => {
      const { request } = setupDecode(null);
      await expect(request("RGB_DECODE_INVOICE", { invoice: INVOICE })).rejects.toThrow(
        /not supported/i,
      );
    });

    it("does not leak the adapter's error for a malformed invoice", async () => {
      const { request } = setupDecode(new Error("rgb-lib: parse failure at byte 3"));
      await expect(request("RGB_DECODE_INVOICE", { invoice: INVOICE })).rejects.toThrow(
        "Invalid RGB invoice format",
      );
    });

    it("validates the invoice and authorizes the origin first", async () => {
      const { request, rgb } = setupDecode({ asset_id: "rgb:test" });
      await expect(request("RGB_DECODE_INVOICE", { invoice: 42 })).rejects.toThrow();
      await expect(
        request("RGB_DECODE_INVOICE", { invoice: INVOICE }, "https://unapproved.example"),
      ).rejects.toThrow("Website is not connected");
      expect(rgb.decodeRgbInvoice).not.toHaveBeenCalled();
    });

    it("lists decodeRgbInvoice in getInfo only when the wallet can decode", async () => {
      const withDecode = setupDecode({ asset_id: "rgb:test" });
      expect(
        ((await withDecode.request("RGB_GET_INFO")) as { methods: string[] }).methods,
      ).toContain("decodeRgbInvoice");

      const without = setupDecode(null);
      expect(
        ((await without.request("RGB_GET_INFO")) as { methods: string[] }).methods,
      ).not.toContain("decodeRgbInvoice");
    });
  });

  it("validates asset ids before invoking the adapter", async () => {
    const { request, rgb } = setup();
    await expect(request("RGB_GET_ASSET_BALANCE", { assetId: 42 })).rejects.toThrow();
    await expect(request("RGB_LIST_TRANSFERS", { assetId: 42 })).rejects.toThrow();
    expect(rgb.getAssetBalance).not.toHaveBeenCalled();
    expect(rgb.listTransfers).not.toHaveBeenCalled();
  });
});
