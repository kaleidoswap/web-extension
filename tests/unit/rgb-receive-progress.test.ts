import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  receivedFungibleAmount,
  formatRgbReceivedAmount,
  rgbConfirmationCount,
  rgbReceiveNetworkLabel,
} from "@/lib/transfers/rgb-receive-progress";
import { reconcileRgbRequests } from "@/background/rgb-requests";
import { readRgbReceiveConfirmations, readRgbTxState } from "@/background/rgb-receive-confirmations";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

beforeEach(() => {
  clearStorage();
  vi.restoreAllMocks();
});
describe("received RGB amount", () => {
  it("sums actual received allocations, keeping large integers exact", () => {
    expect(receivedFungibleAmount([{ Fungible: "9007199254740993" }, { Fungible: 7 }])).toBe(
      "9007199254741000",
    );
    expect(receivedFungibleAmount([{ type: "Fungible", value: 2500 }])).toBe("2500");
    expect(formatRgbReceivedAmount("2500", 2)).toBe("25");
    expect(formatRgbReceivedAmount("2500", undefined)).toBeNull();
  });
  it.each([
    undefined,
    [],
    [{ Fungible: -1 }],
    [{ Fungible: Number.MAX_SAFE_INTEGER + 1 }],
    [{ Fungible: 1.1 }],
    [{ NonFungible: 1 }],
  ])("does not fabricate amounts from %j", (assignments) => {
    expect(receivedFungibleAmount(assignments)).toBeNull();
  });
  it("keeps the request separate from the transfer and clears missing receipt data", () => {
    const [request] = reconcileRgbRequests(
      [],
      [
        {
          recipient_id: "id",
          kind: "ReceiveBlind",
          status: "WaitingConfirmations",
          requested_assignment: { Fungible: 5000 },
          assignments: [{ Fungible: 2500 }],
        },
      ],
    );
    expect(request).toMatchObject({ amount: 5000, receivedAmount: "2500", status: "incoming" });
    const [unknownAmount] = reconcileRgbRequests(
      [{ ...request, amount: null }],
      [
        {
          recipient_id: "id",
          kind: "ReceiveBlind",
          status: "Settled",
          requested_assignment: { Fungible: 5000 },
        },
      ],
    );
    expect(unknownAmount).toMatchObject({
      amount: null,
      receivedAmount: null,
      confirmations: null,
      status: "received",
    });
  });
});
describe("Bitcoin confirmation evidence", () => {
  it("counts inclusive confirmations but never manufactures a count from settlement", () => {
    expect(rgbConfirmationCount({ confirmed: true, block_height: 100 }, 102)).toBe(3);
    expect(rgbConfirmationCount({ confirmed: false }, null)).toBe(0);
    expect(rgbConfirmationCount({ confirmed: true, block_height: 103 }, 102)).toBeNull();
    expect(rgbConfirmationCount({ confirmed: true }, 102)).toBeNull();
    expect(rgbConfirmationCount({ confirmed: true, block_height: 100 }, null)).toBeNull();
    expect(rgbConfirmationCount({ status: "Settled" }, 102)).toBeNull();
    expect(rgbReceiveNetworkLabel("signet")).toBe("Signet");
    expect(rgbReceiveNetworkLabel("mutinynet")).toBe("Mutinynet");
  });
  it("uses only the selected network's configured indexer and rejects mismatched scopes", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: {
        rgbL1: { network: "signet", indexerUrl: "https://indexer.example/api/" },
      },
    });
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        String(input).endsWith("/status")
          ? new Response(JSON.stringify({ confirmed: true, block_height: 100 }))
          : new Response("102"),
      );
    const txid = "ab".repeat(32);
    expect(await readRgbReceiveConfirmations("mutinynet", txid)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await readRgbReceiveConfirmations("signet", txid)).toBe(3);
    expect(fetcher.mock.calls.map((call) => String(call[0]))).toEqual([
      `https://indexer.example/api/tx/${txid}/status`,
      "https://indexer.example/api/blocks/tip/height",
    ]);
    fetcher.mockRejectedValue(new Error("indexer timeout"));
    expect(await readRgbReceiveConfirmations("signet", txid)).toBeNull();
  });
  it("tells a transaction the indexer has never seen (404) from one it can't reach", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: {
        rgbL1: { network: "signet", indexerUrl: "https://indexer.example/api/" },
      },
    });
    const txid = "cd".repeat(32);
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        String(input).endsWith("/status")
          ? new Response("Transaction not found", { status: 404 })
          : new Response("102"),
      );
    expect(await readRgbTxState("signet", txid)).toEqual({ confirmations: null, notFound: true });
    fetcher.mockImplementation(async () => new Response("boom", { status: 500 }));
    expect(await readRgbTxState("signet", txid)).toEqual({ confirmations: null, notFound: false });
  });
});
