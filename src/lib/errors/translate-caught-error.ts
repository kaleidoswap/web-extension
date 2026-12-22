import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { normalizeLanguage } from "@/i18n";
import { translateStaticText } from "@/i18n/static/runtime";
import { DYNAMIC_ERROR_ENTRIES } from "./dynamic-error-catalog";

/** Minimal shape of react-i18next's `t` — avoids importing its generic TFunction type. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

function extractMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string" && err) return err;
  return fallback;
}

/**
 * Translate a caught error for display, in place of the common
 * `err instanceof Error ? err.message : fallback` / `getErrorMessage(err, fallback)`
 * pattern. Tries, in order:
 *  1. An exact match against STATIC_KEYS (the ~85 static thrown messages
 *     registered there — most protocol/lib errors).
 *  2. A template match against DYNAMIC_ERROR_ENTRIES (messages with an
 *     interpolated value — amounts, URLs, status codes, …).
 *  3. The raw message unchanged (backend/SDK text we don't own, or a thrown
 *     message not yet cataloged — same fallback behavior as before this
 *     existed, never worse).
 *
 * NOT safe to import from background/service-worker code — pulls
 * react-i18next (and React) into whatever bundle imports it.
 */
export function translateCaughtError(
  err: unknown,
  t: Translate,
  language: ReturnType<typeof normalizeLanguage>,
  fallback = "An unexpected error occurred",
): string {
  const message = extractMessage(err, fallback);
  if (!message) return fallback;

  const staticTranslated = translateStaticText(message, language);
  if (staticTranslated !== message) return staticTranslated;

  for (const entry of DYNAMIC_ERROR_ENTRIES) {
    const match = entry.regex.exec(message);
    if (!match) continue;
    const vars: Record<string, string> = {};
    entry.varNames.forEach((name, i) => {
      vars[name] = match[i + 1];
    });
    return t(entry.key, vars);
  }

  return message;
}

/**
 * Hook form: `const translateError = useTranslateCaughtError();` then
 * `setError(translateError(err, "fallback"))` — a drop-in replacement for
 * `getErrorMessage(err, fallback)` in components/hooks that also translates
 * known messages.
 */
export function useTranslateCaughtError(): (err: unknown, fallback?: string) => string {
  const { t, i18n } = useTranslation();
  const language = normalizeLanguage(i18n.language);
  return useCallback(
    (err: unknown, fallback?: string) =>
      translateCaughtError(err, t, language, fallback ?? "An unexpected error occurred"),
    [t, language],
  );
}
