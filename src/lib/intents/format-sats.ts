import i18next from "i18next";

/**
 * Format a sat amount with the UI language's digit grouping (it → 10.100,
 * en → 10,100). Falls back to the runtime default when the tag is unknown.
 */
export function formatSatsNumber(value: number, language?: string): string {
  const n = Math.trunc(Number.isFinite(value) ? value : 0);
  try {
    return n.toLocaleString(language || undefined);
  } catch {
    return n.toLocaleString();
  }
}

/** {@link formatSatsNumber} in the language i18next is currently rendering. */
export function formatSats(value: number): string {
  return formatSatsNumber(value, i18next.language);
}

/** Dates/times in the UI language (used next to sat amounts in Intents UI). */
export function formatDateTime(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  try {
    return d.toLocaleString(i18next.language || undefined);
  } catch {
    return d.toLocaleString();
  }
}
