import { describe, expect, it } from "vitest";
import { assertInvoiceMatchesSend } from "@/lib/transfers/rgb-invoice-binding";

const INVOICE = "rgb:asset/~/sbc:utxob:approved";
const decoder = (decoded: Record<string, unknown>) => ({
  decodeRgbInvoice: async () => decoded,
});
const approved = { recipientId: "sbc:utxob:approved", assetId: "rgb:asset", amount: 10 };

describe("assertInvoiceMatchesSend", () => {
  it("accepts an invoice that pays the approved recipient, asset and amount", async () => {
    await expect(
      assertInvoiceMatchesSend(
        decoder({
          recipient_id: "sbc:utxob:approved",
          asset_id: "rgb:asset",
          assignment: { type: "Fungible", value: 10 },
          transport_endpoints: ["rpcs://proxy.example/json-rpc"],
        }),
        INVOICE,
        approved,
      ),
    ).resolves.toEqual({
      recipientId: "sbc:utxob:approved",
      transportEndpoints: ["rpcs://proxy.example/json-rpc"],
    });
  });

  it("returns the decoded recipient when the invoice itself is the approved recipient", async () => {
    await expect(
      assertInvoiceMatchesSend(decoder({ recipient_id: "sbc:utxob:attacker" }), INVOICE, {
        ...approved,
        recipientId: INVOICE,
      }),
    ).resolves.toEqual({ recipientId: "sbc:utxob:attacker", transportEndpoints: [] });
  });

  it("refuses an invoice that names no recipient", async () => {
    await expect(
      assertInvoiceMatchesSend(decoder({ asset_id: "rgb:asset" }), INVOICE, approved),
    ).rejects.toThrow(/no recipient/);
  });

  it("refuses an invoice that pays another recipient", async () => {
    await expect(
      assertInvoiceMatchesSend(decoder({ recipient_id: "sbc:utxob:other" }), INVOICE, approved),
    ).rejects.toThrow(/different recipient/);
  });

  it("refuses an invoice for another asset or amount", async () => {
    await expect(
      assertInvoiceMatchesSend(
        decoder({ recipient_id: "sbc:utxob:approved", asset_id: "rgb:other" }),
        INVOICE,
        approved,
      ),
    ).rejects.toThrow(/different asset/);
    await expect(
      assertInvoiceMatchesSend(
        decoder({
          recipient_id: "sbc:utxob:approved",
          assignment: { type: "Fungible", value: 99 },
        }),
        INVOICE,
        approved,
      ),
    ).rejects.toThrow(/different amount/);
  });

  it("refuses an invoice it cannot decode", async () => {
    await expect(
      assertInvoiceMatchesSend(
        {
          decodeRgbInvoice: async () => {
            throw new Error("bad");
          },
        },
        INVOICE,
        approved,
      ),
    ).rejects.toThrow(/Invalid RGB invoice/);
  });
});
