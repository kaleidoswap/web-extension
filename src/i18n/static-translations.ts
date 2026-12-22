// Assembles the per-language files in ./static into the English-keyed map the
// DOM localizer consumes. Edit translations in ./static/<lang>.ts, not here.
import type { AppLanguage } from "./index";
import { STATIC_KEYS } from "./static/keys";
import { es } from "./static/es";
import { fr } from "./static/fr";
import { de } from "./static/de";
import { pt } from "./static/pt";
import { ja } from "./static/ja";
import { it } from "./static/it";
import { ko } from "./static/ko";
import { zh } from "./static/zh";

type StaticTranslationMap = Record<string, Partial<Record<Exclude<AppLanguage, "en">, string>>>;

const LANG_MAPS = {
  es,
  fr,
  de,
  pt,
  ja,
  it,
  ko,
  zh,
} as const;

export const STATIC_TRANSLATIONS: StaticTranslationMap = Object.fromEntries(
  STATIC_KEYS.map((key) => [
    key,
    Object.fromEntries(
      (Object.keys(LANG_MAPS) as Array<keyof typeof LANG_MAPS>).map((lang) => [
        lang,
        LANG_MAPS[lang][key],
      ]),
    ),
  ]),
);

/**
 * Translate static DOM text. Returns the original English text when the
 * language is English or no translation exists for the string.
 */
export function translateStaticText(text: string, language: AppLanguage): string {
  if (language === "en") return text;
  return STATIC_TRANSLATIONS[text]?.[language] ?? text;
}
