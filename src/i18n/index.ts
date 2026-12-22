import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { enResources, loadLocaleResource } from "./locales/runtime";
import { ensureStaticTranslations } from "./static/runtime";

export const SUPPORTED_LANGUAGES = ["en", "es", "fr", "de", "pt", "ja", "it", "ko", "zh"] as const;
export type AppLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const LANGUAGE_OPTIONS: ReadonlyArray<{ value: AppLanguage; labelKey: string }> = [
  { value: "en", labelKey: "language.english" },
  { value: "es", labelKey: "language.spanish" },
  { value: "fr", labelKey: "language.french" },
  { value: "de", labelKey: "language.german" },
  { value: "pt", labelKey: "language.portuguese" },
  { value: "ja", labelKey: "language.japanese" },
  { value: "it", labelKey: "language.italian" },
  { value: "ko", labelKey: "language.korean" },
  { value: "zh", labelKey: "language.chinese" },
];

export const DEFAULT_LANGUAGE: AppLanguage = "en";

export function normalizeLanguage(value: unknown): AppLanguage {
  if (typeof value !== "string") return DEFAULT_LANGUAGE;
  const lower = value.toLowerCase();
  const base = lower.split("-")[0];
  return SUPPORTED_LANGUAGES.includes(base as AppLanguage)
    ? (base as AppLanguage)
    : DEFAULT_LANGUAGE;
}

function getBrowserLanguage(): AppLanguage {
  if (typeof navigator === "undefined") return DEFAULT_LANGUAGE;
  return normalizeLanguage(navigator.language);
}

i18n.use(initReactI18next).init({
  // English only at init — it is the fallback, so it must be present
  // synchronously or the first paint has no strings. Every other catalog is a
  // lazy chunk pulled in by `applyLanguage` below; bundling all nine here put
  // ~90 KB of translations in popup.js and broke its size budget.
  resources: { en: enResources },
  lng: getBrowserLanguage(),
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: SUPPORTED_LANGUAGES,
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
  returnEmptyString: false,
});

/**
 * Register a language's catalog (if it isn't English or already loaded) and
 * switch to it. Loading before `changeLanguage` matters: switching first would
 * render one frame of fallback English before the catalog arrives.
 */
let languageRequest = 0;

async function applyLanguage(language: AppLanguage): Promise<void> {
  const request = ++languageRequest;
  const [catalog] = await Promise.all([
    loadLocaleResource(language),
    ensureStaticTranslations(language),
  ]);
  if (catalog && !i18n.hasResourceBundle(language, "translation")) {
    i18n.addResourceBundle(language, "translation", catalog, true, true);
  }
  if (request === languageRequest) await i18n.changeLanguage(language);
}

export async function hydrateStoredLanguage(): Promise<AppLanguage> {
  const request = languageRequest;
  const result = await chromeStorage.get<Record<string, unknown>>(STORAGE_KEYS.LANGUAGE);
  if (request !== languageRequest) return getCurrentLanguage();
  const language = normalizeLanguage(result[STORAGE_KEYS.LANGUAGE] ?? i18n.language);
  await applyLanguage(language);
  return language;
}

export function getCurrentLanguage(): AppLanguage {
  return normalizeLanguage(i18n.language);
}

export async function setI18nLanguage(language: AppLanguage): Promise<void> {
  await applyLanguage(language);
}

/** Follows a language saved by another open view. A removed value keeps the current language. */
export function onStoredLanguageChanged(
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
): void {
  if (areaName !== "local") return;
  const next = changes[STORAGE_KEYS.LANGUAGE]?.newValue;
  if (typeof next !== "string") return;
  void applyLanguage(normalizeLanguage(next));
}

if (typeof chrome !== "undefined")
  chrome.storage?.onChanged?.addListener?.(onStoredLanguageChanged);

// Entrypoints await this before mounting, so the first paint uses the saved language.
export const i18nReady = hydrateStoredLanguage().catch(async () => {
  await applyLanguage(DEFAULT_LANGUAGE);
  return DEFAULT_LANGUAGE;
});

export { i18n };
