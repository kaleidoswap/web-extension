import { describe, expect, test } from "vitest";

// Static sanity tests for the page↔background bridge contract. The full
// flow can only be exercised in a real browser; these guard the shape
// constants so a typo in either side of the bridge surfaces in CI.

describe("dApp bridge protocol", () => {
  test("application tag is stable across content.ts and injected.ts", async () => {
    // Both files must agree on "KaleidoSwap" — any divergence breaks the
    // bridge silently because we filter on `application === APP`.
    const injected = await readFile("src/injected.ts");
    const content = await readFile("src/content.ts");
    expect(injected).toMatch(/const APP\s*=\s*"KaleidoSwap"/);
    expect(content).toMatch(/const APP\s*=\s*"KaleidoSwap"/);
  });

  test("requestId is a string at both ends", async () => {
    const injected = await readFile("src/injected.ts");
    const content = await readFile("src/content.ts");
    // Either side may name the message variable `d` or `data`; both must
    // type-guard on `string` so the bridge isn't silently broken.
    expect(injected).toMatch(/typeof \w+\.requestId\s*!==\s*"string"/);
    expect(content).toMatch(/typeof \w+\.requestId\s*!==\s*"string"/);
  });

  test("content.ts forwards WEBAPP_REQUEST action wrapper", async () => {
    const content = await readFile("src/content.ts");
    expect(content).toMatch(/action:\s*"WEBAPP_REQUEST"/);
  });

  test("content.ts forwards payment-URI clicks only from real user gestures", async () => {
    const content = await readFile("src/content.ts");
    const handler = content.slice(content.indexOf('"OPEN_URI_INTENT_FROM_PAGE"') - 800);
    expect(handler).toMatch(/if \(!event\.isTrusted\) return;/);
  });
});

async function readFile(relPath: string): Promise<string> {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  return fs.readFile(path.resolve(process.cwd(), relPath), "utf8");
}
