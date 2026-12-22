import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ReceiveRows } from "@/components/deposit/DepositInvoiceGeneration";

/**
 * The address rows treat a Lightning invoice as if it were an address.
 *
 * An address is short enough to check by eye, so showing the first and last
 * eight characters is a real verification aid. An invoice runs to hundreds of
 * characters, and `lnbc1p4g…sqmh4h54` verifies nothing — it is noise wearing the
 * shape of information. What a sender actually checks about an invoice is the
 * amount it is bound to, so that is what the row leads with.
 */
const INVOICE =
  "lnbc100u1p3xyzabcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz" +
  "0123456789abcdefghijklmnopqrstuvwxyz0123456789sqmh4h54";
const ONCHAIN = "bc1p7mu9pnsnvd0u3c6cvcmnwk7jwm5pm2zr002arpsx5e298c96xz8q9x7qsl";

function render(
  addresses: { network: string; label: string; value: string; amountSats?: number }[],
) {
  return renderToStaticMarkup(
    createElement(ReceiveRows, {
      // The runtime shape is kaleido-ui's BtcUnifiedReceiveResult; the network
      // keys are a narrower union than this test needs to spell out.
      result: { qrValue: ONCHAIN, qrLabel: "Bitcoin URI", addresses } as never,
      copied: null,
      copyToClipboard: async () => undefined,
    }),
  );
}

describe("receive address rows", () => {
  it("leads a Lightning invoice with its amount, not a fragment of itself", () => {
    const markup = render([
      { network: "lightning", label: "Lightning Invoice", value: INVOICE, amountSats: 10_000 },
    ]);

    expect(markup).toContain("10,000 sats");
    // The head…tail preview is what an address gets. An invoice must not show
    // one: it reads as a checkable value while being nothing of the kind. The
    // preview would render the head space-chunked in fours, so that exact shape
    // is what must be absent — the raw value still appears in `data-address`,
    // which is what the row copies.
    expect(markup).toContain("Show invoice");
    expect(markup).not.toContain("lnbc 100u");
    expect(markup).toContain(`data-address="${INVOICE}"`);
  });

  it("says so when the invoice is open-ended rather than leaving the amount blank", () => {
    const markup = render([{ network: "lightning", label: "Lightning Invoice", value: INVOICE }]);

    expect(markup).toContain("any amount");
  });

  it("still opens a plain address in full, which is worth reading", () => {
    const markup = render([{ network: "onchain", label: "Bitcoin Address", value: ONCHAIN }]);

    // Chunked in fours and expanded, so it can be compared against a sender's
    // screen without a tap.
    expect(markup).toContain(ONCHAIN.slice(0, 4));
    expect(markup).not.toContain("Show invoice");
  });
});
