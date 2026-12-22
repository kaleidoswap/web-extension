import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BACKGROUND_ACTIONS, isBackgroundAction } from "@/protocols/types/messages";

const HANDLER_FILES = [
  "src/background-protocol.ts",
  "src/background/assets.ts",
  "src/background/routes.ts",
];

function handlerActions(): string[] {
  const actions = new Set<string>();
  for (const file of HANDLER_FILES) {
    const source = readFileSync(file, "utf8");
    for (const pattern of [
      /case\s+"([A-Z0-9_]+)"\s*:/g,
      /\baction\s*===\s*"([A-Z0-9_]+)"/g,
    ]) {
      for (const match of source.matchAll(pattern)) {
        actions.add(match[1]);
      }
    }
  }
  return [...actions].sort();
}

describe("background action registry", () => {
  it("matches every action implemented by the dispatchers", () => {
    expect([...BACKGROUND_ACTIONS].sort()).toEqual(handlerActions());
  });

  it("rejects unknown action strings", () => {
    expect(isBackgroundAction("SEND_BTC")).toBe(true);
    expect(isBackgroundAction("PAY_INVOICE")).toBe(false);
    expect(isBackgroundAction("TYPO_SEND_BTC")).toBe(false);
  });
});
