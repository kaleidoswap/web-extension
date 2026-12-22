import { describe, expect, it } from "vitest";

import { getLiquidConnectionNotice } from "@/lib/liquid-connection-notice";
import type { LiquidSyncWarning } from "@/lib/liquid-sync-warning";

const fallbackWarning: LiquidSyncWarning = {
  code: "LIQUID_WATERFALLS_FALLBACK",
  message: "Liquid Waterfalls failed; using standard Esplora fallback.",
  occurredAt: 1,
};

describe("getLiquidConnectionNotice", () => {
  it("does not warn users who never configured Liquid", () => {
    expect(getLiquidConnectionNotice(false, false, false, fallbackWarning)).toBeNull();
  });

  it("warns when a configured Liquid account is disconnected", () => {
    expect(getLiquidConnectionNotice(true, false, false, fallbackWarning)).toEqual({
      title: "Liquid connection unavailable",
      message: "Liquid is configured but not connected. Open settings to reconnect.",
    });
  });

  it("does not report a failure while a configured Liquid account is still connecting", () => {
    expect(getLiquidConnectionNotice(true, false, true, fallbackWarning)).toBeNull();
  });

  it("shows the recoverable fallback warning while Liquid remains connected", () => {
    expect(getLiquidConnectionNotice(true, true, false, fallbackWarning)).toEqual({
      title: "Liquid connection degraded",
      message: "Liquid Waterfalls failed; using standard Esplora fallback.",
    });
  });

  it("shows nothing for a healthy connected Liquid account", () => {
    expect(getLiquidConnectionNotice(true, true, false, null)).toBeNull();
  });
});
