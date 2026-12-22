import { DEFAULT_ACCOUNT_NETWORKS } from "@/lib/wallet/networks";
import { DEFAULT_PROTOCOL_STATUSES } from "@/lib/wallet/state";
import { describe, expect, it } from "vitest";

import { deriveConnectionStateFromWalletPayload } from "@/lib/runtime/connection-state";
import type { WalletStatePayload } from "@/lib/wallet/state";

describe("deriveConnectionStateFromWalletPayload", () => {
  it("keeps RLN configured when RGB is optional and offline", () => {
    const payload: WalletStatePayload = {
      walletStatus: "connected",
      rgbL1Configured: false,
      liquidConfigured: false,
      barkConfigured: false,
      protocols: {
        ...DEFAULT_PROTOCOL_STATUSES,
        spark: "connected",
        arkade: "connected",
        rgb: "unconfigured",
      },
      rgbConfigured: true,
      activeProtocol: "SPARK",
    };

    const state = deriveConnectionStateFromWalletPayload(payload, DEFAULT_ACCOUNT_NETWORKS);

    expect(state.accounts.RGB.configured).toBe(true);
    expect(state.accounts.RGB.connected).toBe(false);
    expect(state.connectedAccounts).toEqual(["SPARK", "ARKADE"]);
    expect(state.primaryAccount).toBe("SPARK");
    expect(state.walletReadiness).toBe("ready");
  });

  it('bridges the engine activeProtocol "RGB_LN" back to the "RGB" account id', () => {
    const payload: WalletStatePayload = {
      walletStatus: "connected",
      rgbL1Configured: false,
      liquidConfigured: false,
      barkConfigured: false,
      protocols: {
        ...DEFAULT_PROTOCOL_STATUSES,
        spark: "connected",
        arkade: "connected",
        rgb: "connected",
      },
      rgbConfigured: true,
      // wallet-engine reports the qualified protocol type, not the account id
      activeProtocol: "RGB_LN",
    };

    const state = deriveConnectionStateFromWalletPayload(payload, DEFAULT_ACCOUNT_NETWORKS);

    // activeNetwork must be the account id "RGB" so UI `=== "RGB"` checks match
    expect(state.activeNetwork).toBe("RGB");
    // and the primary account lookup (keyed by account id) must resolve to RGB
    expect(state.primaryAccount).toBe("RGB");
  });

  it("marks readiness as degraded when a required account is in error", () => {
    const payload: WalletStatePayload = {
      walletStatus: "connected",
      rgbL1Configured: false,
      liquidConfigured: false,
      barkConfigured: false,
      protocols: {
        ...DEFAULT_PROTOCOL_STATUSES,
        spark: "error",
        arkade: "connected",
        rgb: "unconfigured",
      },
      rgbConfigured: false,
      activeProtocol: "ARKADE",
    };

    const state = deriveConnectionStateFromWalletPayload(payload, DEFAULT_ACCOUNT_NETWORKS);

    expect(state.connectedAccounts).toEqual(["ARKADE"]);
    expect(state.primaryAccount).toBe("ARKADE");
    expect(state.walletReadiness).toBe("degraded");
  });
});
