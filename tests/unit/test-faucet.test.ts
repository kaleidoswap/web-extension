import { describe, expect, it, vi } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { getPublicKey, verifyEvent } from "nostr-tools/pure";

import {
  nip98Authorization,
  isAlreadyFundedError,
  postTestFaucetDrip,
  TEST_FAUCET_URL,
  testFaucetDripSent,
  testFundsClaimed,
  testFundsTargets,
} from "@/lib/test-faucet";

const SK = "09".repeat(32);

function decode(header: string) {
  expect(header.startsWith("Nostr ")).toBe(true);
  return JSON.parse(atob(header.slice("Nostr ".length)));
}

describe("test faucet", () => {
  it("signs a NIP-98 event bound to the URL, method and body", () => {
    const body = JSON.stringify({ rgb: [], btc_address: "tb1q" });
    const event = decode(
      nip98Authorization(SK, "https://faucet.example/api/drip", body, 1_800_000_000),
    );
    expect(verifyEvent(event)).toBe(true);
    expect(event.kind).toBe(27235);
    expect(event.pubkey).toBe(getPublicKey(Uint8Array.from(Buffer.from(SK, "hex"))));
    expect(event.tags).toEqual([
      ["u", "https://faucet.example/api/drip"],
      ["method", "POST"],
      ["payload", bytesToHex(sha256(new TextEncoder().encode(body)))],
    ]);
  });

  it("offers funding only on the faucet's test networks", () => {
    const off = { rgbL1Connected: false, liquidConnected: false };
    expect(testFundsTargets({ ...off, rgbL1Network: "mutinynet" })).toEqual({
      rgb: false,
      liquid: false,
    });
    expect(
      testFundsTargets({
        rgbL1Network: "mutinynet",
        rgbL1Connected: true,
        liquidNetwork: "mainnet",
        liquidConnected: true,
      }),
    ).toEqual({ rgb: true, liquid: false });
    expect(
      testFundsTargets({
        rgbL1Network: "signet",
        rgbL1Connected: true,
        liquidNetwork: "testnet",
        liquidConnected: true,
      }),
    ).toEqual({ rgb: false, liquid: true });
    expect(
      testFundsTargets({
        rgbL1Network: "mainnet",
        rgbL1Connected: true,
        liquidNetwork: "mainnet",
        liquidConnected: true,
      }),
    ).toEqual({ rgb: false, liquid: false });
  });

  it("posts the signed body and surfaces the faucet's error", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const event = decode((init!.headers as Record<string, string>).authorization);
      const payload = event.tags.find((t: string[]) => t[0] === "payload")[1];
      expect(payload).toBe(bytesToHex(sha256(new TextEncoder().encode(String(init!.body)))));
      return new Response(JSON.stringify({ error: "this wallet was already funded" }), {
        status: 429,
      });
    });
    await expect(
      postTestFaucetDrip(
        { rgb: [], btc_address: "tb1q" },
        SK,
        fetchImpl as unknown as typeof fetch,
      ),
    ).rejects.toThrow("already funded");
    expect(fetchImpl.mock.calls[0][0]).toBe(`${TEST_FAUCET_URL}/api/drip`);
  });

  it("counts a drip as sent when any part went out", () => {
    expect(testFaucetDripSent({ rgb: [{ error: "x" }], btc: null, liquid: null })).toBe(false);
    expect(testFaucetDripSent({ rgb: [], btc: { error: "x" }, liquid: { error: "y" } })).toBe(
      false,
    );
    expect(
      testFaucetDripSent({ rgb: [{ error: "x" }], btc: { txid: "t", sat: 1 }, liquid: null }),
    ).toBe(true);
    expect(
      testFaucetDripSent({ rgb: [{ txid: "t", ticker: "USDT" }], btc: null, liquid: null }),
    ).toBe(true);
  });

  it("treats any recorded drip as claimed, however old", () => {
    expect(testFundsClaimed(undefined)).toBe(false);
    expect(testFundsClaimed("1")).toBe(false);
    expect(testFundsClaimed(Number.NaN)).toBe(false);
    expect(testFundsClaimed(1)).toBe(true);
    expect(testFundsClaimed(Date.now())).toBe(true);
  });

  it("tells an already funded wallet from the faucet's other limits", () => {
    expect(
      isAlreadyFundedError(
        new Error("this wallet was already funded in the last 24h, try again tomorrow"),
      ),
    ).toBe(true);
    expect(
      isAlreadyFundedError(
        new Error("this network address has reached its limit of 3 fundings per 24h"),
      ),
    ).toBe(false);
  });
});
