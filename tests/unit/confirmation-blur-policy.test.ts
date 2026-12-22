import { describe, expect, it } from "vitest";
import { NATIVE_PROMPT_BLUR_GRACE_MS, ignoresBlur } from "@/confirmation-popup/blur-policy";

describe("confirmation popup blur policy", () => {
  it("ignores blur while a native prompt is open", () => {
    expect(ignoresBlur(true, undefined, 1_000)).toBe(true);
  });

  it("ignores the focus return right after a native prompt closes", () => {
    expect(ignoresBlur(false, 10_000, 10_000 + NATIVE_PROMPT_BLUR_GRACE_MS - 1)).toBe(true);
  });

  it("acts on blur once the grace has passed or without a native prompt", () => {
    expect(ignoresBlur(false, 10_000, 10_000 + NATIVE_PROMPT_BLUR_GRACE_MS)).toBe(false);
    expect(ignoresBlur(false, undefined, 10_000)).toBe(false);
  });
});
