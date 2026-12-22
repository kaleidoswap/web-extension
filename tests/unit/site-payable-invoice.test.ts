import { afterEach, describe, expect, it } from "vitest";
import type { ProtocolManager } from "@kaleidoswap/wallet-engine";

import { assertSitePayableInvoice } from "@/background/webln-messages";
import {
  resetSiteWalletRestoreForTests,
  trackSiteWalletRestore,
  waitForSiteWallet,
} from "@/background/site-wallet-restore";
import { bolt11InvoiceNetwork } from "@/lib/transfers/invoice-decode";
import { makeBolt11 } from "../helpers/bolt11-fixture";

const NETWORKS: Record<string, string> = {
  SPARK: "mainnet",
  ARKADE: "mainnet",
  RGB_LN: "mainnet",
  RGB_L1: "mutinynet",
};

/** A manager whose active account can be switched, as an unlock's restore does. */
function managerOn(protocol: string, network = NETWORKS[protocol] ?? "mainnet") {
  const state = { active: protocol, network };
  const manager = {
    getActiveProtocol: () => state.active,
    getActiveAdapter: () => ({
      isConnected: () => true,
      getConnectionInfo: async () => ({ network: state.network }),
    }),
  } as unknown as ProtocolManager;
  return { manager, state };
}

afterEach(() => resetSiteWalletRestoreForTests());

describe("assertSitePayableInvoice", () => {
  it("refuses site-initiated Lightning payments from an Arkade account", async () => {
    await expect(
      assertSitePayableInvoice(managerOn("ARKADE").manager, makeBolt11({ amount: "1u" })),
    ).rejects.toThrow(/Arkade account/);
  });

  it("returns the validated principal of a Lightning invoice", async () => {
    await expect(
      assertSitePayableInvoice(managerOn("SPARK").manager, makeBolt11({ amount: "1u" })),
    ).resolves.toEqual({ amountMsat: 100_000 });
  });

  it("refuses a Lightning invoice when the wallet used by sites cannot pay Lightning", async () => {
    await expect(
      assertSitePayableInvoice(managerOn("RGB_L1").manager, makeBolt11({ amount: "1u" })),
    ).rejects.toMatchObject({
      code: "METHOD_NOT_SUPPORTED",
      message: expect.stringMatching(/RGB on-chain\) cannot pay Lightning invoices/),
    });
  });

  it("names both networks and the paying account on a network mismatch", async () => {
    await expect(
      assertSitePayableInvoice(managerOn("SPARK", "regtest").manager, makeBolt11({ amount: "1u" })),
    ).rejects.toMatchObject({
      code: "INVALID_PARAMS",
      message: expect.stringMatching(
        /invoice is for mainnet, but the wallet used by sites \(Spark\) is on regtest/,
      ),
    });
  });

  it("waits for an unlock to restore the wallet used by sites before checking", async () => {
    // RGB on-chain connected first; the user's Spark choice is restored later.
    const { manager, state } = managerOn("RGB_L1");
    let finishRestore!: () => void;
    trackSiteWalletRestore(
      new Promise<void>((resolve) => {
        finishRestore = () => {
          state.active = "SPARK";
          state.network = "mainnet";
          resolve();
        };
      }),
    );
    const check = assertSitePayableInvoice(manager, makeBolt11({ amount: "1u" }));
    finishRestore();
    await expect(check).resolves.toEqual({ amountMsat: 100_000 });
  });
});

describe("waitForSiteWallet", () => {
  it("returns at once when no unlock is restoring accounts", async () => {
    await expect(waitForSiteWallet(1)).resolves.toBeUndefined();
  });

  it("fails rather than pay from another account when the restore takes too long", async () => {
    trackSiteWalletRestore(new Promise<void>(() => {}));
    await expect(waitForSiteWallet(5)).rejects.toMatchObject({ code: "CONNECTION_TIMED_OUT" });
  });

  it("stops waiting once a failed connect phase has settled", async () => {
    trackSiteWalletRestore(Promise.reject(new Error("connect failed")));
    await expect(waitForSiteWallet(50)).resolves.toBeUndefined();
  });
});

describe("bolt11InvoiceNetwork", () => {
  it.each([
    ["lnbc1u1pxyz", "mainnet"],
    ["lightning:LNBC1U1PXYZ", "mainnet"],
    ["lntbs1u1pxyz", "signet"],
    ["lntb1u1pxyz", "testnet"],
    ["lnbcrt1u1pxyz", "regtest"],
    ["lno1qqqxyz", undefined],
    ["lnurl1dp68xyz", undefined],
  ])("%s → %s", (invoice, network) => {
    expect(bolt11InvoiceNetwork(invoice)).toBe(network);
  });
});
