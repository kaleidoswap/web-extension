import { describe, expect, it } from "vitest";

import { inferRgbRecipientType } from "@/lib/transfers/rgb-recipient";

describe("inferRgbRecipientType", () => {
  it("preserves an explicit invoice recipient type", () => {
    expect(inferRgbRecipientType("sbc:wvout:encoded", "Custom")).toBe("Custom");
  });

  it("infers witness recipients from canonical wvout ids", () => {
    expect(inferRgbRecipientType("sbc:wvout:encoded")).toBe("Witness");
  });

  it("infers blinded recipients from canonical utxob ids", () => {
    expect(inferRgbRecipientType("utxob:encoded")).toBe("Blinded");
  });

  it("leaves unknown recipient encodings unspecified", () => {
    expect(inferRgbRecipientType("rgb:unknown")).toBeUndefined();
  });
});
