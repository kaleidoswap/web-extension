/**
 * Runtime static-DOM translations — the popup's path into ./<lang>.ts.
 *
 * `../static-translations.ts` eagerly imports all eight non-English maps and
 * builds a key×language cross-product at module init. The tooling and
 * completeness tests want exactly that, but for the popup it meant ~180 KB of
 * translation tables in the initial bundle (each per-language file repeats every
 * English key), which is what pushed popup.js over its size budget.
 *
 * Here the maps load behind dynamic imports into a module-level cache.
 * `translateStaticText` stays synchronous — the DOM localizer calls it from a
 * MutationObserver, which cannot await — and returns the original English text
 * until the cache is warm. Callers warm it with `ensureStaticTranslations(language)`
 * before their first pass.
 */
import type { AppLanguage } from "../index";

type StaticLanguage = Exclude<AppLanguage, "en">;
type StaticMap = Partial<Record<string, string>>;

/**
 * Explicit thunk map rather than a computed `import(\`./${lang}.ts\`)`: the
 * bundler can only split what it can see statically.
 */
const LOADERS: Record<StaticLanguage, () => Promise<StaticMap>> = {
  es: () => import("./es").then((m) => m.es),
  fr: () => import("./fr").then((m) => m.fr),
  de: () => import("./de").then((m) => m.de),
  pt: () => import("./pt").then((m) => m.pt),
  ja: () => import("./ja").then((m) => m.ja),
  it: () => import("./it").then((m) => m.it),
  ko: () => import("./ko").then((m) => m.ko),
  zh: () => import("./zh").then((m) => m.zh),
};

const cache = new Map<StaticLanguage, StaticMap>();
const inFlight = new Map<StaticLanguage, Promise<void>>();

/** Load only the requested language, retaining previously used maps for DOM switches. */
export function ensureStaticTranslations(language: AppLanguage): Promise<void> {
  if (language === "en" || cache.has(language)) return Promise.resolve();
  const pending = inFlight.get(language);
  if (pending) return pending;
  const promise = LOADERS[language]()
    .then((catalog) => {
      cache.set(language, catalog);
    })
    .finally(() => {
      inFlight.delete(language);
    });
  inFlight.set(language, promise);
  return promise;
}

export function areStaticTranslationsLoaded(language: AppLanguage): boolean {
  return language === "en" || cache.has(language);
}

/**
 * Translate static DOM text. Returns the original English text when the language
 * is English, the cache is not yet warm, or no translation exists.
 */
export function translateStaticText(text: string, language: AppLanguage): string {
  if (language === "en") return text;
  return cache.get(language as StaticLanguage)?.[text] ?? text;
}
