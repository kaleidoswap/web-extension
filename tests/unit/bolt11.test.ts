import { describe, expect, it } from "vitest";
import { bech32 } from "@scure/base";
import {
  getInvoiceAmountMsat,
  getInvoiceDescription,
  getInvoiceDescriptionHash,
} from "@/lib/transfers/bolt11";

// The real parser has no coverage through tests/unit/lnurl.test.ts — that file
// mocks this module. These build invoices word-by-word instead: BOLT-11 data is
// 7 timestamp words, then `tag | len_hi | len_lo | data…`, then 104 signature
// words. Signatures are not verified by the reader, so filler is fine.
function field(tag: number, words: number[]): number[] {
  return [tag, (words.length >> 5) & 31, words.length & 31, ...words];
}

function invoice(hrp: string, fields: number[][]): string {
  const words = [...Array(7).fill(0), ...fields.flat(), ...Array(104).fill(1)];
  return bech32.encode(hrp as `lnbc${string}`, words, 5000);
}

const bytes = (n: number, fill: number) => bech32.toWords(new Uint8Array(n).fill(fill));
const text = (s: string) => bech32.toWords(new TextEncoder().encode(s));

const PAYMENT_HASH = field(1, bytes(32, 0x11));
const PAYMENT_SECRET = field(16, bytes(32, 0x22));
const EXPIRY = field(24, [1, 2]);

describe("getInvoiceDescriptionHash", () => {
  it("extracts the `h` field past earlier tagged fields", () => {
    const pr = invoice("lnbc10n", [
      PAYMENT_HASH,
      PAYMENT_SECRET,
      EXPIRY,
      field(23, bytes(32, 0xab)),
    ]);
    expect(getInvoiceDescriptionHash(pr)).toBe("ab".repeat(32));
  });

  it("returns null when the invoice carries a plain description instead", () => {
    // Wallet of Satoshi's shape: `d`, no `h`.
    const pr = invoice("lnbc10n", [
      PAYMENT_HASH,
      PAYMENT_SECRET,
      EXPIRY,
      field(13, text("Pay to Wallet of Satoshi user: someone")),
    ]);
    expect(getInvoiceDescriptionHash(pr)).toBeNull();
  });

  it("accepts a `lightning:` prefix and uppercase input", () => {
    const pr = invoice("lnbc10n", [PAYMENT_HASH, field(23, bytes(32, 0xcd))]);
    expect(getInvoiceDescriptionHash(`lightning:${pr.toUpperCase()}`)).toBe("cd".repeat(32));
  });
});

describe("getInvoiceDescription", () => {
  it("decodes the `d` field as UTF-8", () => {
    const pr = invoice("lnbc10n", [
      PAYMENT_HASH,
      PAYMENT_SECRET,
      field(13, text("Pay to Wallet of Satoshi user: someone")),
    ]);
    expect(getInvoiceDescription(pr)).toBe("Pay to Wallet of Satoshi user: someone");
  });

  it("returns null when the invoice has no description", () => {
    const pr = invoice("lnbc10n", [PAYMENT_HASH, field(23, bytes(32, 0xab))]);
    expect(getInvoiceDescription(pr)).toBeNull();
  });
});

describe("getInvoiceAmountMsat", () => {
  it("reads the amount out of the HRP", () => {
    expect(getInvoiceAmountMsat(invoice("lnbc10n", [PAYMENT_HASH]))).toBe(1000);
    expect(getInvoiceAmountMsat(invoice("lnbc21u", [PAYMENT_HASH]))).toBe(2_100_000);
  });

  it("returns null for an amountless invoice", () => {
    expect(getInvoiceAmountMsat(invoice("lnbc", [PAYMENT_HASH]))).toBeNull();
  });
});
