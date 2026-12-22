import { describe, expect, it } from "vitest";
import {
  instantOfferActivity,
  mapInstantOfferActivityItem,
} from "@/components/activity/use-activity-data";
import type { RgbInstantOfferRow, RgbInstantPurchaseRow } from "@/lib/runtime/background-api-protocol";

const ASSET = { id: "rgb:asset", ticker: "USDT", precision: 2, name: "Tether" };

const offer = (over: Partial<RgbInstantOfferRow>): RgbInstantOfferRow => ({
  offerId: "trade-1",
  origin: "https://market.example",
  assetId: ASSET.id,
  amount: "1250",
  priceSats: "20000",
  stage: "ready",
  createdAt: 1_700_000_000,
  ...over,
});

const purchase: RgbInstantPurchaseRow = {
  txid: "ee".repeat(32),
  origin: "https://market.example",
  assetId: ASSET.id,
  amount: "300",
  priceSats: "15000",
  createdAt: 1_700_000_100,
};

describe("instant offers in Activity", () => {
  it("labels each offer's RGB transfer by TXID", () => {
    const { labels, listed } = instantOfferActivity(
      [
        offer({ offerId: "a", stage: "sold", txid: "aa".repeat(32) }),
        offer({ offerId: "b", stage: "cancelled", txid: "bb".repeat(32) }),
        offer({ offerId: "c", stage: "moving", txid: "cc".repeat(32) }),
        offer({ offerId: "d", stage: "ready" }),
      ],
      [purchase],
    );
    expect(listed).toHaveLength(4);
    expect(labels.size).toBe(4);
    expect(labels.get("aa".repeat(32))).toMatch(/20.?000/);
    expect(labels.get("bb".repeat(32))).toBeTruthy();
    expect(labels.get("cc".repeat(32))).toBeTruthy();
    expect(labels.get(purchase.txid)).toMatch(/15.?000/);
    expect(new Set(labels.values()).size).toBe(4);
  });

  it("shows a listing as an offer row in the asset's precision", () => {
    const item = mapInstantOfferActivityItem(offer({}), ASSET);
    expect(item).toMatchObject({
      id: "offer-https://market.example-trade-1",
      type: "offer",
      asset: ASSET.id,
      assetTicker: "USDT",
      amount: "12.5",
      status: "confirmed",
      timestamp: 1_700_000_000_000,
      layer: "RGB-L1",
      origin: "https://market.example",
    });
    expect(item.label).toMatch(/20.?000/);
    expect(mapInstantOfferActivityItem(offer({ stage: "moving" }), ASSET).status).toBe("pending");
  });
});
