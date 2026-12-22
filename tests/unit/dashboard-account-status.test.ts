import { describe, expect, it } from "vitest";
import { ACCOUNT_META } from "@/lib/wallet/routing";

import {
  shouldShowLiquidStatusTab,
  getDegradedAccountIds,
  getDegradedKey,
  getDegradedLabel,
  shouldShowDegradedBanner,
} from "@/lib/dashboard-account-status";

describe("shouldShowLiquidStatusTab", () => {
  it("keeps the Liquid status chip visible while a configured account is connecting", () => {
    expect(
      shouldShowLiquidStatusTab({
        configured: true,
        connected: false,
      }),
    ).toBe(true);
  });

  it("hides Liquid before it has ever been configured", () => {
    expect(
      shouldShowLiquidStatusTab({
        configured: false,
        connected: false,
      }),
    ).toBe(false);
  });

  it("keeps Liquid visible after connection", () => {
    expect(
      shouldShowLiquidStatusTab({
        configured: true,
        connected: true,
      }),
    ).toBe(true);
  });
});

describe("getDegradedAccountIds", () => {
  it("flags an account that is connected but whose queries are failing", () => {
    // The Spark case: the adapter reports connected, but getBalance times out.
    const ids = getDegradedAccountIds({
      SPARK: { connected: true, failing: true },
      ARKADE: { connected: true, failing: false },
    });
    expect([...ids]).toEqual(["SPARK"]);
  });

  it("does not flag a disconnected account, even when its last query errored", () => {
    // A disconnected account has its own offline/error state — reporting it as
    // "not responding" would double-signal the same failure.
    const ids = getDegradedAccountIds({
      SPARK: { connected: false, failing: true },
    });
    expect(ids.size).toBe(0);
  });

  it("does not flag a healthy connected account", () => {
    const ids = getDegradedAccountIds({
      SPARK: { connected: true, failing: false },
      LIQUID: { connected: true, failing: false },
    });
    expect(ids.size).toBe(0);
  });

  it("flags every failing account independently", () => {
    const ids = getDegradedAccountIds({
      SPARK: { connected: true, failing: true },
      ARKADE: { connected: false, failing: true },
      RGB: { connected: true, failing: true },
      LIQUID: { connected: true, failing: false },
    });
    expect([...ids].sort()).toEqual(["RGB", "SPARK"]);
  });

  it("attributes an RGB on-chain timeout only to RGB, with Lightning healthy", () => {
    const ids = getDegradedAccountIds({
      RGB: { connected: true, failing: false },
      RGB_L1: { connected: true, failing: true },
    });
    expect([...ids]).toEqual(["RGB_L1"]);
    expect(getDegradedLabel([...ids].map((id) => ACCOUNT_META[id].title))).toBe("RGB");
  });

  it("ignores stale Lightning errors after switching to healthy on-chain", () => {
    expect(
      getDegradedAccountIds({
        RGB: { connected: false, failing: true },
        RGB_L1: { connected: true, failing: false },
      }).size,
    ).toBe(0);
  });

  it("clears the banner after the on-chain query recovers", () => {
    const ids = getDegradedAccountIds({ RGB_L1: { connected: true, failing: false } });
    expect(
      shouldShowDegradedBanner({
        degradedCount: ids.size,
        degradedKey: "",
        dismissedKey: null,
        isWalletUnlocking: false,
      }),
    ).toBe(false);
  });

  it("returns an empty set for no accounts", () => {
    expect(getDegradedAccountIds({}).size).toBe(0);
  });
});

describe("getDegradedKey", () => {
  it("is stable regardless of the order accounts started failing", () => {
    // Dismissal is scoped to this key — an unstable key would resurrect a
    // banner the user already dismissed just because iteration order changed.
    expect(getDegradedKey(["Spark", "Arkade"])).toBe(getDegradedKey(["Arkade", "Spark"]));
  });

  it("differs when a different account is failing", () => {
    expect(getDegradedKey(["Spark"])).not.toBe(getDegradedKey(["Arkade"]));
  });

  it("differs when an additional account starts failing", () => {
    expect(getDegradedKey(["Spark"])).not.toBe(getDegradedKey(["Spark", "Arkade"]));
  });
});

describe("getDegradedLabel", () => {
  it("names the account when exactly one is failing", () => {
    expect(getDegradedLabel(["Spark"])).toBe("Spark");
  });

  it("stays generic when several are failing", () => {
    expect(getDegradedLabel(["Spark", "Arkade"])).toBe("Some accounts");
  });
});

describe("shouldShowDegradedBanner", () => {
  const base = {
    degradedCount: 1,
    degradedKey: "Spark",
    dismissedKey: null as string | null,
    isWalletUnlocking: false,
  };

  it("shows when a connected account is failing and nothing was dismissed", () => {
    expect(shouldShowDegradedBanner(base)).toBe(true);
  });

  it("stays hidden when no account is degraded", () => {
    expect(shouldShowDegradedBanner({ ...base, degradedCount: 0, degradedKey: "" })).toBe(false);
  });

  it("stays hidden while the wallet is still connecting", () => {
    // Protocols connect progressively during unlock; transient errors there are
    // expected and must not raise an alarm.
    expect(shouldShowDegradedBanner({ ...base, isWalletUnlocking: true })).toBe(false);
  });

  it("stays hidden for the exact failure set the user dismissed", () => {
    expect(shouldShowDegradedBanner({ ...base, dismissedKey: "Spark" })).toBe(false);
  });

  it("re-appears when a different account starts failing after a dismissal", () => {
    expect(
      shouldShowDegradedBanner({
        ...base,
        degradedCount: 2,
        degradedKey: getDegradedKey(["Spark", "Arkade"]),
        dismissedKey: getDegradedKey(["Spark"]),
      }),
    ).toBe(true);
  });
});
