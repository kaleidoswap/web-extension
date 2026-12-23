import { describe, expect, it } from "vitest";

import { withoutForeignUsdtRgb } from "@/background/maker-v2-assets";
import { MAKER_RGB_USDT_CONTRACT_ID, RETIRED_MUTINYNET_USDT_ID } from "@/lib/assets/known-assets";

const submarine = (fromAssetId?: string) => ({
  BTC: { BTC: { rate: 1 } },
  "USDT-RGB": { BTC: { rate: 0.0022, ...(fromAssetId ? { fromAssetId } : {}) } },
});
const reverse = (toAssetId?: string) => ({
  BTC: {
    BTC: { rate: 1 },
    "L-USDT": { rate: 900, toAssetId: "5a06" },
    "USDT-RGB": { rate: 450, ...(toAssetId ? { toAssetId } : {}) },
  },
});

describe("USDT-RGB pairs of another contract", () => {
  it("drops both directions and keeps every other pair", () => {
    expect(
      withoutForeignUsdtRgb(submarine(RETIRED_MUTINYNET_USDT_ID), MAKER_RGB_USDT_CONTRACT_ID),
    ).toEqual({ BTC: { BTC: { rate: 1 } }, "USDT-RGB": {} });
    expect(
      withoutForeignUsdtRgb(reverse(RETIRED_MUTINYNET_USDT_ID), MAKER_RGB_USDT_CONTRACT_ID),
    ).toEqual({ BTC: { BTC: { rate: 1 }, "L-USDT": { rate: 900, toAssetId: "5a06" } } });
  });

  it("keeps the pairs of the wallet's contract, and of a maker that publishes none", () => {
    for (const id of [MAKER_RGB_USDT_CONTRACT_ID, undefined]) {
      expect(withoutForeignUsdtRgb(submarine(id), MAKER_RGB_USDT_CONTRACT_ID)).toEqual(
        submarine(id),
      );
      expect(withoutForeignUsdtRgb(reverse(id), MAKER_RGB_USDT_CONTRACT_ID)).toEqual(reverse(id));
    }
  });

  it("leaves an unreadable table alone", () => {
    expect(withoutForeignUsdtRgb(undefined, MAKER_RGB_USDT_CONTRACT_ID)).toBeUndefined();
    expect(withoutForeignUsdtRgb({ BTC: null }, MAKER_RGB_USDT_CONTRACT_ID)).toEqual({ BTC: null });
  });
});
