import { describe, expect, it } from "vitest";
import { computeRefundCountdown, formatRefundCountdown } from "@/lib/transfers/refund-countdown";

describe("computeRefundCountdown", () => {
  it("returns null for missing locktime", () => {
    expect(computeRefundCountdown(undefined, 1000)).toBeNull();
    expect(computeRefundCountdown(null, 1000)).toBeNull();
    expect(computeRefundCountdown(Number.NaN, 1000)).toBeNull();
  });

  it("reports ready when locktime has passed", () => {
    const c = computeRefundCountdown(1000, 1000);
    expect(c).toMatchObject({ ready: true, remainingSeconds: 0, labelKey: "ready" });
    expect(formatRefundCountdown(c!)).toBe("ready");
  });

  it("formats hours and minutes", () => {
    // 18h 42m = 18*3600 + 42*60 = 67320
    const c = computeRefundCountdown(1_000_000 + 67_320, 1_000_000);
    expect(c).toMatchObject({
      ready: false,
      labelKey: "hours_minutes",
      hours: 18,
      minutes: 42,
    });
    expect(formatRefundCountdown(c!)).toBe("18 h 42 min");
  });

  it("formats minutes only", () => {
    const c = computeRefundCountdown(1_000 + 12 * 60, 1_000);
    expect(c).toMatchObject({ labelKey: "minutes", minutes: 12 });
    expect(formatRefundCountdown(c!)).toBe("12 min");
  });

  it("formats seconds when under a minute", () => {
    const c = computeRefundCountdown(1_000 + 45, 1_000);
    expect(c).toMatchObject({ labelKey: "seconds", seconds: 45 });
    expect(formatRefundCountdown(c!)).toBe("45 s");
  });
});
