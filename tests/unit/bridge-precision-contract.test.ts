import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const bridgeSource = readFileSync(resolve(process.cwd(), "src/components/Bridge.tsx"), "utf8");

function sourceSection(start: string, end: string): string {
  const startIndex = bridgeSource.indexOf(start);
  const endIndex = bridgeSource.indexOf(end, startIndex);

  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return bridgeSource.slice(startIndex, endIndex);
}

describe("Bridge precision availability contract", () => {
  it("derives availability from both optional decimal signals without rejecting zero", () => {
    expect(bridgeSource).toMatch(
      /const precisionAvailable =\s*resolvedSourceDecimals !== undefined &&\s*resolvedDestDecimals !== undefined;/,
    );
  });

  it("does not request an estimate when either precision is unavailable", () => {
    const estimateEffect = sourceSection("// ---- Live estimate", "// ---- Tick the expiry");

    expect(estimateEffect).toMatch(/if \([\s\S]*!precisionAvailable[\s\S]*\) \{/);
    expect(estimateEffect.indexOf("!precisionAvailable")).toBeLessThan(
      estimateEffect.indexOf("orchestraGetEstimate"),
    );
  });

  it("does not create a quote when either precision is unavailable", () => {
    const quoteHandler = sourceSection(
      "const handleGetQuote = async () => {",
      "// ---- Swap history",
    );

    expect(quoteHandler).toMatch(/if \([\s\S]*!precisionAvailable[\s\S]*\) return;/);
    expect(quoteHandler.indexOf("!precisionAvailable")).toBeLessThan(
      quoteHandler.indexOf("orchestraCreateQuote"),
    );
  });

  it("does not auto-refresh an expired quote when precision is unavailable", () => {
    const refreshEffect = sourceSection("// ---- Auto-refresh the quote", "// BTC amounts");

    expect(refreshEffect).toMatch(/if \([\s\S]*!precisionAvailable[\s\S]*\)\s*return;/);
    expect(refreshEffect.indexOf("!precisionAvailable")).toBeLessThan(
      refreshEffect.indexOf("handleGetQuote"),
    );
  });

  it("disables Get Quote and explains unavailable route precision", () => {
    const selection = sourceSection('{step === "select"', "Step 2: Deposit");

    expect(selection).toMatch(/submitDisabled=\{[\s\S]*!precisionAvailable[\s\S]*\}/);
    expect(selection).toContain("Asset precision is unavailable for this bridge route.");
  });
});
