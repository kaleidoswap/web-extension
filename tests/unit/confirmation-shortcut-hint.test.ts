import { describe, expect, it } from "vitest";
import i18n from "i18next";
import { approveShortcutModifier } from "@/confirmation-popup/shortcut";
import { en } from "@/i18n/locales/en";

describe("approveShortcutModifier", () => {
  it.each([
    [{ userAgentData: { platform: "macOS" } }, "⌘"],
    [{ platform: "MacIntel" }, "⌘"],
    [{ userAgentData: { platform: "Windows" }, platform: "Win32" }, "Ctrl"],
    [{ platform: "Win32" }, "Ctrl"],
    [{ userAgentData: { platform: "Linux" } }, "Ctrl"],
    [{ platform: "Linux x86_64" }, "Ctrl"],
    [{ userAgentData: { platform: "" }, platform: "MacIntel" }, "⌘"],
    [{}, "Ctrl"],
    [undefined, "Ctrl"],
  ])("%j → %s", (nav, modifier) => {
    expect(approveShortcutModifier(nav)).toBe(modifier);
  });

  it("fills the footer hint", async () => {
    const instance = i18n.createInstance();
    await instance.init({ lng: "en", resources: { en: { translation: en } } });
    expect(
      instance.t("confirmation.shortcutHint", {
        modifier: approveShortcutModifier({ platform: "Win32" }),
      }),
    ).toBe("Esc Deny · Ctrl + Enter Approve");
    expect(
      instance.t("confirmation.shortcutHint", {
        modifier: approveShortcutModifier({ userAgentData: { platform: "macOS" } }),
      }),
    ).toBe("Esc Deny · ⌘ + Enter Approve");
  });
});
