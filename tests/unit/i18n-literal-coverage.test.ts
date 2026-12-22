/**
 * Ratchet for untranslated user-facing text.
 *
 * `i18n-completeness.test.ts` guards that each language mirrors the `en` key
 * tree. That says nothing about how much of the UI those keys actually cover —
 * and the answer is: about a third. The rest is literals rendered straight to
 * the DOM, which the localizer can only translate if they appear verbatim in
 * `STATIC_KEYS`.
 *
 * This test does not demand the gap be closed. It demands it not grow: every
 * file's count may fall, never rise, and a file absent from the baseline must
 * stay clean. Translating a screen is then a normal part of touching it, and
 * the baseline shrinks with it.
 *
 * To update after translating: lower the numbers here, or delete the entry when
 * a file reaches zero. Never raise one.
 *
 * There is deliberately no assertion that the baseline match the tree exactly.
 * Pinning the total punished improvement rather than regression — translating a
 * string, deleting a screen, or rebasing onto a dev that added files all moved
 * the count and turned this suite red until someone hand-edited the number,
 * which is how an unrelated branch ends up blocked. The per-file check is the
 * ratchet and carries no headroom of its own: a file over its entry fails, and a
 * file absent from the baseline must be clean. The accepted cost is that an
 * entry left high after an improvement allows a later regression back up to it.
 */
import { describe, expect, it } from "vitest";

import { STATIC_KEYS } from "@/i18n/static/keys";

import baseline from "./i18n-coverage-baseline.json";
import { scanUntranslated } from "./i18n-literal-coverage";

const current = scanUntranslated(STATIC_KEYS);
const currentTotal = Object.values(current).reduce((sum, count) => sum + count, 0);

describe("untranslated literal coverage", () => {
  it("no file gets worse", () => {
    const regressions = Object.entries(current)
      .filter(([file, count]) => count > (baseline.files[file as keyof typeof baseline.files] ?? 0))
      .map(([file, count]) => {
        const was = baseline.files[file as keyof typeof baseline.files] ?? 0;
        return `${file}: ${was} → ${count}`;
      });

    expect(
      regressions,
      "new user-facing text that the localizer cannot reach.\n" +
        "Add each string to src/i18n/static/keys.ts and its translation to the eight locale files.",
    ).toEqual([]);
  });

  it("the total only falls", () => {
    expect(
      currentTotal,
      `untranslated literals rose from ${baseline.total} to ${currentTotal}`,
    ).toBeLessThanOrEqual(baseline.total);
  });
});
