import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ProtocolManager } from "@kaleidoswap/wallet-engine";

const confirmations = vi.hoisted(() => ({ showDappConfirmation: vi.fn() }));
vi.mock("@/background/confirmations", () => confirmations);

import { handleWeblnMessage } from "@/background/webln-messages";
import type { WebappHandlerContext } from "@/background/webapp-handler-types";
import { makeBolt11 } from "../helpers/bolt11-fixture";

function context(invoice: string, protocol = "BARK") {
  const createInvoice = vi.fn().mockResolvedValue({ invoice, paymentHash: "" });
  const protocolManager = {
    getActiveProtocol: () => protocol,
    createInvoice,
  } as unknown as ProtocolManager;
  return {
    createInvoice,
    ctx: {
      type: "WEBLN_MAKE_INVOICE",
      params: { amount: 1000 },
      origin: "https://example.com",
      domain: "example.com",
      protocolManager,
      runWithAuthority: async <T>(work: () => T) => work(),
      showUserConfirmation: confirmations.showDappConfirmation,
    } as unknown as WebappHandlerContext,
  };
}

describe("webln.makeInvoice", () => {
  beforeEach(() => {
    confirmations.showDappConfirmation.mockReset().mockResolvedValue(true);
  });

  it("asks before the wallet creates the invoice", async () => {
    const invoice = makeBolt11({ amount: "10u" });
    const { ctx, createInvoice } = context(invoice);
    confirmations.showDappConfirmation.mockImplementation(async () => {
      expect(createInvoice).not.toHaveBeenCalled();
      return true;
    });
    await expect(handleWeblnMessage(ctx)).resolves.toEqual({ paymentRequest: invoice });
    expect(confirmations.showDappConfirmation).toHaveBeenCalledOnce();
    expect(confirmations.showDappConfirmation.mock.calls[0][0].params).not.toHaveProperty(
      "paymentRequest",
    );
    expect(createInvoice).toHaveBeenCalledOnce();
  });

  it("creates no invoice when the user declines", async () => {
    const { ctx, createInvoice } = context(makeBolt11({ amount: "10u" }));
    confirmations.showDappConfirmation.mockResolvedValue(false);
    await expect(handleWeblnMessage(ctx)).rejects.toThrow(/cancelled/);
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it("never returns an address the wallet produced instead of a BOLT11", async () => {
    const { ctx } = context("tark1qexampleaddress");
    await expect(handleWeblnMessage(ctx)).rejects.toMatchObject({
      code: "METHOD_NOT_SUPPORTED",
    });
  });

  it("fails before prompting when the active wallet has no Lightning", async () => {
    const { ctx, createInvoice } = context(makeBolt11({ amount: "10u" }), "LIQUID");
    await expect(handleWeblnMessage(ctx)).rejects.toMatchObject({
      code: "METHOD_NOT_SUPPORTED",
    });
    expect(confirmations.showDappConfirmation).not.toHaveBeenCalled();
    expect(createInvoice).not.toHaveBeenCalled();
  });
});
