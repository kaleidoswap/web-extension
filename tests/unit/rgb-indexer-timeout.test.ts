import { describe, expect, it } from "vitest";
import { raiseRgbIndexerTimeout } from "@/protocols/rgb-l1/indexer-timeout";

// Same steps as rgb-lib-wasm 1.0.0-beta.4's `no_store_fetch` (src/utils.rs).
function rgbLibRegisters(g: Record<string, any>, base: string, timeoutMs: number) {
  if (!g.__rgbLibNoStoreUrls) g.__rgbLibNoStoreUrls = new Map();
  g.__rgbLibNoStoreUrls.set(new URL(base).href, timeoutMs);
}

function timeoutFor(g: Record<string, any>, url: string): number | undefined {
  const match = [...g.__rgbLibNoStoreUrls].find(([prefix]) => url.startsWith(prefix));
  return match?.[1];
}

describe("raiseRgbIndexerTimeout", () => {
  it("raises the indexer timeout rgb-lib registers after the shim is installed", () => {
    const g: Record<string, any> = {};
    raiseRgbIndexerTimeout(30_000, g);
    rgbLibRegisters(g, "https://esplora.example/api", 10_000);
    expect(timeoutFor(g, "https://esplora.example/api/blocks/tip/height")).toBe(30_000);
  });

  it("raises entries registered before the shim was installed", () => {
    const g: Record<string, any> = {};
    rgbLibRegisters(g, "https://esplora.example/api", 10_000);
    raiseRgbIndexerTimeout(30_000, g);
    rgbLibRegisters(g, "https://other.example/api", 10_000);
    expect(timeoutFor(g, "https://esplora.example/api/tx")).toBe(30_000);
    expect(timeoutFor(g, "https://other.example/api/tx")).toBe(30_000);
  });

  it("keeps a longer timeout than the floor", () => {
    const g: Record<string, any> = {};
    raiseRgbIndexerTimeout(30_000, g);
    rgbLibRegisters(g, "https://esplora.example/api", 60_000);
    expect(timeoutFor(g, "https://esplora.example/api/tx")).toBe(60_000);
  });

  it("is idempotent", () => {
    const g: Record<string, any> = {};
    raiseRgbIndexerTimeout(30_000, g);
    raiseRgbIndexerTimeout(30_000, g);
    rgbLibRegisters(g, "https://esplora.example/api", 10_000);
    expect(timeoutFor(g, "https://esplora.example/api/tx")).toBe(30_000);
  });
});
