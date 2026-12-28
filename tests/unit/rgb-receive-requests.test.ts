import { handleRouteMessage } from "@/background/routes";
import { scheduleRgbL1VssBackup } from "@/background/vss";
import { resetRgbExpirySweepForTests } from "@/background/rgb-expiry-sweep";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { describeRgbRefreshFailure, rgbRefreshFailures } from "@/protocols/rgb-l1/dapp-extensions";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import {
  createTrackedRgbInvoice,
  findRgbRequestByInvoice,
  listRgbRequests,
  reconcileRgbRequests,
  updateRgbRequest,
} from "@/background/rgb-requests";
import {
  canShareRgbRequest,
  requestStatus,
  type RgbReceiveRequest,
} from "@/lib/transfers/rgb-requests";
import { getRgbL1BalanceBreakdown } from "@/lib/assets/rgb-balance";
import { USDT_RGB_CONTRACT_IDS } from "@/lib/assets/known-assets";
import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

vi.mock("@/background/vss", () => ({ scheduleRgbL1VssBackup: vi.fn() }));

const saved: RgbReceiveRequest = {
  recipientId: "recipient",
  invoice: "rgb:original",
  assetId: "rgb:asset",
  amount: 1200,
  witness: false,
  createdAt: 1,
  expiresAt: 4_000_000_000,
  minConfirmations: 2,
  status: "waiting",
  archived: false,
};
const transfer = {
  recipientId: "recipient",
  assetId: "rgb:asset",
  kind: "ReceiveBlind",
  status: "WaitingCounterparty",
  batchTransferIdx: 7,
  receiveUtxo: { txid: "tx", vout: 2 },
};
let network = "mutinynet";
let transfers: Record<string, unknown>[];
const mock = {
  protocolName: "RGB_L1",
  isConnected: () => true,
  getConnectionInfo: vi.fn(async () => ({ network })),
  createRgbInvoice: vi.fn(async () => ({
    invoice: "rgb:original",
    recipientId: "recipient",
    expirationTimestamp: 4_000_000_000,
  })),
  listTransfers: vi.fn(async () => transfers),
  listAssets: vi.fn(async () => [{ id: "rgb:asset", ticker: "TEST", precision: 2 }]),
  refreshBalances: vi.fn(async () => {}),
  deleteRgbTransfers: vi.fn(async () => {
    transfers = [];
    return { changed: true };
  }),
  failRgbTransfers: vi.fn(async () => {
    transfers[0].status = "Failed";
    return { changed: true };
  }),
};
const adapter = mock as unknown as IProtocolAdapter;
beforeEach(async () => {
  clearStorage();
  vi.clearAllMocks();
  network = "mutinynet";
  transfers = [{ ...transfer }];
  await chrome.storage.local.set({ [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "wallet-a" });
});
describe("RGB receive history", () => {
  it("schedules backup even when a refresh partially updates state then fails", async () => {
    mock.refreshBalances.mockRejectedValueOnce(new Error("indexer unavailable"));
    await expect(
      handleRouteMessage({
        action: "RGB_LIST_RECEIVE_REQUESTS",
        data: { sync: true },
        deps: {
          protocolManager: { getAdapter: () => adapter } as unknown as ProtocolManager,
          ensureAdapterConnected: async () => {},
        },
      }),
    ).rejects.toThrow("indexer unavailable");
    expect(scheduleRgbL1VssBackup).toHaveBeenCalledOnce();
  });
  it("surfaces per-transfer refresh failures even when rgb-lib does not throw", () => {
    expect(
      rgbRefreshFailures(
        new Map([
          [7, { failure: "proxy unavailable" }],
          [8, { failure: null }],
        ]),
      ),
    ).toEqual(["Transfer batch 7 could not be refreshed: proxy unavailable"]);
    expect(rgbRefreshFailures({ 9: { failure: { InvalidConsignment: {} } } })).toEqual([
      "Transfer batch 9 could not be refreshed: InvalidConsignment",
    ]);
    expect(
      rgbRefreshFailures({ 3: { failure: { Proxy: { details: "ack rejected", code: 7n } } } }),
    ).toEqual([
      'Transfer batch 3 could not be refreshed: {"Proxy":{"details":"ack rejected","code":"7"}}',
    ]);
    expect(rgbRefreshFailures({ 4: { failure: new Error("indexer timeout") } })).toEqual([
      "Transfer batch 4 could not be refreshed: indexer timeout",
    ]);
    expect(rgbRefreshFailures({ 5: { failure: "x".repeat(400) } })[0].length).toBeLessThan(360);
    expect(describeRgbRefreshFailure({})).toBe("{}");
    expect(describeRgbRefreshFailure([])).toBe("[]");
    expect(describeRgbRefreshFailure({ A: [] })).toBe('{"A":[]}');
    expect(describeRgbRefreshFailure({ kind: "x", message: "y" })).toBe(
      '{"kind":"x","message":"y"}',
    );
    expect(describeRgbRefreshFailure(undefined)).toBe("undefined");
    expect(
      describeRgbRefreshFailure(
        "proxy rpcs://user:secret@proxy.example/0.4/json-rpc?token=abc down",
      ),
    ).toBe("proxy rpcs://proxy.example/0.4/json-rpc?… down");
  });
  it("stales only the request whose transfer failed, and never stores the reason", async () => {
    const other = { ...transfer, recipientId: "other", batchTransferIdx: 8 };
    transfers = [{ ...transfer }, other];
    const refresher = {
      ...mock,
      refreshRgbTransfers: vi.fn(async () => ({
        refreshed: false,
        failures: ["Transfer batch 8 could not be refreshed: NoConsignment"],
        failedBatches: [8],
      })),
    } as unknown as IProtocolAdapter;
    const view = await listRgbRequests(refresher, true);
    expect(view.refreshFailures).toEqual([
      "Transfer batch 8 could not be refreshed: NoConsignment",
    ]);
    expect(view.lastSyncedAt).not.toBeNull();
    const byId = Object.fromEntries(view.requests.map((r) => [r.recipientId, r]));
    expect(byId.recipient.refreshError).toBeUndefined();
    expect(byId.other.refreshError).toBe("Transfer batch 8 could not be refreshed: NoConsignment");
    const stored = Object.values(await chrome.storage.local.get(null)).find(
      (v) => (v as { requests?: unknown })?.requests,
    ) as { requests: RgbReceiveRequest[]; refreshFailures?: unknown };
    expect(stored.refreshFailures).toBeUndefined();
    expect(stored.requests.some((r) => r.refreshError)).toBe(false);
  });
  it("stales a live request with no batch index when any batch failed", async () => {
    transfers = [{ ...transfer, batchTransferIdx: undefined }];
    const refresher = {
      ...mock,
      refreshRgbTransfers: vi.fn(async () => ({
        refreshed: false,
        failures: ["Transfer batch 8 could not be refreshed: NoConsignment"],
        failedBatches: [8],
      })),
    } as unknown as IProtocolAdapter;
    const view = await listRgbRequests(refresher, true);
    expect(view.requests[0].refreshError).toMatch(/could not be matched/);
  });
  it.each([[[Number.NaN]], [[-1]], [[1.5]]])(
    "fails the whole sync when a failed batch index %j is not usable",
    async (failedBatches) => {
      const refresher = {
        ...mock,
        refreshRgbTransfers: vi.fn(async () => ({
          refreshed: false,
          failures: ["Transfer batch x could not be refreshed: NoConsignment"],
          failedBatches,
        })),
      } as unknown as IProtocolAdapter;
      await expect(listRgbRequests(refresher, true)).rejects.toThrow(/NoConsignment/);
    },
  );
  it("fails the whole sync when a failure cannot be tied to a batch", async () => {
    const refresher = {
      ...mock,
      refreshRgbTransfers: vi.fn(async () => ({
        refreshed: false,
        failures: ["Transfer batch 7 could not be refreshed: NoConsignment"],
      })),
    } as unknown as IProtocolAdapter;
    await expect(listRgbRequests(refresher, true)).rejects.toThrow(
      "RGB transport or consignment validation failed. Transfer batch 7 could not be refreshed: NoConsignment",
    );
  });
  it("fails expired transfers before refreshing the receive inbox", async () => {
    resetRgbExpirySweepForTests();
    const order: string[] = [];
    const refresher = {
      ...mock,
      failRgbTransfers: vi.fn(async () => {
        order.push("sweep");
        return { changed: false };
      }),
      refreshRgbTransfers: vi.fn(async () => {
        order.push("refresh");
        return { refreshed: false };
      }),
    } as unknown as IProtocolAdapter;
    await listRgbRequests(refresher, true);
    expect(order).toEqual(["sweep", "refresh"]);
    expect(
      (refresher as unknown as { failRgbTransfers: ReturnType<typeof vi.fn> }).failRgbTransfers,
    ).toHaveBeenCalledWith({ noAssetOnly: false });
  });
  it("reopens the exact saved URI without creating another allocation", async () => {
    await createTrackedRgbInvoice(adapter, {
      assetId: "rgb:asset",
      amount: 1200,
      minConfirmations: 2,
    });
    const first = await listRgbRequests(adapter);
    const reopened = await listRgbRequests(adapter);
    expect(first.requests[0].invoice).toBe("rgb:original");
    expect(reopened.requests[0]).toMatchObject({
      invoice: "rgb:original",
      ticker: "TEST",
      precision: 2,
      receiveOutpoint: "tx:2",
      batchTransferIdx: 7,
    });
    expect(mock.createRgbInvoice).toHaveBeenCalledTimes(1);
  });
  it("names the official USDT contract USDT, and only that one", async () => {
    network = "signet";
    const other = "rgb:asset";
    transfers = [
      { ...transfer, recipientId: "usdt", assetId: USDT_RGB_CONTRACT_IDS.signet },
      { ...transfer, recipientId: "other", assetId: other },
    ];
    mock.listAssets.mockResolvedValueOnce([
      { id: USDT_RGB_CONTRACT_IDS.signet, ticker: "USDTBitcoin", precision: 6 },
      { id: other, ticker: "USDTBitcoin", precision: 6 },
    ]);
    const { requests } = await listRgbRequests(adapter);
    const ticker = (id: string) => requests.find((r) => r.recipientId === id)?.ticker;
    expect(ticker("usdt")).toBe("USDT");
    expect(ticker("other")).toBe("USDTBitcoin");
  });

  it("keeps the requesting site with the invoice, across a resync", async () => {
    await createTrackedRgbInvoice(adapter, {}, { origin: "https://bridge.example" });
    await listRgbRequests(adapter);
    expect(await findRgbRequestByInvoice(adapter, "rgb:original")).toMatchObject({
      origin: "https://bridge.example",
    });
    expect(await findRgbRequestByInvoice(adapter, "rgb:other")).toBeNull();
  });
  it("isolates the same recipient across public Signet, Mutinynet and wallets", async () => {
    await createTrackedRgbInvoice(adapter, {});
    network = "signet";
    expect((await listRgbRequests(adapter)).requests[0].invoice).toBeNull();
    network = "mutinynet";
    await chrome.storage.local.set({ [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "wallet-b" });
    expect((await listRgbRequests(adapter)).requests[0].invoice).toBeNull();
    await chrome.storage.local.set({ [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "wallet-a" });
    expect((await listRgbRequests(adapter)).requests[0].invoice).toBe("rgb:original");
  });
  it("fails closed when wallet identity is unavailable", async () => {
    await chrome.storage.local.remove(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT);
    await expect(createTrackedRgbInvoice(adapter, {})).rejects.toThrow("identity");
    expect(mock.createRgbInvoice).not.toHaveBeenCalled();
  });
  it("does not reconstruct a legacy invoice from incomplete transfer fields", () => {
    const [r] = reconcileRgbRequests([], [transfer]);
    expect(r.invoice).toBeNull();
    expect(canShareRgbRequest(r)).toBe(false);
  });
  it("recovers the exact original URI when the wallet backup includes it", () => {
    const [r] = reconcileRgbRequests(
      [],
      [
        {
          ...transfer,
          invoiceString: "rgb:from-wallet-backup",
          requestedAssignment: { Fungible: 42 },
        },
      ],
    );
    expect(r.invoice).toBe("rgb:from-wallet-backup");
    expect(r.amount).toBe(42);
  });
  it("tracks an any-asset request after it moves into the asset bucket", () => {
    const [r] = reconcileRgbRequests(
      [{ ...saved, assetId: null }],
      [{ ...transfer, status: "WaitingConfirmations" }],
    );
    expect(r.assetId).toBe("rgb:asset");
    expect(r.status).toBe("incoming");
    expect(canShareRgbRequest(r)).toBe(false);
  });
  it("does not share a missing transfer or expired invoice", () => {
    expect(reconcileRgbRequests([saved], [])[0].status).toBe("unknown");
    expect(canShareRgbRequest({ ...saved, expiresAt: 1 })).toBe(false);
    expect(requestStatus("WaitingCounterparty", 1)).toBe("expired");
    expect(requestStatus("WaitingConfirmations", 1)).toBe("incoming");
  });
  it("cancels only the selected batch and retains history across refresh", async () => {
    await createTrackedRgbInvoice(adapter, {});
    const view = await listRgbRequests(adapter);
    const updated = await updateRgbRequest(adapter, view.scope, "recipient", "cancel");
    expect(mock.failRgbTransfers).toHaveBeenCalledWith({ batchTransferIdx: 7, noAssetOnly: false });
    expect(updated.requests[0].status).toBe("cancelled");
    expect((await listRgbRequests(adapter)).requests[0].status).toBe("cancelled");
    const archived = await updateRgbRequest(adapter, view.scope, "recipient", "archive");
    expect(archived.requests[0].archived).toBe(true);
    expect(
      (await updateRgbRequest(adapter, view.scope, "recipient", "restore")).requests[0].archived,
    ).toBe(false);
  });
  it("deletes only failed requests and verifies the engine actually removed them", async () => {
    const view = await listRgbRequests(adapter);
    await expect(updateRgbRequest(adapter, view.scope, "recipient", "delete")).rejects.toThrow(
      "Only failed",
    );
    transfers[0].status = "Failed";
    const after = await updateRgbRequest(adapter, view.scope, "recipient", "delete");
    expect(after.requests).toEqual([]);
    expect(mock.deleteRgbTransfers).toHaveBeenCalledWith({
      batchTransferIdx: 7,
      noAssetOnly: false,
    });
  });
  it("rejects cancellation after switching networks", async () => {
    const view = await listRgbRequests(adapter);
    network = "signet";
    await expect(updateRgbRequest(adapter, view.scope, "recipient", "cancel")).rejects.toThrow(
      "changed",
    );
    expect(mock.failRgbTransfers).not.toHaveBeenCalled();
  });
  it("refuses an incoming payment and cannot archive live allocations", async () => {
    const view = await listRgbRequests(adapter);
    await expect(updateRgbRequest(adapter, view.scope, "recipient", "archive")).rejects.toThrow(
      "Only completed",
    );
    transfers[0].status = "WaitingConfirmations";
    await expect(updateRgbRequest(adapter, view.scope, "recipient", "cancel")).rejects.toThrow(
      "no longer",
    );
    expect(mock.failRgbTransfers).not.toHaveBeenCalled();
  });
  it("does not report cancellation when payment wins the refresh/fail race", async () => {
    const view = await listRgbRequests(adapter);
    mock.failRgbTransfers.mockImplementationOnce(async () => {
      transfers[0].status = "WaitingConfirmations";
      return { changed: true };
    });
    await expect(updateRgbRequest(adapter, view.scope, "recipient", "cancel")).rejects.toThrow(
      "did not cancel",
    );
    expect((await listRgbRequests(adapter)).requests[0].status).toBe("incoming");
  });
  it("keeps the last successful synchronization time on failure", async () => {
    const synced = await listRgbRequests(adapter, true);
    mock.refreshBalances.mockRejectedValueOnce(new Error("indexer unavailable"));
    await expect(listRgbRequests(adapter, true)).rejects.toThrow("indexer unavailable");
    expect((await listRgbRequests(adapter)).lastSyncedAt).toBe(synced.lastSyncedAt);
  });
  it("keeps incoming, available and reserved L1 assets distinct from Lightning", () => {
    expect(getRgbL1BalanceBreakdown({ settled: 100, future: 120, spendable: 60 })).toEqual({
      onchain: 60,
      incoming: 20,
      reserved: 40,
      offchain: 0,
      total: 120,
    });
    expect(
      getRgbL1BalanceBreakdown({ total: 100, available: 60, pending: 20, locked: 20 }),
    ).toEqual({ onchain: 60, incoming: 20, reserved: 20, offchain: 0, total: 100 });
    expect(getRgbL1BalanceBreakdown({ settled: 100, future: 40, spendable: 30 })).toEqual({
      onchain: 30,
      incoming: 0,
      reserved: 10,
      offchain: 0,
      total: 40,
    });
  });
});
