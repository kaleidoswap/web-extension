import { describe, expect, it } from "vitest";

import {
  getSwapVenuesForAssetProtocol,
  hasSwapVenueForAssetProtocol,
  SWAP_VENUE_CAPABILITIES,
} from "@/protocols/swap-venues";

describe("SWAP_VENUE_CAPABILITIES", () => {
  it("declares unique venue ids", () => {
    const ids = SWAP_VENUE_CAPABILITIES.map((venue) => venue.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("models Flashnet as a Spark venue", () => {
    const flashnet = SWAP_VENUE_CAPABILITIES.find((venue) => venue.id === "flashnet");
    expect(flashnet?.executionContexts).toContain("SPARK");
    expect(flashnet?.assetProtocols).toContain("SPARK");
  });

  it("models KaleidoSwap as a multi-context venue", () => {
    const kaleido = SWAP_VENUE_CAPABILITIES.find((venue) => venue.id === "kaleidoswap");
    expect(kaleido?.executionContexts).toEqual(["RGB_L1", "RGB_LN", "LIQUID", "ARKADE", "RLN"]);
    expect(kaleido?.assetProtocols).toEqual(["BTC", "RGB_L1", "RGB_LN", "LIQUID", "ARKADE"]);
  });

  it("reports venue availability by asset protocol", () => {
    expect(getSwapVenuesForAssetProtocol("RGB_LN").map((venue) => venue.id)).toEqual([
      "kaleidoswap",
    ]);
    expect(getSwapVenuesForAssetProtocol("SPARK").map((venue) => venue.id)).toEqual(["flashnet"]);
    expect(getSwapVenuesForAssetProtocol("ARKADE").map((venue) => venue.id)).toEqual([
      "kaleidoswap",
    ]);
    expect(hasSwapVenueForAssetProtocol("BTC")).toBe(true);
    expect(hasSwapVenueForAssetProtocol(null)).toBe(false);
  });
});
