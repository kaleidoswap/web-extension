import { beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => { vi.resetModules(); });

describe("locale loading", () => {
  it("loads only the selected static catalog and retains it across switches", async () => {
    const { ensureStaticTranslations, areStaticTranslationsLoaded, translateStaticText } =
      await import("@/i18n/static/runtime");
    expect(areStaticTranslationsLoaded("en")).toBe(true);
    expect(areStaticTranslationsLoaded("it")).toBe(false);
    const first = ensureStaticTranslations("it");
    expect(ensureStaticTranslations("it")).toBe(first);
    await first;
    expect(translateStaticText("Settings", "it")).toBe("Impostazioni");
    expect(areStaticTranslationsLoaded("es")).toBe(false);
    await ensureStaticTranslations("es");
    expect(translateStaticText("Settings", "es")).toBe("Configuración");
    expect(translateStaticText("Settings", "it")).toBe("Impostazioni");
    expect(areStaticTranslationsLoaded("zh")).toBe(false);
  });

  it("returns the catalog on repeated resource requests, including concurrent requests", async () => {
    const { loadLocaleResource } = await import("@/i18n/locales/runtime");
    const first = loadLocaleResource("it");
    expect(loadLocaleResource("it")).toBe(first);
    const catalog = await first;
    expect(catalog).toBeTruthy();
    expect(await loadLocaleResource("it")).toBe(catalog);
  });

  it("prepares the stored language before startup and lets the last switch win", async () => {
    const { seedStorage } = await import("./setup");
    const { STORAGE_KEYS } = await import("@/lib/runtime/storage-keys");
    seedStorage({ [STORAGE_KEYS.LANGUAGE]: "it" });
    const { i18nReady, i18n, setI18nLanguage } = await import("@/i18n");
    const { areStaticTranslationsLoaded } = await import("@/i18n/static/runtime");
    await i18nReady;
    expect(i18n.language).toBe("it");
    expect(areStaticTranslationsLoaded("it")).toBe(true);
    expect(areStaticTranslationsLoaded("zh")).toBe(false);
    await Promise.all([setI18nLanguage("zh"), setI18nLanguage("en")]);
    expect(i18n.language).toBe("en");
  });

  it("translates background notifications using only the selected catalog", async () => {
    const { seedStorage } = await import("./setup");
    const { STORAGE_KEYS } = await import("@/lib/runtime/storage-keys");
    seedStorage({ [STORAGE_KEYS.LANGUAGE]: "it" });
    const { translateNotificationText } = await import("@/background/notification-i18n");
    const { areStaticTranslationsLoaded } = await import("@/i18n/static/runtime");
    expect(await translateNotificationText("Settings")).toBe("Impostazioni");
    expect(areStaticTranslationsLoaded("it")).toBe(true);
    expect(areStaticTranslationsLoaded("es")).toBe(false);
    expect(await translateNotificationText("Unknown {{name}}", { name: "test" })).toBe("Unknown test");
  });
});
