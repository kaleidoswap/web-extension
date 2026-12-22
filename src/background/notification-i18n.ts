import { ensureStaticTranslations, translateStaticText } from "@/i18n/static/runtime";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { AppLanguage } from "@/i18n";

// Duplicated from src/i18n/index.ts rather than imported: that module runs
// `i18n.use(initReactI18next).init(...)` as a side effect at import time,
// which would pull react-i18next (and its React dependency) into the
// service-worker bundle for the sake of one tiny language-normalizing
// function.
const SUPPORTED_LANGUAGES = ["en", "es", "fr", "de", "pt", "ja", "it", "ko", "zh"] as const;

function normalizeLanguage(value: unknown): AppLanguage {
  if (typeof value !== "string") return "en";
  const base = value.toLowerCase().split("-")[0];
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(base) ? (base as AppLanguage) : "en";
}

/**
 * Translate a chrome.notifications title/message for the user's stored
 * language preference. OS notifications render outside the extension's own
 * DOM, so the usual DOM-localizer (which walks document.body for text
 * matching STATIC_KEYS) can never reach them — this looks the string up
 * directly against the same STATIC_KEYS dictionary instead.
 *
 * `template` must be an exact STATIC_KEYS entry. `{{name}}` placeholders in
 * it are substituted from `vars` after translation.
 */
export async function translateNotificationText(
  template: string,
  vars?: Record<string, string | number>,
): Promise<string> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.LANGUAGE);
  const language = normalizeLanguage(stored[STORAGE_KEYS.LANGUAGE]);
  await ensureStaticTranslations(language);
  let text = translateStaticText(template, language);
  for (const [key, value] of Object.entries(vars ?? {})) {
    text = text.replaceAll(`{{${key}}}`, String(value));
  }
  return text;
}
