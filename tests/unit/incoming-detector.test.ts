import { describe, expect, it } from "vitest";

import {
  detectIncoming,
  type BalanceSnapshot,
  type IncomingTracker,
} from "@/lib/notifications/incoming-detector";
import { isRecognizedAsset } from "@/hooks/use-incoming-notifications";
import type { UnifiedAssetView } from "@/types/wallet";

function snap(total: number, settled: number): BalanceSnapshot {
  return {
    key: "btc:SPARK:mainnet",
    ticker: "BTC",
    location: "Spark",
    precision: 8,
    isBtc: true,
    total,
    settled,
    recognized: true,
  };
}

describe("detectIncoming", () => {
  it("treats the first reading as a baseline", () => {
    const tracker: IncomingTracker = new Map();
    expect(detectIncoming(tracker, [snap(5_000, 5_000)])).toEqual([]);
  });

  it("announces a settled arrival as received", () => {
    const tracker: IncomingTracker = new Map();
    detectIncoming(tracker, [snap(5_000, 5_000)]);
    const [event] = detectIncoming(tracker, [snap(6_000, 6_000)]);
    expect(event).toMatchObject({ kind: "received", amount: 1_000 });
  });

  it("announces a pending arrival, then its confirmation once", () => {
    const tracker: IncomingTracker = new Map();
    detectIncoming(tracker, [snap(5_000, 5_000)]);
    expect(detectIncoming(tracker, [snap(7_000, 5_000)])).toMatchObject([
      { kind: "incoming", amount: 2_000 },
    ]);
    expect(detectIncoming(tracker, [snap(7_000, 7_000)])).toMatchObject([
      { kind: "received", amount: 2_000 },
    ]);
    expect(detectIncoming(tracker, [snap(7_000, 7_000)])).toEqual([]);
  });

  it("stays quiet when the user's own change output confirms", () => {
    const tracker: IncomingTracker = new Map();
    detectIncoming(tracker, [snap(10_000, 10_000)]);
    expect(detectIncoming(tracker, [snap(8_900, 0)])).toEqual([]);
    expect(detectIncoming(tracker, [snap(8_900, 8_900)])).toEqual([]);
  });
});

describe("isRecognizedAsset", () => {
  const view = (accountId: UnifiedAssetView["accountId"], asset_id: string) =>
    ({ accountId, asset_id, accountNetwork: "signet" }) as UnifiedAssetView;

  it("names only assets the wallet recognises by id", () => {
    expect(
      isRecognizedAsset(view("RGB", "rgb:Qk7UxhdW-SSeWzGK-r~_ujxS-PqGIAtt-qopmL0H-DBZNO5s")),
    ).toBe(true);
    expect(isRecognizedAsset(view("RGB_L1", "rgb:someone-else-issued-usdt"))).toBe(false);
    expect(isRecognizedAsset(view("ARKADE", "anything"))).toBe(false);
  });
});
