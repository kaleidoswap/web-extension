import { describe, expect, it } from "vitest";

import { classifyArkadeIntentsQuoteError } from "@/hooks/use-arkade-intents-route";

describe("classifyArkadeIntentsQuoteError", () => {
  it.each([
    ["solver refused: amount_out_of_range", "amount_out_of_range"],
    ["solver refused: exposure_cap", "amount_out_of_range"],
    ["This invoice has no amount — Intents cannot quote it", "no_amount"],
    ["This invoice has expired", "invoice_expired"],
    ["solver refused: invoice_expired", "invoice_expired"],
    // Everything else is the solver being unable to serve, not the user's input.
    ["solver lockup address does not match local derivation — refusing to fund", "unavailable"],
    // A halted maker is a pause the user can wait out, not a broken solver.
    ["solver refused: pricing_unavailable", "solver_paused"],
    ["no solver reply within 20000ms", "unavailable"],
    ["Arkade Intents is disabled — enable it in Arkade settings", "unavailable"],
  ])("%s -> %s", (message, issue) => {
    expect(classifyArkadeIntentsQuoteError(new Error(message))).toBe(issue);
  });

  it("classifies a non-Error rejection", () => {
    expect(classifyArkadeIntentsQuoteError("solver refused: amount_out_of_range")).toBe(
      "amount_out_of_range",
    );
  });
});
