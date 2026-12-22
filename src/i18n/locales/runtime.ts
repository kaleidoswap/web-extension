/**
 * Runtime locale loading — the popup's path into ./<lang>.ts.
 *
 * `../resources.ts` eagerly imports all nine catalogs, which is what the
 * completeness tooling and tests need but not what the popup needs: it only
 * ever renders one language. Importing the eager module from the app put every
 * catalog in the initial bundle (~90 KB) and pushed popup.js over its size
 * budget. Here each non-English catalog is behind a dynamic import so the
 * bundler emits it as its own chunk, fetched only if the user selects it.
 *
 * English is bundled eagerly on purpose: it is the fallback language, so it
 * must be present synchronously at init or the first paint has no strings.
 */
import { en } from "./en";

import type { AppLanguage } from "../index";

export const enResources = { translation: en } as const;

/**
 * Explicit thunk map rather than a computed `import(\`./${lang}.ts\`)`: the
 * bundler can only split what it can see statically, and a template path would
 * either fail to resolve or pull every catalog back into one chunk.
 */
const LOADERS: Record<Exclude<AppLanguage, "en">, () => Promise<Record<string, unknown>>> = {
  es: () => import("./es").then((m) => m.es),
  fr: () => import("./fr").then((m) => m.fr),
  de: () => import("./de").then((m) => m.de),
  pt: () => import("./pt").then((m) => m.pt),
  ja: () => import("./ja").then((m) => m.ja),
  it: () => import("./it").then((m) => m.it),
  ko: () => import("./ko").then((m) => m.ko),
  zh: () => import("./zh").then((m) => m.zh),
};

const loaded = new Map<AppLanguage, Record<string, unknown>>();
const inFlight = new Map<AppLanguage, Promise<Record<string, unknown> | null>>();

/**
 * Fetch or reuse a language's catalog, or `null` for English (already bundled)
 * or an unknown language. Concurrent calls share one import, so a rapid
 * language switch can't kick off duplicate fetches.
 */
export function loadLocaleResource(language: AppLanguage): Promise<Record<string, unknown> | null> {
  if (language === "en") return Promise.resolve(null);
  const cached = loaded.get(language);
  if (cached) return Promise.resolve(cached);

  const existing = inFlight.get(language);
  if (existing) return existing;

  const loader = LOADERS[language as Exclude<AppLanguage, "en">];
  if (!loader) return Promise.resolve(null);

  const promise = loader()
    .then((catalog) => {
      loaded.set(language, catalog);
      return catalog;
    })
    .finally(() => {
      inFlight.delete(language);
    });

  inFlight.set(language, promise);
  return promise;
}

/** Whether a language's catalog has finished loading. */
export function isLocaleLoaded(language: AppLanguage): boolean {
  return language === "en" || loaded.has(language);
}
