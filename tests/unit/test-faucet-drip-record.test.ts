import { beforeEach, describe, expect, it, vi } from "vitest";

import { runTestFaucetDrip } from "@/background/test-faucet";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

vi.mock("@/background/middleware", () => ({
  withProtocolAdapter: vi.fn(async () => ({
    getReceiveAddress: async () => ({ address: "tlq1qexample" }),
  })),
}));
vi.mock("@/background/vss", () => ({ scheduleRgbL1VssBackup: vi.fn() }));

const SK = "09".repeat(32);

function faucet(drip: unknown) {
  return vi.fn(async (url: string) =>
    url.endsWith("/api/info")
      ? new Response(JSON.stringify({ assets: [], drip: { btc_sat: 0, liquid: true } }))
      : new Response(JSON.stringify(drip)),
  ) as unknown as typeof fetch;
}

async function lastDrip() {
  const r = await chrome.storage.local.get(STORAGE_KEYS.TEST_FUNDS_LAST_DRIP);
  return r[STORAGE_KEYS.TEST_FUNDS_LAST_DRIP];
}

describe("runTestFaucetDrip", () => {
  beforeEach(() => clearStorage());

  it("records when the faucet funded the wallet", async () => {
    const before = Date.now();
    await runTestFaucetDrip({
      deps: {} as never,
      rgb: false,
      liquid: true,
      nostrSecretKeyHex: SK,
      fetchImpl: faucet({ rgb: [], btc: null, liquid: { txid: "ab" } }),
    });
    expect(await lastDrip()).toBeGreaterThanOrEqual(before);
  });

  it("records nothing when every part failed", async () => {
    await runTestFaucetDrip({
      deps: {} as never,
      rgb: false,
      liquid: true,
      nostrSecretKeyHex: SK,
      fetchImpl: faucet({ rgb: [], btc: null, liquid: { error: "refused" } }),
    });
    expect(await lastDrip()).toBeUndefined();
  });
});
