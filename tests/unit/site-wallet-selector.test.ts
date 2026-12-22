import { describe, expect, it } from "vitest";

import { isSiteWalletProtocol } from "@/background/site-wallet";
import { payingAccountRow } from "@/confirmation-popup/paying-account";
import { siteWalletOptions } from "@/components/settings/site-wallet-options";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";
import { DEFAULT_ACCOUNT_NETWORKS } from "@/lib/wallet/networks";

const t = (key: string) => key;

describe("payingAccountRow", () => {
  it.each([
    ["WEBLN_SEND_PAYMENT", "SPARK", "confirmation.payingAccount.paidFrom", "Spark"],
    ["REQUEST_PAYMENT", "ARKADE", "confirmation.payingAccount.paidFrom", "Arkade"],
    ["WEBLN_MAKE_INVOICE", "SPARK", "confirmation.payingAccount.receivedTo", "Spark"],
    ["CREATE_RGB_INVOICE", "RGB_L1", "confirmation.payingAccount.receivedTo", "RGB"],
    ["RGB_SIGN_PSBT", "RGB_LN", "confirmation.payingAccount.wallet", "Lightning node"],
  ])("%s from %s", (type, layer, label, value) => {
    expect(payingAccountRow(type, layer, t)).toEqual({ label, value });
  });

  it("shows nothing when the background named no account", () => {
    expect(payingAccountRow("WEBLN_SEND_PAYMENT", undefined, t)).toBeNull();
    expect(payingAccountRow("WEBLN_SEND_PAYMENT", "", t)).toBeNull();
  });
});

describe("site wallet choices", () => {
  it("accepts only accounts that can pay for sites", () => {
    for (const p of ["SPARK", "ARKADE", "RGB_LN", "RGB_L1"])
      expect(isSiteWalletProtocol(p)).toBe(true);
    for (const p of ["LIQUID", "BARK", "RGB", "", undefined])
      expect(isSiteWalletProtocol(p)).toBe(false);
  });

  it("lists configured site-capable accounts in fallback order", () => {
    const accounts = deriveWalletAccounts({
      protocols: {
        spark: "connected",
        arkade: "unconfigured",
        rgb: "connected",
        rgbL1: "connected",
        liquid: "connected",
      },
      rgbConfigured: true,
      rgbL1Configured: true,
      liquidConfigured: true,
      sparkEnabled: true,
      arkadeEnabled: false,
      accountNetworks: DEFAULT_ACCOUNT_NETWORKS,
    });

    expect(siteWalletOptions(accounts).map((o) => o.id)).toEqual(["SPARK", "RGB", "RGB_L1"]);
  });
});
