import { describe, expect, it } from "vitest";

import {
  resolveLightningDepositProvider,
  resolveLightningWithdrawBalance,
  shouldShowLightningAddress,
} from "@/lib/transfers/external-lightning";

describe("external Lightning transfer routing", () => {
  it("exposes one Deposit provider named Lightning and routes the selected node only", () => {
    expect(
      resolveLightningDepositProvider({
        selectedNode: "rln",
        rlnConnected: true,
        nwcConnected: true,
        nwcCanCreateInvoice: true,
      }),
    ).toEqual({ label: "Lightning", route: "rln" });

    expect(
      resolveLightningDepositProvider({
        selectedNode: "nwc",
        rlnConnected: true,
        nwcConnected: true,
        nwcCanCreateInvoice: true,
      }),
    ).toEqual({ label: "Lightning", route: "nwc" });

    expect(
      resolveLightningDepositProvider({
        selectedNode: "lnd",
        rlnConnected: true,
        nwcConnected: true,
        nwcCanCreateInvoice: true,
      }),
    ).toEqual({ label: "Lightning", route: "nwc" });
  });

  it("routes Deposit to configuration when the selected node is unavailable", () => {
    expect(
      resolveLightningDepositProvider({
        selectedNode: null,
        rlnConnected: false,
        nwcConnected: false,
        nwcCanCreateInvoice: false,
      }),
    ).toEqual({ label: "Lightning", route: "configure" });
  });

  it("keeps the reusable Lightning Address rail on RLN and Spark receives, not NWC", () => {
    expect(
      shouldShowLightningAddress({
        isBitcoin: true,
        network: "lightning",
        externalRoute: "rln",
        account: "RGB",
      }),
    ).toBe(true);
    expect(
      shouldShowLightningAddress({
        isBitcoin: true,
        network: "lightning",
        externalRoute: "nwc",
        account: "RGB",
      }),
    ).toBe(false);
    expect(
      shouldShowLightningAddress({
        isBitcoin: true,
        network: "spark",
        externalRoute: "configure",
        account: "SPARK",
      }),
    ).toBe(true);
    expect(
      shouldShowLightningAddress({
        isBitcoin: true,
        network: "lightning",
        externalRoute: "nwc",
        account: "SPARK",
      }),
    ).toBe(true);
  });

  it("uses exactly one selected Withdraw balance even if stale data for both exists", () => {
    expect(
      resolveLightningWithdrawBalance({
        selectedNode: "rln",
        rlnSpendableSats: 22_222,
        nwcSpendableSats: 66_666,
      }),
    ).toBe(22_222);
    expect(
      resolveLightningWithdrawBalance({
        selectedNode: "nwc",
        rlnSpendableSats: 22_222,
        nwcSpendableSats: 66_666,
      }),
    ).toBe(66_666);
    expect(
      resolveLightningWithdrawBalance({
        selectedNode: "lnd",
        rlnSpendableSats: 22_222,
        nwcSpendableSats: 66_666,
      }),
    ).toBe(66_666);
    expect(
      resolveLightningWithdrawBalance({
        selectedNode: null,
        rlnSpendableSats: 22_222,
        nwcSpendableSats: 66_666,
      }),
    ).toBeUndefined();
  });
});
