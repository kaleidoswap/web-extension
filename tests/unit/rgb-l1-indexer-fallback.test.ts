import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultRgbL1Indexer, RGB_L1_MAINNET_FALLBACK_INDEXER } from "@/lib/config";
import { reachableRgbL1Indexer } from "@/lib/rgb-l1-indexer";

const DEFAULT = getDefaultRgbL1Indexer("mainnet");

function indexers(status: Record<string, number>) {
  const fetchMock = vi.fn(async (url: string) => {
    const base = Object.keys(status).find((b) => url.startsWith(b));
    if (!base) throw new TypeError("Failed to fetch");
    return new Response("", { status: status[base] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("RGB mainnet indexer fallback", () => {
  it("keeps the default while it answers", async () => {
    indexers({ [DEFAULT]: 200, [RGB_L1_MAINNET_FALLBACK_INDEXER]: 200 });
    expect(await reachableRgbL1Indexer("mainnet", DEFAULT)).toBe(DEFAULT);
  });

  it("uses the fallback when the default rate-limits or is unreachable", async () => {
    indexers({ [DEFAULT]: 429, [RGB_L1_MAINNET_FALLBACK_INDEXER]: 200 });
    expect(await reachableRgbL1Indexer("mainnet", `${DEFAULT}/`)).toBe(
      RGB_L1_MAINNET_FALLBACK_INDEXER,
    );
    indexers({ [RGB_L1_MAINNET_FALLBACK_INDEXER]: 200 });
    expect(await reachableRgbL1Indexer("mainnet", DEFAULT)).toBe(RGB_L1_MAINNET_FALLBACK_INDEXER);
  });

  it("keeps the default when neither answers", async () => {
    indexers({});
    expect(await reachableRgbL1Indexer("mainnet", DEFAULT)).toBe(DEFAULT);
  });

  it("never replaces a custom indexer or another network's", async () => {
    const fetchMock = indexers({});
    expect(await reachableRgbL1Indexer("mainnet", "https://my.esplora/api")).toBe(
      "https://my.esplora/api",
    );
    expect(await reachableRgbL1Indexer("signet", DEFAULT)).toBe(DEFAULT);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
