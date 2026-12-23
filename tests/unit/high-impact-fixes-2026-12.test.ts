import { describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  assertNoUnresolvedOutcome,
  attachTransferVerdict,
} from "@/background/transfer-verdict";
import {
  formatQuoteToAmount,
  isNativeBtcAsset,
  parseInputToApiAmount,
  validateSwapStringDetailed,
  type SwapPairAsset,
  type SwapQuoteView,
} from "@/components/swap/swap-model";
import { readChainBtcLbtcTerms } from "@/components/swap/btc-lightning-model";
import { rgbLockFromCreate } from "@/background/maker-v2";
import { redactSensitive } from "@/lib/redaction";
import { safeEndpoint } from "@/lib/rgb-l1-diagnostics";

const HASH = "a".repeat(64);

describe("high-impact fixes 2026-12", () => {
  describe("#318 — asset identity vs BTC ticker spoofing", () => {
    it("does not treat an RGB token with ticker BTC as native BTC", () => {
      const fakeRgbBtc: SwapPairAsset = {
        ticker: "BTC",
        name: "Fake RGB BTC",
        precision: 2,
        asset_id: "rgb:fakeBtcContractId123",
        protocol_ids: { RGB: "rgb:fakeBtcContractId123" },
      };

      expect(isNativeBtcAsset(fakeRgbBtc)).toBe(false);
      // Should use token precision (2), NOT BTC sat/msat scaling
      expect(parseInputToApiAmount("12.34", fakeRgbBtc, "BTC")).toBe(1234);

      const quote: SwapQuoteView = {
        rfq_id: "rfq-1",
        timestamp: 1_700_000_000,
        expires_at: 1_700_000_120,
        from_asset: { asset_id: "rgb:usdt", ticker: "USDT", amount: 100, precision: 2 },
        to_asset: {
          ticker: "BTC",
          asset_id: "rgb:fakeBtcContractId123",
          amount: 1234,
          precision: 2,
        },
        fee: { final_fee: 0, fee_asset_precision: 2 },
        price: 1,
      };
      expect(formatQuoteToAmount(quote, "sats")).toBe("12.34");
    });

    it("rejects arbitrary colon-containing IDs and BTC->RGB ticker downgrades in swapstring", () => {
      const evilColon = `100000/btc/250/evil:notrgb/3600/${HASH}`;
      expect(validateSwapStringDetailed(evilColon, 100000, "btc", 250, "USDT", HASH).ok).toBe(false);

      const rgbAsBtc = `100000/rgb:GXMKeVdS-EtQapkU/250/rgb:abc123/3600/${HASH}`;
      expect(validateSwapStringDetailed(rgbAsBtc, 100000, "BTC", 250, "rgb:abc123", HASH).ok).toBe(
        false,
      );
    });

    it("rejects non-numeric suffixes in swapstring amounts (#317/#259)", () => {
      const badFrom = `100000abc/btc/250/rgb:abc/3600/${HASH}`;
      expect(validateSwapStringDetailed(badFrom, 100000, "btc", 250, "rgb:abc", HASH).ok).toBe(
        false,
      );
      const badTo = `100000/btc/250xyz/rgb:abc/3600/${HASH}`;
      expect(validateSwapStringDetailed(badTo, 100000, "btc", 250, "rgb:abc", HASH).ok).toBe(
        false,
      );
    });
  });

  describe("#317 — maker response validation", () => {
    it("rejects negative or >=100% maker fees in chain terms", () => {
      const negFee = readChainBtcLbtcTerms({
        chain: {
          BTC: {
            "L-BTC": {
              rate: 1,
              limits: { minimal: 10_000, maximal: 1_000_000 },
              fees: { percentage: -100, minerFees: 500 },
            },
          },
        },
      } as never);
      expect(negFee).toBeNull();
    });

    it("rejects non-finite or negative RGB lockupFee so payout floor cannot become NaN", () => {
      expect(() =>
        rgbLockFromCreate({
          created: {
            onchainAmount: 100,
            rgb: {
              assetId: "rgb:usdt",
              amount: 100,
              recipientId: "rcpt",
              blinding: "12345",
              htlcSat: 1000,
              minConfirmations: 1,
            },
          },
          contractId: "rgb:usdt",
          amountSats: 10_000,
          pair: { rate: 0.01, percentageFee: 0.5, lockupFee: Number.NaN },
        }),
      ).toThrow(/invalid RGB lockup fee/i);
    });
  });

  describe("#319 — log and diagnostics redaction", () => {
    it("redacts WebSocket relay credentials and Spark/Liquid addresses", () => {
      expect(redactSensitive("wss://user:secretpass@relay.example.com/ws?token=abc")).toBe(
        "wss://relay.example.com/ws",
      );
      expect(
        redactSensitive("addr spark1pgss9y5q2f8w3z4x5c6v7b8n9m0a1s2d3f4g5h6j7k8l9"),
      ).toBe("addr spark1…<REDACTED>");
      expect(
        redactSensitive("liquid lq1qq2xvpcvfup5j8zscjq05u2wxxjcyewk7979f3mmz5l7uw5pqmx6xf5xy50hsn6vhkm5euwt72x878eq6zxx2z58hd7zrsg9qn"),
      ).toBe("liquid lq1…<REDACTED>");
    });

    it("strips credentials from scheme-less RPC endpoints in safeEndpoint", () => {
      expect(safeEndpoint("rpcuser:supersecret@127.0.0.1:8332")).not.toContain("supersecret");
      expect(safeEndpoint("https://user:pass@esplora.example.com/api?key=123")).toBe(
        "https://esplora.example.com/api",
      );
    });
  });

  describe("#323 — unresolved-send hold persistence, scoping, and fail-closed", () => {
    it("persists holds in storage.local scoped by network and fails closed on storage read error", async () => {
      const localStore: Record<string, unknown> = {
        [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "abcdef1234567890",
        [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mainnet" } },
      };
      const getMock = vi.fn(async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of list) {
          if (k in localStore) out[k] = localStore[k];
        }
        return out;
      });
      const setMock = vi.fn(async (items: Record<string, unknown>) => {
        Object.assign(localStore, items);
      });
      const removeMock = vi.fn(async (key: string) => {
        delete localStore[key];
      });
      (globalThis as unknown as { chrome: unknown }).chrome = {
        storage: {
          local: { get: getMock, set: setMock, remove: removeMock },
        },
      };

      const mainnetAdapter = {
        protocolName: "RGB_L1",
        network: "mainnet",
        listTransfers: vi.fn(async () => [{ status: "WaitingCounterparty" }]),
      };
      await attachTransferVerdict(mainnetAdapter, new Error("network timeout"), "rgb:usdt");

      // Hold is persisted in storage.local (not session) under a network-scoped key
      const holdKeys = Object.keys(localStore).filter((k) => k.startsWith("unresolved_send:"));
      expect(holdKeys.length).toBe(1);
      expect(holdKeys[0]).toContain("mainnet");

      // A clean signet history must NOT clear the mainnet hold
      const signetAdapter = {
        protocolName: "RGB_L1",
        network: "signet",
        listTransfers: vi.fn(async () => []),
      };
      await expect(assertNoUnresolvedOutcome(signetAdapter, "rgb:usdt")).resolves.toBeUndefined();
      expect(localStore[holdKeys[0]!]).toBeDefined();

      // Mainnet send stays blocked while transfer is still non-terminal
      await expect(assertNoUnresolvedOutcome(mainnetAdapter, "rgb:usdt")).rejects.toThrow(
        /unresolved outcome/i,
      );

      // Storage read error fails CLOSED when listTransfers cannot prove not-submitted
      getMock.mockRejectedValueOnce(new Error("storage unavailable"));
      getMock.mockRejectedValueOnce(new Error("storage unavailable"));
      const opaqueAdapter = {
        protocolName: "RGB_L1",
        network: "mainnet",
        listTransfers: vi.fn(async () => {
          throw new Error("indexer offline");
        }),
      };
      await expect(assertNoUnresolvedOutcome(opaqueAdapter, "rgb:usdt")).rejects.toThrow(
        /unresolved outcome/i,
      );
    });
  });
});
