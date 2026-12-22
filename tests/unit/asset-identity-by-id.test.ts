import { describe, expect, it } from "vitest";

import { mapSparkActivityItem } from "@/components/activity/use-activity-data";
import { isAdapterBtcAsset, isSameSparkToken } from "@/lib/assets/known-assets";
import { USDB_TOKEN_ADDRESS, USDB_TOKEN_ADDRESS_ALIASES } from "@/protocols/types/flashnet";
import type { UnifiedTransaction } from "@/protocols/types/base";

const USDB = USDB_TOKEN_ADDRESS.mainnet;
const FAKE = "btkn1fakeusdbtokenaddress";

function sparkTx(asset: Partial<NonNullable<UnifiedTransaction["asset"]>>): UnifiedTransaction {
  return {
    id: "t1",
    type: "receive",
    status: "confirmed",
    timestamp: 1_700_000_000_000,
    amount: 2_500_000,
    amountDisplay: "",
    asset: { precision: 6, name: "Token", ...asset },
  } as unknown as UnifiedTransaction;
}

describe("Spark token identity", () => {
  it("matches a token only by id, never by ticker", () => {
    expect(isSameSparkToken("mainnet", USDB, USDB.toUpperCase())).toBe(true);
    expect(isSameSparkToken("mainnet", USDB, FAKE)).toBe(false);
    expect(isSameSparkToken("mainnet", undefined, USDB)).toBe(false);
  });

  it("treats the USDB aliases as one token where the registry lists both", () => {
    const [canonical, regtestAlias] = USDB_TOKEN_ADDRESS_ALIASES;
    expect(isSameSparkToken("regtest", canonical, regtestAlias)).toBe(true);
    expect(isSameSparkToken("mainnet", canonical, regtestAlias)).toBe(false);
  });

  it("recognises native BTC by the adapter's asset id", () => {
    expect(isAdapterBtcAsset({ id: "BTC" })).toBe(true);
    expect(isAdapterBtcAsset({ id: FAKE })).toBe(false);
    expect(isAdapterBtcAsset(undefined)).toBe(false);
  });
});

describe("Spark activity", () => {
  it("shows a token whose issuer named it BTC under its own id", () => {
    expect(mapSparkActivityItem(sparkTx({ id: FAKE, ticker: "BTC" }), {})).toMatchObject({
      asset: FAKE,
      assetTicker: "BTC",
      rawSats: undefined,
      amount: "2.5",
    });
  });

  it("shows the adapter's BTC as sats", () => {
    expect(
      mapSparkActivityItem(sparkTx({ id: "BTC", ticker: "BTC", precision: 8 }), {}),
    ).toMatchObject({ asset: "BTC", assetTicker: "sats", rawSats: 2_500_000 });
  });

  it("drops entries that are neither a send nor a receive", () => {
    expect(mapSparkActivityItem({ ...sparkTx({ id: "BTC" }), type: "swap" }, {})).toBeNull();
  });
});
