import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Arkade Intents pay flow, background side.
 *
 * The property under test is a fund-safety one: the address and amount to
 * fund never cross the popup boundary. Funding takes a quote id and reads the
 * derived lockup back out of the background's own pending map, so a popup that
 * lies about the address cannot redirect the lockup, and a quote the map no
 * longer holds fails closed instead of funding something unverified.
 */

const send = vi.fn();
const prepareLightningSend = vi.fn();
const notifyFunded = vi.fn();

const owner = { send };
let wallet = owner;
const venue = { prepareLightningSend, notifyFunded };
const getVenue = vi.fn((expected: typeof owner) => (expected === owner ? venue : null));

vi.mock("@kaleidoswap/wallet-engine/adapters/arkade", () => ({
  arkadeClientManager: { isInitialized: () => true, getWallet: () => wallet },
  arkadeIntentsClientManager: {
    getVenue,
    isInitialized: (expected: typeof owner) => expected === owner,
  },
}));

// A real BOLT11 is not needed: the decoder is stubbed, since what matters
// here is the funding bookkeeping, not bech32 parsing.
const decodeInvoice = vi.fn();
vi.mock("@getalby/lightning-tools", () => ({ decodeInvoice }));

const { quoteArkadeIntentsSend, fundArkadeIntentsSend, clearPendingArkadeIntentsQuotes } =
  await import("@/background/arkade-intents-send");

const nowSeconds = () => Math.floor(Date.now() / 1000);

function preparedQuote(overrides?: { validUntil?: number; address?: string }) {
  return {
    record: { id: "rfq-1" },
    summary: {
      fromAmountSats: 1005,
      toAmountSats: 1000,
      feeSats: 5,
      validUntil: overrides?.validUntil ?? nowSeconds() + 600,
      refundLocktime: nowSeconds() + 5400,
      solverPubkey: "aa".repeat(32),
    },
    address: overrides?.address ?? "ark1qderivedlockup",
    fundAmountSats: 1005,
  };
}

describe("arkade intents send", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wallet = owner;
    clearPendingArkadeIntentsQuotes();
    decodeInvoice.mockReturnValue({
      paymentHash: "bb".repeat(32),
      satoshi: 1000,
      timestamp: nowSeconds(),
      expiry: 3600,
    });
    prepareLightningSend.mockResolvedValue(preparedQuote());
    send.mockResolvedValue("funding-txid");
  });

  it("returns display data without leaking the funding target", async () => {
    const quote = await quoteArkadeIntentsSend(" lnbc10u1pexample ");

    expect(quote).toEqual({
      rfqId: "rfq-1",
      fundAmountSats: 1005,
      invoiceAmountSats: 1000,
      feeSats: 5,
      validUntil: expect.any(Number),
      refundLocktime: expect.any(Number),
      solverPubkey: "aa".repeat(32),
    });
    // The address the wallet must pay is deliberately absent.
    expect(Object.keys(quote)).not.toContain("address");
    // The invoice is trimmed before it reaches the venue.
    expect(prepareLightningSend).toHaveBeenCalledWith({
      invoice: expect.objectContaining({ raw: "lnbc10u1pexample", amountSats: 1000 }),
    });
  });

  it("funds the address the background derived, not one it was handed", async () => {
    await quoteArkadeIntentsSend("lnbc10u1pexample");
    const result = await fundArkadeIntentsSend("rfq-1");

    expect(send).toHaveBeenCalledWith({ address: "ark1qderivedlockup", amount: 1005 });
    expect(result).toEqual({ rfqId: "rfq-1", fundingTxid: "funding-txid", fundAmountSats: 1005 });
    expect(notifyFunded).toHaveBeenCalledWith("rfq-1", "funding-txid");
  });

  it("keeps the approved quote with the wallet that requested it", async () => {
    await quoteArkadeIntentsSend("lnbc10u1pexample");
    expect(getVenue).toHaveBeenCalledWith(owner);
    wallet = { send: vi.fn() };
    await expect(fundArkadeIntentsSend("rfq-1")).rejects.toThrow(/request a new quote/i);
    expect(wallet.send).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(notifyFunded).not.toHaveBeenCalled();
  });

  it("requires a venue for the connected wallet", async () => {
    wallet = { send: vi.fn() };
    await expect(quoteArkadeIntentsSend("lnbc10u1pexample")).rejects.toThrow(/wallet changed/i);
    expect(prepareLightningSend).not.toHaveBeenCalled();
  });

  it("refuses to fund an id it never quoted", async () => {
    await expect(fundArkadeIntentsSend("rfq-unknown")).rejects.toThrow(/request a new quote/i);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses to fund the same quote twice", async () => {
    await quoteArkadeIntentsSend("lnbc10u1pexample");
    await fundArkadeIntentsSend("rfq-1");
    // A second click (or a replayed message) must not mint a second lockup.
    await expect(fundArkadeIntentsSend("rfq-1")).rejects.toThrow(/no longer available/i);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("funds once when two calls overlap", async () => {
    let settle!: (txid: string) => void;
    send.mockReturnValueOnce(new Promise<string>((resolve) => (settle = resolve)));
    await quoteArkadeIntentsSend("lnbc10u1pexample");

    const first = fundArkadeIntentsSend("rfq-1");
    await expect(fundArkadeIntentsSend("rfq-1")).rejects.toThrow(/no longer available/i);
    settle("funding-txid");
    await expect(first).resolves.toMatchObject({ fundingTxid: "funding-txid" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not fund again after a send that failed", async () => {
    // The send may have broadcast before it threw; a retry must not mint a
    // second lockup on the same quote.
    send.mockRejectedValueOnce(new Error("response timeout"));
    await quoteArkadeIntentsSend("lnbc10u1pexample");

    await expect(fundArkadeIntentsSend("rfq-1")).rejects.toThrow("response timeout");
    await expect(fundArkadeIntentsSend("rfq-1")).rejects.toThrow(/request a new quote/i);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("refuses to fund a quote past its window", async () => {
    prepareLightningSend.mockResolvedValue(preparedQuote({ validUntil: nowSeconds() - 1 }));
    await quoteArkadeIntentsSend("lnbc10u1pexample");

    await expect(fundArkadeIntentsSend("rfq-1")).rejects.toThrow(/expired/i);
    expect(send).not.toHaveBeenCalled();
  });

  it("reports success when only the bookkeeping call fails", async () => {
    // The sats already moved; the reconcile pass reads the lockup's fate from
    // chain evidence, so a failed notifyFunded must not surface as a failed
    // payment.
    notifyFunded.mockRejectedValue(new Error("storage full"));
    await quoteArkadeIntentsSend("lnbc10u1pexample");

    await expect(fundArkadeIntentsSend("rfq-1")).resolves.toMatchObject({
      fundingTxid: "funding-txid",
    });
  });

  it("rejects an amountless or expired invoice before quoting", async () => {
    decodeInvoice.mockReturnValue({
      paymentHash: "bb".repeat(32),
      satoshi: 0,
      timestamp: nowSeconds(),
      expiry: 3600,
    });
    await expect(quoteArkadeIntentsSend("lnbc1pnoamount")).rejects.toThrow(/no amount/i);

    decodeInvoice.mockReturnValue({
      paymentHash: "bb".repeat(32),
      satoshi: 1000,
      timestamp: nowSeconds() - 7200,
      expiry: 3600,
    });
    await expect(quoteArkadeIntentsSend("lnbc1pexpired")).rejects.toThrow(/expired/i);

    decodeInvoice.mockReturnValue(null);
    await expect(quoteArkadeIntentsSend("not-an-invoice")).rejects.toThrow(/Lightning invoice/i);

    expect(prepareLightningSend).not.toHaveBeenCalled();
  });
});
