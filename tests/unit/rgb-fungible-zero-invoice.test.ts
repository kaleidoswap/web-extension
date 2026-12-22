import { describe, expect, it } from "vitest";

import { normalizeRgbAssignment } from "@/lib/transfers/rgb-invoice-amount";
import {
  buildWithdrawExecutionPlan,
  normalizeWithdrawDecodedRgbInvoice,
} from "@/lib/transfers/withdraw-execution";
import { validatePayload } from "@/protocols/types/messages-schema";

// rgb-lib writes an unconstrained invoice as either `Assignment::Any` or
// `Assignment::Fungible(0)` (kaleidoswap/webrgb#4). The second used to reach
// SEND_ASSET as `assignment.value: 0` next to the entered amount.

const ASSET = "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd";

function planFor(assignment: unknown, enteredAssetAmountRaw: number) {
  return buildWithdrawExecutionPlan({
    addressType: "rgb",
    destination: "rgb:~/~/aa/bc:utxob:example?assignment_name=assetOwner",
    selectedAssetId: ASSET,
    enteredBtcAmountSats: 0,
    enteredAssetAmountRaw,
    feeRate: 2,
    route: { account: "RGB_L1", protocol: "RGB_L1" } as never,
    decodedRgbInvoice: normalizeWithdrawDecodedRgbInvoice({
      recipient_id: "utxob:example",
      assignment,
      transport_endpoints: ["rpcs://proxy.example/json-rpc"],
    }),
    witnessAmountSat: 0,
    donation: false,
  });
}

describe("fungible-zero RGB invoices", () => {
  it.each([
    [
      { type: "Fungible", value: 0 },
      { type: "Any", value: 0 },
    ],
    [{ Fungible: 0 }, { type: "Any", value: 0 }],
    [{ type: "Fungible" }, { type: "Any", value: 0 }],
    [
      { type: "Fungible", value: 7 },
      { type: "Fungible", value: 7 },
    ],
    [{ Fungible: 7 }, { type: "Fungible", value: 7 }],
    [
      { type: "Any", value: 0 },
      { type: "Any", value: 0 },
    ],
    ["Any", { type: "Any", value: 0 }],
    [null, undefined],
  ])("normalizes %j to %j", (input, expected) => {
    expect(normalizeRgbAssignment(input as never)).toEqual(expected);
  });

  it("sends the entered amount and a payload SEND_ASSET accepts", () => {
    const plan = planFor({ type: "Fungible", value: 0 }, 250);
    expect(plan.kind).toBe("rgb");
    const request = (plan as { request: Record<string, unknown> }).request;
    expect(request).toMatchObject({
      assetId: ASSET,
      amount: 250,
      assignment: { type: "Fungible", value: 250 },
    });
    expect(() => validatePayload("SEND_ASSET", request)).not.toThrow();
  });

  it("keeps an invoice's own amount over the entered one", () => {
    const plan = planFor({ type: "Fungible", value: 40 }, 250);
    expect((plan as { request: Record<string, unknown> }).request).toMatchObject({
      amount: 40,
      assignment: { type: "Fungible", value: 40 },
    });
  });

  it("refuses to plan a send with no amount at all", () => {
    expect(() => planFor({ type: "Fungible", value: 0 }, 0)).toThrow(/Amount is required/);
  });

  it("names the failed rule in payload rejections", () => {
    expect(() =>
      validatePayload("SEND_ASSET", {
        assetId: ASSET,
        amount: 5,
        recipientId: "utxob:example",
        assignment: { type: "Fungible", value: 0 },
      }),
    ).toThrow(/assignment\.value: Too small: expected number to be >0/);
  });
});
