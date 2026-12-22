import { beforeAll, describe, expect, it } from "vitest";
import { normalizeLanguage, DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from "@/i18n";
import { localizeTextValueForTest } from "@/i18n/dom-localizer";
import { translateStaticText } from "@/i18n/static-translations";
import { ensureStaticTranslations } from "@/i18n/static/runtime";

describe("i18n", () => {
  describe("normalizeLanguage", () => {
    it("returns supported languages unchanged", () => {
      expect(normalizeLanguage("en")).toBe("en");
      expect(normalizeLanguage("es")).toBe("es");
      expect(normalizeLanguage("fr")).toBe("fr");
      expect(normalizeLanguage("de")).toBe("de");
      expect(normalizeLanguage("pt")).toBe("pt");
      expect(normalizeLanguage("ja")).toBe("ja");
      expect(normalizeLanguage("it")).toBe("it");
      expect(normalizeLanguage("ko")).toBe("ko");
      expect(normalizeLanguage("zh")).toBe("zh");
    });

    it("extracts language code from locale string", () => {
      expect(normalizeLanguage("en-US")).toBe("en");
      expect(normalizeLanguage("en-GB")).toBe("en");
      expect(normalizeLanguage("it-IT")).toBe("it");
      expect(normalizeLanguage("zh-CN")).toBe("zh");
      expect(normalizeLanguage("ko-KR")).toBe("ko");
    });

    it("handles case insensitive input", () => {
      expect(normalizeLanguage("EN")).toBe("en");
      expect(normalizeLanguage("IT")).toBe("it");
      expect(normalizeLanguage("En-Us")).toBe("en");
    });

    it("returns default language for unsupported languages", () => {
      expect(normalizeLanguage("ru")).toBe(DEFAULT_LANGUAGE);
      expect(normalizeLanguage("ar")).toBe(DEFAULT_LANGUAGE);
      expect(normalizeLanguage("invalid")).toBe(DEFAULT_LANGUAGE);
      expect(normalizeLanguage("xyz")).toBe(DEFAULT_LANGUAGE);
    });

    it("returns default language for non-string input", () => {
      expect(normalizeLanguage(null)).toBe(DEFAULT_LANGUAGE);
      expect(normalizeLanguage(undefined)).toBe(DEFAULT_LANGUAGE);
      expect(normalizeLanguage(123)).toBe(DEFAULT_LANGUAGE);
      expect(normalizeLanguage({})).toBe(DEFAULT_LANGUAGE);
      expect(normalizeLanguage([])).toBe(DEFAULT_LANGUAGE);
    });

    it("returns default language for empty string", () => {
      expect(normalizeLanguage("")).toBe(DEFAULT_LANGUAGE);
      expect(normalizeLanguage("  ")).toBe(DEFAULT_LANGUAGE);
    });
  });

  describe("translateStaticText", () => {
    it("returns original text for English", () => {
      const text = "Settings";
      expect(translateStaticText(text, "en")).toBe(text);
    });

    it("translates text to Italian", () => {
      expect(translateStaticText("Settings", "it")).toBe("Impostazioni");
      expect(translateStaticText("Accounts", "it")).toBe("Account");
      expect(translateStaticText("Security", "it")).toBe("Sicurezza");
    });

    it("translates text to Korean", () => {
      expect(translateStaticText("Settings", "ko")).toBe("설정");
      expect(translateStaticText("Accounts", "ko")).toBe("계정");
      expect(translateStaticText("Security", "ko")).toBe("보안");
    });

    it("translates text to Chinese", () => {
      expect(translateStaticText("Settings", "zh")).toBe("设置");
      expect(translateStaticText("Accounts", "zh")).toBe("账户");
      expect(translateStaticText("Security", "zh")).toBe("安全");
    });

    it("returns original text if translation not found", () => {
      const unknownText = "Unknown Text That Is Not Translated";
      expect(translateStaticText(unknownText, "it")).toBe(unknownText);
      expect(translateStaticText(unknownText, "ko")).toBe(unknownText);
      expect(translateStaticText(unknownText, "zh")).toBe(unknownText);
    });

    it("handles empty text", () => {
      expect(translateStaticText("", "it")).toBe("");
      expect(translateStaticText("", "ko")).toBe("");
    });

    it("is case-sensitive for translation keys", () => {
      // "Settings" exists but "settings" doesn't
      expect(translateStaticText("Settings", "it")).toBe("Impostazioni");
      expect(translateStaticText("settings", "it")).toBe("settings"); // No translation
    });

    it("handles multi-word translations", () => {
      expect(translateStaticText("Welcome to KaleidoSwap", "it")).toBe("Benvenuto in KaleidoSwap");
      expect(translateStaticText("Loading KaleidoSwap", "ko")).toBe("KaleidoSwap 로딩 중");
      expect(translateStaticText("Total Balance", "zh")).toBe("总余额");
    });
  });

  describe("DOM localization", () => {
    // The DOM localizer reads the lazily-loaded translation cache, so warm it
    // first — cold, every lookup correctly falls back to the English source.
    beforeAll(async () => {
      await Promise.all(SUPPORTED_LANGUAGES.map(ensureStaticTranslations));
    });

    it("updates its source text when React changes an existing text node", () => {
      const first = localizeTextValueForTest("Settings", undefined, "it");
      expect(first).toEqual({ original: "Settings", value: "Impostazioni" });

      const selfMutation = localizeTextValueForTest(first.value, first.original, "it");
      expect(selfMutation).toEqual(first);

      const reactMutation = localizeTextValueForTest("Security", first.original, "it");

      expect(reactMutation).toEqual({ original: "Security", value: "Sicurezza" });
    });

    it("keeps the English source when switching between non-English languages", () => {
      const italian = localizeTextValueForTest("Settings", undefined, "it");
      expect(italian).toEqual({ original: "Settings", value: "Impostazioni" });

      const spanish = localizeTextValueForTest(italian.value, italian.original, "es");

      expect(spanish).toEqual({ original: "Settings", value: "Configuración" });
    });
  });

  describe("SUPPORTED_LANGUAGES constant", () => {
    it("contains expected languages", () => {
      expect(SUPPORTED_LANGUAGES).toContain("en");
      expect(SUPPORTED_LANGUAGES).toContain("es");
      expect(SUPPORTED_LANGUAGES).toContain("fr");
      expect(SUPPORTED_LANGUAGES).toContain("de");
      expect(SUPPORTED_LANGUAGES).toContain("pt");
      expect(SUPPORTED_LANGUAGES).toContain("ja");
      expect(SUPPORTED_LANGUAGES).toContain("it");
      expect(SUPPORTED_LANGUAGES).toContain("ko");
      expect(SUPPORTED_LANGUAGES).toContain("zh");
    });

    it("has correct length", () => {
      expect(SUPPORTED_LANGUAGES).toHaveLength(9);
    });
  });

  describe("DEFAULT_LANGUAGE constant", () => {
    it("is set to English", () => {
      expect(DEFAULT_LANGUAGE).toBe("en");
    });

    it("is included in SUPPORTED_LANGUAGES", () => {
      expect(SUPPORTED_LANGUAGES).toContain(DEFAULT_LANGUAGE);
    });
  });
});
