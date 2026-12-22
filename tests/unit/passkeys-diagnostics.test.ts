import { describe, expect, it } from "vitest";
import { formatPasskeyDiagnostic } from "@/lib/wallet/passkeys";

describe("passkey diagnostics", () => {
  it("preserves the DOMException name, message, and extension origin", () => {
    const error = new DOMException("The relying party ID is invalid", "SecurityError");

    expect(formatPasskeyDiagnostic(error, "chrome-extension://abcdefghijklmnop")).toBe(
      "SecurityError: The relying party ID is invalid (origin: chrome-extension://abcdefghijklmnop)",
    );
  });

  it("reports missing PRF output as an encrypted-unlock compatibility failure", () => {
    const error = new Error("This passkey does not support encrypted wallet unlock.");

    expect(formatPasskeyDiagnostic(error, "chrome-extension://abcdefghijklmnop")).toBe(
      "Error: This passkey does not support encrypted wallet unlock. (origin: chrome-extension://abcdefghijklmnop)",
    );
  });

  it("formats non-Error values without losing their content", () => {
    expect(formatPasskeyDiagnostic("cancelled", "chrome-extension://abcdefghijklmnop")).toBe(
      "UnknownError: cancelled (origin: chrome-extension://abcdefghijklmnop)",
    );
  });
});
