import { describe, expect, it } from "vitest";

import {
  getDashboardOnchainBtcBalance,
  getDashboardOnchainBtcPendingBalance,
} from "@/hooks/use-node-data";

describe("dashboard on-chain BTC balance", () => {
  it("excludes unconfirmed sats from the confirmed headline and surfaces them as pending", () => {
    const balance = {
      confirmed: 0,
      unconfirmed: 7_500,
      total: 7_500,
    };
    expect(getDashboardOnchainBtcBalance(balance)).toBe(0);
    expect(getDashboardOnchainBtcPendingBalance(balance)).toBe(7_500);
  });

  it("preserves the confirmed balance when there is no pending change", () => {
    const balance = {
      confirmed: 12_000,
      unconfirmed: 0,
      total: 12_000,
    };
    expect(getDashboardOnchainBtcBalance(balance)).toBe(12_000);
    expect(getDashboardOnchainBtcPendingBalance(balance)).toBe(0);
  });

  it("counts confirmed RGB colored sats as balance but never colored unconfirmed sats as incoming Bitcoin", () => {
    const balance = {
      confirmed: 10_000,
      unconfirmed: 1_500,
      total: 11_500,
      colored: 4_000,
      coloredUnconfirmed: 2_000,
    };
    expect(getDashboardOnchainBtcBalance(balance)).toBe(14_000);
    expect(getDashboardOnchainBtcPendingBalance(balance)).toBe(1_500);
  });
});
