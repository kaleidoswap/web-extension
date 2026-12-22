/**
 * The on-chain rail is served by three accounts, and each named it differently:
 * "Bitcoin (L1)" from Spark's onboarding address, "BTC Address" from the RGB
 * node, "Bitcoin Address" from RGB_L1. Only the last is a static-translation
 * key, so the other two rendered in English no matter which language was
 * selected — and a user comparing two receive screens saw two names for the
 * same thing.
 */
import { describe, expect, it } from "vitest";

import { BITCOIN_ADDRESS_LABEL } from "@/lib/transfers/deposit-execution";
import { STATIC_KEYS } from "@/i18n/static/keys";

describe("receive address labels", () => {
  it("the on-chain label is translatable", () => {
    // A label absent from STATIC_KEYS is invisible to the DOM localizer and
    // ships as English in every locale.
    expect(STATIC_KEYS).toContain(BITCOIN_ADDRESS_LABEL);
  });

  it("every literal receive label is translatable", async () => {
    // The DOM localizer swaps whole text nodes against STATIC_KEYS, so a label
    // absent from it ships as English in all eight locales. "Bitcoin (L1)" and
    // "Lightning Invoice → Arkade" were both missing, which is how two
    // receive rows stayed English no matter what language was selected.
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("../../src/lib/transfers/deposit-execution.ts", import.meta.url), "utf8"),
    );

    const literals = [...source.matchAll(/\blabel:\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(literals.length).toBeGreaterThan(0);

    const missing = [...new Set(literals)].filter((label) => !(STATIC_KEYS as readonly string[]).includes(label));
    expect(missing, "receive labels missing from STATIC_KEYS").toEqual([]);
  });

  it("no branch reintroduces a second name for the on-chain rail", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("../../src/lib/transfers/deposit-execution.ts", import.meta.url), "utf8"),
    );

    // The retired spellings. `BITCOIN_ADDRESS_LABEL` is the only permitted way
    // to label an on-chain receive row, so neither should reappear as a literal
    // outside the doc comment explaining why they were removed.
    const codeOnly = source.replace(/\/\*\*[\s\S]*?\*\//g, "");
    expect(codeOnly).not.toContain('"Bitcoin (L1)"');
    expect(codeOnly).not.toContain('"BTC Address"');
  });
});
