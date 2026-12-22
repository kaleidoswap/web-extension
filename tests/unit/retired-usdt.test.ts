import { describe, expect, it } from "vitest";
import { RETIRED_MUTINYNET_USDT_ID } from "@/lib/assets/known-assets";
import { holdsRetiredUsdt } from "@/lib/assets/retired-usdt";
import type { UnifiedAssetView } from "@/types/wallet";

const view = (asset_id: string, total: number) =>
  ({
    asset_id,
    balance: { total, settled: total, future: total, spendable: total },
  }) as unknown as UnifiedAssetView;

describe("holdsRetiredUsdt", () => {
  it("is true when the wallet holds the USDT retired by RGB rc.4", () => {
    expect(holdsRetiredUsdt([view(RETIRED_MUTINYNET_USDT_ID, 5)])).toBe(true);
  });

  it("is false with no balance in it, or for another asset", () => {
    expect(holdsRetiredUsdt([view(RETIRED_MUTINYNET_USDT_ID, 0)])).toBe(false);
    expect(
      holdsRetiredUsdt([view("rgb:rHl0WnFw-o_q5Ms6-iBo5mbV-v4V_Wmg-_UY93Ya-fQLQ7Vo", 5)]),
    ).toBe(false);
  });
});
