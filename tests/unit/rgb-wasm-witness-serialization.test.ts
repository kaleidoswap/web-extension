import { RgbLibWasmAdapter } from "@kaleidoswap/wallet-engine/adapters/wdk";
import { describe, expect, it, vi } from "vitest";

const INVOICE = "rgb:~/~/sbc:wvout:recipient";

describe("RGB-L1 witness recipient serialization", () => {
  it("passes the witness sat amount to rgb-lib as a u64 number, with the invoice's key", async () => {
    const sendBegin = vi.fn().mockResolvedValue({ psbt: "unsigned-psbt" });
    // Test-only access to the adapter's connection internals avoids network setup.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const adapter = new RgbLibWasmAdapter() as unknown as Record<string, any>;
    adapter.connected = true;
    adapter.online = {};
    adapter.transportEndpoints = ["rpcs://proxy-v1.example/json-rpc"];
    adapter.wasmModule = {
      Invoice: class {
        invoiceData() {
          return {
            recipientId: "sbc:wvout:recipient",
            transportEndpoints: ["rpcs://proxy-v1.example/json-rpc"],
            publicKey: "aa".repeat(32),
            encryption: "Required",
            expirationTimestamp: BigInt(Math.floor(Date.now() / 1000) + 86_400),
          };
        }
      },
    };
    adapter.account = {
      sendBegin,
      signPsbt: vi.fn().mockResolvedValue("signed-psbt"),
      sendEnd: vi.fn().mockResolvedValue({ txid: "txid" }),
    };
    adapter.refreshBalances = vi.fn().mockResolvedValue(undefined);
    adapter.flushState = vi.fn().mockResolvedValue(undefined);

    await adapter.sendAsset({
      token: "asset-id",
      recipient: "sbc:wvout:recipient",
      invoice: INVOICE,
      amount: 40,
      witnessData: { amountSat: 1_200 },
    });

    const recipient = sendBegin.mock.calls[0]?.[1]["asset-id"][0];
    expect(recipient.recipientId).toBe("sbc:wvout:recipient");
    expect(recipient.publicKey).toBe("aa".repeat(32));
    expect(recipient.witnessData).toEqual({ amountSat: 1_200, blinding: null });
  });
});
