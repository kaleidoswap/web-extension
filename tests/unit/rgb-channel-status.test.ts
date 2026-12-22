import { describe, expect, it } from "vitest";

import {
  getRgbAssetChannelStatus,
  getRgbAssetListStatus,
  type RgbStatusChannel,
} from "@/lib/assets/rgb-channel-status";
import type { UnifiedAssetView } from "@/types/wallet";

function channel(overrides: Partial<RgbStatusChannel> = {}): RgbStatusChannel {
  return {
    asset_id: "rgb:asset",
    ready: true,
    ...overrides,
  };
}

function makeAssetView(overrides: Partial<UnifiedAssetView> = {}): UnifiedAssetView {
  return {
    key: "RGB:RGB:rgb:asset:RGB_LN",
    asset_id: "rgb:asset",
    ticker: "TKN",
    name: "Token",
    protocol: "RGB_LN",
    layer: "RGB_LN",
    precision: 0,
    accountId: "RGB",
    assetFamily: "RGB",
    isNativeBtc: false,
    balance: {
      total: 0,
      available: 0,
      pending: 0,
      locked: 0,
      settled: 0,
      future: 0,
      spendable: 0,
      offchain_outbound: 0,
      offchain_inbound: 0,
    },
    capabilities: {
      canSend: true,
      canReceive: true,
      canSwap: false,
      supportsLightning: true,
      supportsOnchain: true,
    },
    ...overrides,
  };
}

describe("getRgbAssetChannelStatus", () => {
  it("reports ready when at least one asset channel is ready", () => {
    const status = getRgbAssetChannelStatus(
      [channel({ ready: false }), channel({ ready: true })],
      "rgb:asset",
    );

    expect(status).toMatchObject({
      hasChannels: true,
      hasReadyChannels: true,
      readyChannelCount: 1,
      totalChannelCount: 2,
      allUnconfirmed: false,
      kind: "ready",
    });
  });

  it("reports pending when channels exist but none are ready", () => {
    const status = getRgbAssetChannelStatus(
      [channel({ ready: false }), channel({ ready: undefined })],
      "rgb:asset",
    );

    expect(status).toMatchObject({
      hasChannels: true,
      hasReadyChannels: false,
      readyChannelCount: 0,
      totalChannelCount: 2,
      allUnconfirmed: true,
      kind: "pending",
    });
  });

  it("reports missing when no channel exists for the asset", () => {
    const status = getRgbAssetChannelStatus([channel({ asset_id: "rgb:other" })], "rgb:asset");

    expect(status).toMatchObject({
      hasChannels: false,
      hasReadyChannels: false,
      readyChannelCount: 0,
      totalChannelCount: 0,
      allUnconfirmed: false,
      kind: "missing",
    });
  });

  it("reports none for an empty asset id", () => {
    const status = getRgbAssetChannelStatus([channel()], null);

    expect(status).toMatchObject({
      assetId: "",
      hasChannels: false,
      kind: "none",
    });
  });
});

describe("getRgbAssetListStatus", () => {
  it("returns pending for an RGB asset with only unconfirmed channels", () => {
    expect(getRgbAssetListStatus(makeAssetView(), [channel({ ready: false })])).toBe("pending");
  });

  it("does not return pending for a ready RGB asset channel", () => {
    expect(getRgbAssetListStatus(makeAssetView(), [channel({ ready: true })])).toBeNull();
  });

  it("does not return pending for an RGB asset with no channel", () => {
    expect(getRgbAssetListStatus(makeAssetView(), [])).toBeNull();
  });

  it("does not return pending for non-RGB assets", () => {
    const asset = makeAssetView({
      protocol: "SPARK",
      layer: "SPARK_SPARK",
      accountId: "SPARK",
      assetFamily: "SPARK",
    });

    expect(getRgbAssetListStatus(asset, [channel({ ready: false })])).toBeNull();
  });

  it("ignores balance buckets when deriving pending status", () => {
    const asset = makeAssetView({
      balance: {
        ...makeAssetView().balance,
        settled: 100,
        future: 100,
        offchain_inbound: 100,
        offchain_outbound: 100,
      },
    });

    expect(getRgbAssetListStatus(asset, [])).toBeNull();
  });
});
