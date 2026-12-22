/**
 * Language-completeness guard.
 *
 * ko/zh were selectable in Settings for months with ZERO translations —
 * react-i18next silently fell back to English, so nothing failed. This test
 * makes the failure loud: every language advertised in SUPPORTED_LANGUAGES
 * must mirror the full `en` key tree (i18next resources) and translate every
 * static DOM string.
 *
 * Translations now live in per-language files under src/i18n/locales/ and
 * src/i18n/static/, each typed against the English source, so a missing key
 * is already a compile error (`pnpm type-check`). This test is the runtime
 * backstop that also catches empty/whitespace values, which types can't.
 */
import { describe, expect, it } from "vitest";

import { SUPPORTED_LANGUAGES } from "@/i18n";
import { resources } from "@/i18n/resources";
import { STATIC_TRANSLATIONS } from "@/i18n/static-translations";

const NON_EN_LANGUAGES = SUPPORTED_LANGUAGES.filter((l) => l !== "en");

it.each([
  ["en", "This site can see the recipient's public key."],
  ["it", "Questo sito può vedere la chiave pubblica del destinatario."],
] as const)("identifies the site as the recipient of the public key in %s", (language, text) => {
  const requests = resources[language].translation.confirmation.requests;
  expect(requests.nostrNip04Encrypt.warning).toContain(text);
  expect(requests.nostrNip44Encrypt.warning).toContain(text);
});

/** Flatten a nested translation object into dotted key paths. */
function keyPaths(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return value !== null && typeof value === "object"
      ? keyPaths(value as Record<string, unknown>, path)
      : [path];
  });
}

describe("i18n completeness", () => {
  it("has a resources block for every advertised language", () => {
    for (const lang of SUPPORTED_LANGUAGES) {
      expect(resources, `SUPPORTED_LANGUAGES advertises "${lang}"`).toHaveProperty(lang);
    }
  });

  it.each(NON_EN_LANGUAGES)("%s mirrors the full en key tree", (lang) => {
    const enKeys = keyPaths(resources.en.translation as Record<string, unknown>).sort();
    const langKeys = keyPaths(
      (resources as Record<string, { translation: Record<string, unknown> }>)[lang].translation,
    ).sort();
    const missing = enKeys.filter((k) => !langKeys.includes(k));
    const extra = langKeys.filter((k) => !enKeys.includes(k));
    expect(missing, `keys missing from "${lang}"`).toEqual([]);
    expect(extra, `keys in "${lang}" not present in en`).toEqual([]);
  });

  it("does not ship empty resource values in any language", () => {
    for (const lang of SUPPORTED_LANGUAGES) {
      const block = (resources as Record<string, { translation: Record<string, unknown> }>)[lang]
        .translation;
      const empty = keyPaths(block).filter((path) => {
        const value = path
          .split(".")
          .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], block);
        return typeof value === "string" && value.trim() === "";
      });
      expect(empty, `empty values in "${lang}"`).toEqual([]);
    }
  });

  it.each(NON_EN_LANGUAGES)("%s translates every static DOM string", (lang) => {
    const missing = Object.entries(STATIC_TRANSLATIONS)
      .filter(([, translations]) => {
        const value = translations[lang as Exclude<(typeof SUPPORTED_LANGUAGES)[number], "en">];
        return value === undefined || value.trim() === "";
      })
      .map(([source]) => source);
    expect(missing, `static strings missing a "${lang}" translation`).toEqual([]);
  });
});
