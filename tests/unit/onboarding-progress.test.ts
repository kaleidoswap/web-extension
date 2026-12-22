import { describe, expect, it } from "vitest";

import { getOnboardingProgress } from "@/components/onboarding/onboarding-progress";

describe("getOnboardingProgress", () => {
  it("numbers every create-wallet header in route order", () => {
    expect(
      (["password", "backup", "passkey", "accounts"] as const).map((step) =>
        getOnboardingProgress("create", step),
      ),
    ).toEqual([
      { count: 4, index: 0 },
      { count: 4, index: 1 },
      { count: 4, index: 2 },
      { count: 4, index: 3 },
    ]);
  });

  it("puts accounts second after a passkey wallet, created or restored", () => {
    expect(getOnboardingProgress("create", "accounts", true)).toEqual({ count: 2, index: 1 });
    expect(getOnboardingProgress("import", "accounts", true)).toEqual({ count: 2, index: 1 });
  });

  it("numbers every import-wallet header while omitting create-only screens", () => {
    expect(
      (["import", "password", "passkey", "accounts"] as const).map((step) =>
        getOnboardingProgress("import", step),
      ),
    ).toEqual([
      { count: 4, index: 0 },
      { count: 4, index: 1 },
      { count: 4, index: 2 },
      { count: 4, index: 3 },
    ]);
  });
});
