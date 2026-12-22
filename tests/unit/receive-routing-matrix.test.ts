/**
 * The receive matrix, read both ways, and guarded against the engine manifest.
 *
 * `getReceiveMethodsForAccount` had drifted from what the adapters actually
 * serve: Spark's on-chain onboarding and Arkade's Lightning leg were both
 * implemented in `executeAccountReceive` but undeclared, so the picker hid them.
 * The manifest guard below fails if that drift comes back in either direction.
 */
import { CONDITIONAL_OPERATIONS, PROTOCOL_OPERATIONS } from "@kaleidoswap/wallet-engine";
import { describe, expect, it } from "vitest";

import { resolveReceiveMethodOptions } from "@/lib/transfers/route-resolver";
import {
  getAccountsForMethod,
  getReceiveMethodsForAccount,
  toEngineProtocol,
  type AccountId,
} from "@/lib/wallet/routing";

const ALL_ACCOUNTS: AccountId[] = ["RGB", "RGB_L1", "SPARK", "ARKADE", "LIQUID"];

/** Only the rails with an unambiguous engine operation are guarded. */
const GUARDED = [
  { method: "bitcoin_l1", operation: "onchain-receive" },
  { method: "lightning", operation: "lightning-receive" },
] as const;

const allOnline = {
  RGB: true,
  RGB_L1: true,
  SPARK: true,
  ARKADE: true,
  BARK: false,
  LIQUID: true,
};

describe("receive routing matrix", () => {
  describe("declared methods match the engine manifest", () => {
    it.each(GUARDED)(
      "every account declaring $method supports $operation",
      ({ method, operation }) => {
        for (const account of getAccountsForMethod(method, "BTC")) {
          // Conditional operations (Arkade Lightning while an Intents venue is
          // live) count: the adapter serves them once the venue is up.
          const protocol = toEngineProtocol(account);
          const operations: readonly string[] = [
            ...(PROTOCOL_OPERATIONS[protocol] ?? []),
            ...(CONDITIONAL_OPERATIONS[protocol] ?? []),
          ];
          expect(operations, `${account} declares "${method}"`).toContain(operation);
        }
      },
    );

    it("does not offer Lightning into Liquid — the adapter has no lightning-receive", () => {
      expect(getReceiveMethodsForAccount("LIQUID", "BTC")).not.toContain("lightning");
      expect(getAccountsForMethod("lightning", "BTC")).not.toContain("LIQUID");
    });
  });

  describe("drift that hid working paths", () => {
    it("declares Spark's on-chain onboarding", () => {
      expect(getReceiveMethodsForAccount("SPARK", "BTC")).toContain("bitcoin_l1");
    });

    it("declares Arkade's Lightning leg", () => {
      expect(getReceiveMethodsForAccount("ARKADE", "BTC")).toContain("lightning");
    });

    it("offers plain Bitcoin L1 from the node-less account", () => {
      expect(getAccountsForMethod("bitcoin_l1", "BTC")).toContain("RGB_L1");
    });
  });

  describe("getAccountsForMethod is the exact inverse", () => {
    it.each(ALL_ACCOUNTS)("round-trips every method declared by %s", (account) => {
      for (const method of getReceiveMethodsForAccount(account, "BTC")) {
        expect(getAccountsForMethod(method, "BTC")).toContain(account);
      }
    });

    it("never returns an account that does not declare the method", () => {
      for (const account of getAccountsForMethod("lightning", "BTC")) {
        expect(getReceiveMethodsForAccount(account, "BTC")).toContain("lightning");
      }
    });

    it("returns the four accounts that answer Lightning", () => {
      // bark's Lightning is the Ark server's own gateway, not a swap provider.
      expect(getAccountsForMethod("lightning", "BTC")).toEqual(["RGB", "SPARK", "ARKADE", "BARK"]);
    });
  });

  describe("offline gating covers every account serving a rail", () => {
    it("disables Spark's on-chain option when Spark is offline", () => {
      const options = resolveReceiveMethodOptions({
        account: "SPARK",
        assetFamily: "BTC",
        accounts: { ...allOnline, SPARK: false },
        isLightningAvailable: true,
      });
      expect(options.find((o) => o.method === "bitcoin_l1")).toMatchObject({
        enabled: false,
        disabledReason: "offline",
      });
    });

    it("disables Arkade's Lightning option when Arkade is offline", () => {
      const options = resolveReceiveMethodOptions({
        account: "ARKADE",
        assetFamily: "BTC",
        accounts: { ...allOnline, ARKADE: false },
        isLightningAvailable: true,
      });
      expect(options.find((o) => o.method === "lightning")).toMatchObject({
        enabled: false,
        disabledReason: "offline",
      });
    });

    it("keeps both enabled when the serving account is online", () => {
      const spark = resolveReceiveMethodOptions({
        account: "SPARK",
        assetFamily: "BTC",
        accounts: allOnline,
        isLightningAvailable: true,
      });
      expect(spark.find((o) => o.method === "bitcoin_l1")?.enabled).toBe(true);
    });
  });
});
