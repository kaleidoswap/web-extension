import { describe, expect, it } from "vitest";

import { swapUnavailable } from "@/components/swap/swap-availability";

const answered = {
  hasAccounts: true,
  makerFailed: false,
  flashnetFailed: false,
  loadFailed: false,
};

describe("swapUnavailable", () => {
  it("blames the provider that failed, not the accounts", () => {
    expect(swapUnavailable({ ...answered, flashnetFailed: true })).toEqual({
      reason: "unreachable",
      providers: ["Flashnet"],
    });
    expect(
      swapUnavailable({ ...answered, makerFailed: true, flashnetFailed: true, loadFailed: true }),
    ).toEqual({ reason: "unreachable", providers: ["KaleidoSwap", "Flashnet"] });
  });

  it("asks for an account first: retrying a provider cannot help without one", () => {
    expect(swapUnavailable({ ...answered, hasAccounts: false, makerFailed: true })).toEqual({
      reason: "no-accounts",
    });
  });

  it("tells a failed load from an answer with no routes", () => {
    expect(swapUnavailable({ ...answered, loadFailed: true })).toEqual({ reason: "load-failed" });
    expect(swapUnavailable(answered)).toEqual({ reason: "no-routes" });
  });
});
