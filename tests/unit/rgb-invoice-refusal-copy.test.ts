import { describe, expect, it } from "vitest";
import { rgbInvoiceRefusalCopy } from "@/lib/transfers/transfer-error-copy";
import { classifyTransferError } from "@/lib/transfers/transfer-errors";

describe("rgbInvoiceRefusalCopy", () => {
  it("reads a full invoice on the recipient proxy as already paid", () => {
    expect(rgbInvoiceRefusalCopy(new Error("Invoice quota exceeded"))).toBe(
      "This invoice has already been paid. Ask the recipient for a new one.",
    );
    expect(rgbInvoiceRefusalCopy(new Error("InvoiceQuotaExceeded"))).toBe(
      "This invoice has already been paid. Ask the recipient for a new one.",
    );
  });

  it("reports an expired or unreserved invoice", () => {
    expect(rgbInvoiceRefusalCopy(new Error("Invoice expired"))).toBe(
      "This invoice has expired. Ask the recipient for a new one.",
    );
    expect(rgbInvoiceRefusalCopy(new Error("Invoice not reserved"))).toBe(
      "That recipient can't receive this asset. Check the address or invoice.",
    );
  });

  it("does not change how the send's outcome is classified", () => {
    for (const message of ["Invoice quota exceeded", "Invoice expired", "Invoice not reserved"]) {
      expect(classifyTransferError(new Error(message)).category).toBe("unknown");
    }
  });

  it("leaves other failures alone", () => {
    expect(rgbInvoiceRefusalCopy(new Error("Insufficient allocations"))).toBeNull();
    expect(rgbInvoiceRefusalCopy(new Error("fetch failed"))).toBeNull();
    expect(rgbInvoiceRefusalCopy(undefined)).toBeNull();
  });
});
