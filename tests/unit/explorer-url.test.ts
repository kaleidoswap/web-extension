import { describe, expect, it } from "vitest";
import { explorerTxUrl } from "@/lib/explorer";

const txid = "ab".repeat(32);

describe("explorerTxUrl", () => {
  it("maps Bitcoin networks to their mempool explorer", () => {
    expect(explorerTxUrl("RGB-L1", "mainnet", txid)).toBe(`https://mempool.space/tx/${txid}`);
    expect(explorerTxUrl("L1", "signet", txid)).toBe(`https://mempool.space/signet/tx/${txid}`);
    expect(explorerTxUrl("RGB-L1", "mutinynet", txid)).toBe(`https://mutinynet.com/tx/${txid}`);
  });

  it("maps Liquid networks to Blockstream", () => {
    expect(explorerTxUrl("Liquid", "mainnet", txid)).toBe(
      `https://blockstream.info/liquid/tx/${txid}`,
    );
    expect(explorerTxUrl("Liquid", "testnet", txid)).toBe(
      `https://blockstream.info/liquidtestnet/tx/${txid}`,
    );
  });

  it("returns null for regtest, non-chain layers and malformed ids", () => {
    expect(explorerTxUrl("L1", "regtest", txid)).toBeNull();
    expect(explorerTxUrl("LN", "mainnet", txid)).toBeNull();
    expect(explorerTxUrl("RGB-L1", "mainnet", "not-a-txid")).toBeNull();
    expect(explorerTxUrl("RGB-L1", undefined, txid)).toBeNull();
  });
});
