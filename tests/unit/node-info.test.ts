import { describe, expect, it } from "vitest";

import { getLightningSpendableBalanceSat } from "@/lib/wallet/node-info";

describe("node info helpers", () => {
  it("uses outbound channel balance as the spendable Lightning balance", () => {
    expect(
      getLightningSpendableBalanceSat({
        local_balance_sat: 50_000,
        outbound_balance_msat: 12_345_000,
      }),
    ).toBe(12_345);
  });

  it("keeps zero outbound balance instead of falling back to local balance", () => {
    expect(
      getLightningSpendableBalanceSat({
        local_balance_sat: 50_000,
        outbound_balance_msat: 0,
      }),
    ).toBe(0);
  });

  it("falls back to legacy local and channel balance fields", () => {
    expect(getLightningSpendableBalanceSat({ local_balance_sat: 42 })).toBe(42);
    expect(getLightningSpendableBalanceSat({ channelsBalanceMsat: 21_000 })).toBe(21);
  });
});
