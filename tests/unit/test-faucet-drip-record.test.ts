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

function faucet(drip: unknown, status = 200) {
  return vi.fn(async (url: string) =>
    url.endsWith("/api/info")
      ? new Response(JSON.stringify({ assets: [], drip: { btc_sat: 0, liquid: true } }))
      : new Response(JSON.stringify(drip), { status }),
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

  const refusal = (error: string) =>
    runTestFaucetDrip({
      deps: {} as never,
      rgb: false,
      liquid: true,
      nostrSecretKeyHex: SK,
      fetchImpl: faucet({ error }, 429),
    });

  it("records a claim the faucet already knows about", async () => {
    await expect(
      refusal("this wallet was already funded in the last 24h, try again tomorrow"),
    ).rejects.toThrow("already funded");
    expect(await lastDrip()).toBeTypeOf("number");
  });

  it("records nothing when another limit refuses", async () => {
    await expect(
      refusal("this network address has reached its limit of 3 fundings per 24h"),
    ).rejects.toThrow("limit");
    expect(await lastDrip()).toBeUndefined();
  });
});
