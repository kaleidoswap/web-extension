import { describe, expect, it } from "vitest";

import { defaultAccountChoice } from "@/components/onboarding/account-choice";
import { isOptionalAccountEnabled } from "@/lib/wallet/networks";

describe("onboarding account choice", () => {
  it("starts a new wallet with Lightning only and a restored one with everything", () => {
    expect(defaultAccountChoice(false)).toEqual({ spark: true, arkade: false, liquid: false });
    expect(defaultAccountChoice(true)).toEqual({ spark: true, arkade: true, liquid: true });
  });

  it("keeps wallets created before the choice existed connecting Spark and Arkade", () => {
    expect(isOptionalAccountEnabled(undefined)).toBe(true);
    expect(isOptionalAccountEnabled({ connected: false })).toBe(true);
    expect(isOptionalAccountEnabled({ enabled: true })).toBe(true);
    expect(isOptionalAccountEnabled({ enabled: false, connected: true })).toBe(false);
  });
});
