import { describe, expect, it } from "vitest";

import {
  fromEngineProtocol,
  toEngineProtocol,
  isRgbProtocolValue,
  getReceiveMethodsForAccount,
  getSendRouteSummary,
} from "@/lib/wallet/routing";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";

describe("RGB-L1 is a distinct account from RGB-LN", () => {
  it("bridges RGB-LN and RGB-L1 to separate engine protocols", () => {
    expect(toEngineProtocol("RGB")).toBe("RGB_LN");
    expect(toEngineProtocol("RGB_L1")).toBe("RGB_L1");
    expect(fromEngineProtocol("RGB_LN")).toBe("RGB");
    // RGB_L1 must NOT collapse onto RGB — it is its own account.
    expect(fromEngineProtocol("RGB_L1")).toBe("RGB_L1");
  });

  it("treats RGB_L1 as NOT the RGB-LN account in isRgbProtocolValue", () => {
    expect(isRgbProtocolValue("RGB")).toBe(true);
    expect(isRgbProtocolValue("RGB_LN")).toBe(true);
    expect(isRgbProtocolValue("RGB_L1")).toBe(false);
  });

  it("derives a distinct, optional RGB_L1 account", () => {
    const accounts = deriveWalletAccounts({
      protocols: {
        spark: "connected",
        arkade: "connected",
        rgb: "unconfigured",
        rgbL1: "connected",
      },
      rgbL1Configured: true,
    });
    expect(accounts.RGB_L1.id).toBe("RGB_L1");
    expect(accounts.RGB_L1.connected).toBe(true);
    expect(accounts.RGB_L1.configured).toBe(true);
    expect(accounts.RGB_L1.optional).toBe(true);
    // The RGB-LN account stays independent.
    expect(accounts.RGB.connected).toBe(false);
  });

  it("offers RGB_L1 only on-chain rails — no Lightning", () => {
    expect(getReceiveMethodsForAccount("RGB_L1", "RGB")).toEqual(["rgb_l1"]);
    expect(getReceiveMethodsForAccount("RGB_L1", "BTC")).toEqual(["bitcoin_l1"]);
    // RGB-LN still offers Lightning alongside on-chain RGB invoices.
    expect(getReceiveMethodsForAccount("RGB", "RGB")).toEqual(["rgb_l1", "lightning"]);
  });

  it("pays a BOLT11 invoice from RGB_L1 only through a maker swap", () => {
    expect(getSendRouteSummary("RGB_L1", "lightning")?.method).toBe("maker_submarine");
    expect(getSendRouteSummary("RGB_L1", "lightning-address")).toBeNull();
    expect(getSendRouteSummary("RGB_L1", "lnurl-pay")).toBeNull();
    // On-chain BTC from RGB_L1 routes to bitcoin_l1.
    expect(getSendRouteSummary("RGB_L1", "bitcoin")?.method).toBe("bitcoin_l1");
  });
});
