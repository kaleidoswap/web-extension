import { describe, expect, it } from "vitest";

import {
  resolveDepositAddressLabel,
  resolveReceiveQrValue,
  shouldUseStaticReceivePanel,
} from "@/components/deposit/receive-ui-helpers";

describe("deposit receive UI helpers", () => {
  it("labels Spark receives as reusable addresses until an amount is set", () => {
    expect(
      resolveDepositAddressLabel({
        network: "spark",
        arkSubMode: "ark",
        amount: "",
      }),
    ).toBe("Spark Address");

    expect(
      resolveDepositAddressLabel({
        network: "spark",
        arkSubMode: "ark",
        amount: "2500",
      }),
    ).toBe("Spark Invoice");
  });

  it("labels Arkade static and boarding receives without implying regeneration", () => {
    expect(
      resolveDepositAddressLabel({
        network: "arkade",
        arkSubMode: "ark",
        amount: "",
      }),
    ).toBe("Arkade Address");

    expect(
      resolveDepositAddressLabel({
        network: "arkade",
        arkSubMode: "boarding",
        amount: "",
      }),
    ).toBe("Boarding Address");
  });

  it("uses the local static receive panel only for Spark and Arkade", () => {
    expect(shouldUseStaticReceivePanel("spark")).toBe(true);
    expect(shouldUseStaticReceivePanel("arkade")).toBe(true);
    expect(shouldUseStaticReceivePanel("lightning")).toBe(false);
    expect(shouldUseStaticReceivePanel("onchain")).toBe(false);
  });

  describe("receive QR value", () => {
    const BIP21 = "bitcoin:bc1qexample?lightning=lnbc250u1pinvoice";
    const result = (invoice: string) =>
      ({
        qrValue: BIP21,
        qrLabel: "Bitcoin URI",
        addresses: [
          { network: "onchain", label: "Bitcoin Address", value: "bc1qexample" },
          { network: "lightning", label: "Lightning Invoice", value: invoice },
        ],
      }) as never;

    it("keeps the picked Lightning rail when the invoice is re-issued for an amount", () => {
      // Amountless invoice first, then a new one once 25,000 sats is typed:
      // the QR must follow the new invoice, not fall back to the Bitcoin URI.
      expect(resolveReceiveQrValue(result("lnbc1pamountless"), "lightning", false)).toBe(
        "lnbc1pamountless",
      );
      expect(resolveReceiveQrValue(result("lnbc250u1pinvoice"), "lightning", false)).toBe(
        "lnbc250u1pinvoice",
      );
    });

    it("stays on the unified URI after a destination pick", () => {
      expect(resolveReceiveQrValue(result("lnbc250u1pinvoice"), "lightning", true)).toBe(BIP21);
    });

    it("falls back to the unified URI when the rail is missing from the result", () => {
      expect(resolveReceiveQrValue(result("lnbc1p"), "spark", false)).toBe(BIP21);
    });
  });
});
