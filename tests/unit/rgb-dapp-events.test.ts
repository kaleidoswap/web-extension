import { afterEach, describe, expect, it, vi } from "vitest";
import {
  approveWebAppOrigin,
  revokeWebAppOrigin,
  setOriginMethods,
} from "@/background/permission-store";
import {
  handleRgbDappEventsAlarm,
  normalizeRgbTransfer,
  rgbTransfersFrom,
  subscribeRgbDappEvents,
} from "@/background/rgb-dapp-events";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

describe("RGB transfer event delivery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearStorage();
  });

  async function beginPolling() {
    const origin = "https://app.example";
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      ...chrome,
      alarms: { create: vi.fn() },
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 7, url: `${origin}/wallet` }]),
        sendMessage,
      },
    });
    const adapter = {
      isConnected: () => true,
      refreshBalances: vi.fn().mockResolvedValue(undefined),
      listAssets: vi
        .fn()
        .mockResolvedValue([{ id: "BTC" }, { id: "rgb:first" }, { id: "rgb:second" }]),
      listTransfers: vi
        .fn()
        .mockImplementation(async ({ asset_id }: { asset_id: string }) =>
          asset_id === "rgb:second"
            ? [{ idx: 1, status: "Settled", kind: "ReceiveBlind", amount: 10 }]
            : [],
        ),
    };
    const protocols = { getAdapter: () => adapter } as unknown as ProtocolManager;
    await approveWebAppOrigin(origin);
    await subscribeRgbDappEvents(origin);
    return { adapter, poll: () => handleRgbDappEventsAlarm(protocols), sendMessage };
  }

  it("stops once the site loses its wallet reads, even while still connected", async () => {
    const { adapter, poll, sendMessage } = await beginPolling();
    await poll();
    await setOriginMethods("https://app.example", ["receivePayment"]);
    adapter.listTransfers.mockResolvedValue([
      { idx: 9, status: "Settled", kind: "ReceiveBlind", amount: 5 },
    ]);
    await poll();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("takes the first complete snapshot silently after initial refresh failure", async () => {
    const { adapter, poll, sendMessage } = await beginPolling();
    adapter.refreshBalances.mockRejectedValueOnce(new Error("refresh unavailable"));
    await poll();
    expect(adapter.listAssets).not.toHaveBeenCalled();
    await poll();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("preserves the last snapshot after an asset inventory failure", async () => {
    const { adapter, poll, sendMessage } = await beginPolling();
    await poll();
    adapter.listAssets.mockRejectedValueOnce(new Error("inventory unavailable"));
    await poll();
    await poll();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(["rejected read", "missing list", "incomplete row"])(
    "publishes the healthy asset while retaining the other baseline (%s)",
    async (failure) => {
      const { adapter, poll, sendMessage } = await beginPolling();
      await poll();
      adapter.listTransfers.mockResolvedValueOnce([
        { idx: 2, status: "Settled", kind: "ReceiveBlind", amount: 20 },
      ]);
      if (failure === "rejected read") {
        adapter.listTransfers.mockRejectedValueOnce(new Error("transfer list unavailable"));
      } else {
        adapter.listTransfers.mockResolvedValueOnce(failure === "missing list" ? {} : [{ idx: 1 }]);
      }
      await poll();
      expect(sendMessage.mock.calls.map(([, event]) => event.event)).toEqual([
        "rgb:transferReceived",
        "rgb:transferSettled",
      ]);
      await poll();
      expect(sendMessage).toHaveBeenCalledTimes(2);
    },
  );

  it("emits settlement once when a previously seen unknown status becomes settled", async () => {
    const { adapter, poll, sendMessage } = await beginPolling();
    await poll();
    adapter.listTransfers.mockResolvedValueOnce([{ idx: 2, kind: "ReceiveBlind" }]);
    await poll();
    expect(sendMessage).not.toHaveBeenCalled();

    const settled = [{ idx: 2, kind: "ReceiveBlind", status: "Settled" }];
    adapter.listTransfers.mockResolvedValueOnce(settled);
    await poll();
    adapter.listTransfers.mockResolvedValueOnce(settled);
    await poll();
    expect(sendMessage.mock.calls.map(([, message]) => message.event)).toEqual([
      "rgb:transferSettled",
    ]);
  });

  it("delivers to a subscribed site and honors a revocation during refresh", async () => {
    const origin = "https://app.example";
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      ...chrome,
      alarms: { create: vi.fn() },
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 7, url: `${origin}/wallet` }]),
        sendMessage,
      },
    });
    const transfer = { idx: 1, status: "WaitingCounterparty", kind: "ReceiveBlind", amount: 10 };
    const adapter = {
      isConnected: () => true,
      refreshBalances: vi.fn().mockResolvedValue(undefined),
      listAssets: vi.fn().mockResolvedValue([{ id: "BTC" }, { id: "rgb:demo" }]),
      listTransfers: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([transfer]),
    };
    const protocols = { getAdapter: () => adapter } as unknown as ProtocolManager;
    await approveWebAppOrigin(origin);
    await subscribeRgbDappEvents(origin);
    await handleRgbDappEventsAlarm(protocols);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(adapter.listTransfers).toHaveBeenCalledExactlyOnceWith({ asset_id: "rgb:demo" });

    await handleRgbDappEventsAlarm(protocols);
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      7,
      {
        action: "WEBLN_EVENT",
        event: "rgb:transferReceived",
        origin,
        payload: expect.objectContaining({ assetId: "rgb:demo", amount: 10, transferId: 1 }),
      },
      { frameId: 0 },
    );

    adapter.refreshBalances.mockImplementationOnce(() => revokeWebAppOrigin(origin));
    adapter.listTransfers.mockResolvedValueOnce([{ ...transfer, status: "Settled" }]);
    await handleRgbDappEventsAlarm(protocols);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe("normalizeRgbTransfer", () => {
  it("reads snake_case rgb-lib fields", () => {
    const payload = normalizeRgbTransfer(
      {
        idx: 7,
        status: "WaitingCounterparty",
        kind: "ReceiveBlind",
        requested_assignment: { value: 42 },
        recipient_id: "utxob:abc",
        txid: "deadbeef",
      },
      "rgb:asset1",
    );
    expect(payload).toEqual({
      assetId: "rgb:asset1",
      transferId: 7,
      status: "WaitingCounterparty",
      kind: "ReceiveBlind",
      amount: 42,
      recipientId: "utxob:abc",
      txid: "deadbeef",
    });
  });

  it("reads camelCase fields and enum-object variants", () => {
    const payload = normalizeRgbTransfer(
      {
        batchTransferIdx: 3,
        status: { Settled: {} },
        kind: { Send: {} },
        requestedAssignment: { Fungible: 5 },
        recipientId: "utxob:xyz",
      },
      null,
    );
    expect(payload.transferId).toBe(3);
    expect(payload.status).toBe("Settled");
    expect(payload.kind).toBe("Send");
    expect(payload.amount).toBe(5);
    expect(payload.recipientId).toBe("utxob:xyz");
    expect(payload.assetId).toBeNull();
  });

  it("degrades gracefully on garbage", () => {
    const payload = normalizeRgbTransfer(null, "rgb:a");
    expect(payload.assetId).toBe("rgb:a");
    expect(payload.status).toBe("Unknown");
    expect(payload.transferId).toBeNull();
    expect(payload.amount).toBeNull();
  });
});

describe("rgbTransfersFrom", () => {
  it("accepts a bare array", () => {
    expect(rgbTransfersFrom([{ idx: 1 }])).toHaveLength(1);
  });

  it("accepts a { transfers: [...] } wrapper", () => {
    expect(rgbTransfersFrom({ transfers: [{ idx: 1 }, { idx: 2 }] })).toHaveLength(2);
  });

  it("returns [] for anything else", () => {
    expect(rgbTransfersFrom(null)).toEqual([]);
    expect(rgbTransfersFrom("nope")).toEqual([]);
    expect(rgbTransfersFrom({})).toEqual([]);
  });
});
