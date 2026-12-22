import { describe, expect, it } from "vitest";
import { mapNostrDappActivityItem } from "@/components/activity/use-activity-data";
import type { NostrDappActivityEntry } from "@/protocols/nostr/dapp-activity";

function entry(overrides: Partial<NostrDappActivityEntry> = {}): NostrDappActivityEntry {
  return {
    id: "nwc-1",
    type: "nwc_payment_paid",
    createdAt: 1_700_000_000_000,
    origin: "https://ditto.pub",
    label: "ditto.pub",
    method: "pay_invoice",
    clientPubkey: "11".repeat(32),
    relay: "wss://relay.example",
    amountMsat: 21_000,
    amountSats: 21,
    invoicePreview: "lnbc210n1example",
    destination: "02".repeat(32),
    result: { paymentHash: "payment-hash" },
    ...overrides,
  };
}

describe("mapNostrDappActivityItem", () => {
  it("maps paid zap activity into a Lightning activity row", () => {
    const item = mapNostrDappActivityItem(
      entry({
        zap: {
          requestId: "33".repeat(32),
          senderPubkey: "44".repeat(32),
          recipient: "55".repeat(32),
          relays: ["wss://relay.example"],
        },
      }),
    );

    expect(item).toMatchObject({
      type: "nostr_zap",
      status: "confirmed",
      rawSats: 21,
      txid: "payment-hash",
      origin: "https://ditto.pub",
      zapRequestId: "33".repeat(32),
      zapReceiptStatus: "pending",
      layer: "LN",
    });
  });

  it("carries the preimage only for paid NWC payments", () => {
    const preimage = "cd".repeat(32);
    expect(
      mapNostrDappActivityItem(entry({ result: { paymentHash: "payment-hash", preimage } })),
    ).toMatchObject({ status: "confirmed", preimage });
    expect(
      mapNostrDappActivityItem(
        entry({ type: "nwc_payment_prompted", result: { paymentHash: "payment-hash", preimage } }),
      )?.preimage,
    ).toBeUndefined();
  });

  it("marks failed NWC payments as failed sends", () => {
    const item = mapNostrDappActivityItem(
      entry({
        type: "nwc_payment_failed",
        zap: undefined,
        result: undefined,
        error: { code: "PAYMENT_FAILED", message: "Route failed" },
      }),
    );

    expect(item).toMatchObject({
      type: "send",
      status: "failed",
      kind: "NWC Payment Failed",
      txid: "nwc-1",
    });
  });
});
