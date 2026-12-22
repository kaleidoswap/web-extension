import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../../src/index.css", import.meta.url), "utf8");
const background = readFileSync(
  new URL("../../src/background-protocol.ts", import.meta.url),
  "utf8",
);

describe("surface-specific responsive scaling", () => {
  it("keeps popup typography fixed and scopes every root-size media step to side panels", () => {
    expect(css).toMatch(/html\.ks-popup-view\s*\{\s*font-size:\s*16px/);
    expect(css).toMatch(/body\s*\{[\s\S]*?min-width:\s*320px/);
    expect(css).toContain("width: min(400px, 100vw)");
    expect(css).toMatch(/@media \(min-width: 380px\)[\s\S]*?html\.ks-side-panel\s*\{\s*font-size:\s*17px/);
    expect(css).toMatch(/@media \(min-width: 420px\)[\s\S]*?html\.ks-side-panel\s*\{\s*font-size:\s*18px/);
    expect(css).toMatch(/@media \(min-width: 480px\)[\s\S]*?html\.ks-side-panel\s*\{\s*font-size:\s*19px/);
    expect(css).toMatch(/@media \(min-width: 560px\)[\s\S]*?html\.ks-side-panel\s*\{\s*font-size:\s*20px/);
  });

  it("marks every action-popup fallback explicitly instead of inferring it from viewport size", () => {
    expect(background.match(/setPopup\(\{ popup: POPUP_VIEW_URL \}\)/g)).toHaveLength(2);
    expect(background).not.toContain('setPopup({ popup: "index.html" })');
  });
});
