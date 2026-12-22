/**
 * The deposit screen collapsed the user's account pick into a `"RGB" | "SPARK"`
 * value, so any account outside that union silently became RGB. With Spark
 * serving the on-chain rail and Arkade serving Lightning, that produced the
 * worst possible failure: an address for an account the user did not choose.
 *
 * Three separate places did the collapse — `resolveBtcReceiveProtocol`,
 * `resolveDepositWalletChoice`, and the deposit screen's own selection handler.
 * These cover the first two; the third is exercised through the shared method
 * options it now reads from.
 */
import { describe, expect, it } from "vitest";

import { resolveDepositWalletChoice } from "@/lib/transfers/deposit-execution";
import { resolveBtcReceiveProtocol, type RouteResolverAccounts } from "@/lib/transfers/route-resolver";

const allOnline: RouteResolverAccounts = {
  RGB: true,
  RGB_L1: true,
  SPARK: true,
  ARKADE: true,
  BARK: false,
  LIQUID: true,
};

describe("deposit account routing", () => {
  describe("resolveBtcReceiveProtocol honours the chosen account", () => {
    it("keeps Spark for the on-chain rail instead of falling back to RGB", () => {
      expect(
        resolveBtcReceiveProtocol({
          network: "onchain",
          walletChoice: "SPARK",
          accounts: allOnline,
        }),
      ).toBe("SPARK");
    });

    it("keeps Arkade for the Lightning rail", () => {
      expect(
        resolveBtcReceiveProtocol({
          network: "lightning",
          walletChoice: "ARKADE",
          accounts: allOnline,
        }),
      ).toBe("ARKADE");
    });

    it("keeps the node-less account for the on-chain rail", () => {
      expect(
        resolveBtcReceiveProtocol({
          network: "onchain",
          walletChoice: "RGB_L1",
          accounts: allOnline,
        }),
      ).toBe("RGB_L1");
    });

    it("serves a Bitcoin address from the node-less account when no node is connected", () => {
      // The community report: with no LN node, the receive screen showed four
      // L2 addresses and no Bitcoin address, because the only on-chain address
      // came from the RGB_LN node.
      expect(
        resolveBtcReceiveProtocol({
          network: "onchain",
          walletChoice: "RGB",
          accounts: { ...allOnline, RGB: false },
        }),
      ).toBe("RGB_L1");
    });

    it("prefers the node-less account over Spark for on-chain, since it converts nothing", () => {
      expect(
        resolveBtcReceiveProtocol({
          network: "onchain",
          walletChoice: "RGB",
          accounts: { RGB: false, RGB_L1: true, SPARK: true, ARKADE: true, BARK: false, LIQUID: true },
        }),
      ).toBe("RGB_L1");
    });

    it("does not route Lightning to the node-less account, which has none", () => {
      expect(
        resolveBtcReceiveProtocol({
          network: "lightning",
          walletChoice: "RGB",
          accounts: { ...allOnline, RGB: false },
        }),
      ).toBe("SPARK");
    });

    it("falls back when the chosen account is offline", () => {
      expect(
        resolveBtcReceiveProtocol({
          network: "lightning",
          walletChoice: "ARKADE",
          accounts: { ...allOnline, ARKADE: false },
        }),
      ).toBe("RGB");
    });

    it("still lets an explicit rail beat a stale account choice", () => {
      // The original "Arkade chip but Spark invoice in QR" bug — a leftover
      // walletChoice must not override the rail the user just picked.
      expect(
        resolveBtcReceiveProtocol({
          network: "arkade",
          walletChoice: "SPARK",
          accounts: allOnline,
        }),
      ).toBe("ARKADE");
    });

    it("keeps the previous RGB/Spark behaviour unchanged", () => {
      expect(
        resolveBtcReceiveProtocol({
          network: "lightning",
          walletChoice: "SPARK",
          accounts: allOnline,
        }),
      ).toBe("SPARK");
      expect(
        resolveBtcReceiveProtocol({
          network: "lightning",
          walletChoice: "RGB",
          accounts: allOnline,
        }),
      ).toBe("RGB");
      expect(
        resolveBtcReceiveProtocol({
          network: "onchain",
          walletChoice: "SPARK",
          accounts: { ...allOnline, SPARK: false },
        }),
      ).toBe("RGB");
    });
  });

  describe("resolveDepositWalletChoice", () => {
    it("keeps Arkade when connected", () => {
      expect(
        resolveDepositWalletChoice({
          preferredWalletChoice: "ARKADE",
          accounts: allOnline,
        }),
      ).toBe("ARKADE");
    });

    it("falls back to Spark when the preferred account is offline", () => {
      expect(
        resolveDepositWalletChoice({
          preferredWalletChoice: "ARKADE",
          accounts: { ...allOnline, ARKADE: false, RGB: false },
        }),
      ).toBe("SPARK");
    });

    it("preserves the original RGB/Spark outcomes", () => {
      expect(
        resolveDepositWalletChoice({ preferredWalletChoice: "RGB", accounts: allOnline }),
      ).toBe("RGB");
      expect(
        resolveDepositWalletChoice({ preferredWalletChoice: "SPARK", accounts: allOnline }),
      ).toBe("SPARK");
      expect(
        resolveDepositWalletChoice({
          preferredWalletChoice: "SPARK",
          accounts: { ...allOnline, SPARK: false },
        }),
      ).toBe("RGB");
      expect(
        resolveDepositWalletChoice({
          preferredWalletChoice: "RGB",
          accounts: { ...allOnline, RGB: false },
        }),
      ).toBe("SPARK");
    });
  });
});
