import { describe, expect, it } from "vitest";
import { base58check } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import {
  burnCommitment,
  burnRoutesFor,
  checkBurnDestination,
} from "@/protocols/rgb-l1/burn-destination";
import fixture from "./fixtures/utexo-burn-destination-vectors.json";

const ALL_ROUTES = burnRoutesFor("signet");
const tron = base58check(sha256);

describe("burn destination commitment", () => {
  it.each(fixture.vectors)("matches the bridge vector $name", (v) => {
    const commitment = burnCommitment(
      BigInt(v.destinationChainId),
      v.dstEid,
      hexToBytes(v.recipient.slice(2)),
    );
    expect(`0x${commitment}`).toBe(v.hash);
  });

  it("matches the SPEC example from a native EVM address", () => {
    const { burnReason } = checkBurnDestination(
      {
        version: 1,
        chainId: "eip155:137",
        address: "0x1111111111111111111111111111111111111111",
        dstEid: 30109,
      },
      ALL_ROUTES,
    );
    expect(burnReason).toBe("7234950dd3dc71ccd10bc2b721230f7393ef7782176c1b296669cfda97850a6b");
  });

  it("derives the Tron recipient from the Base58Check address", () => {
    const v = fixture.vectors.find((x) => x.name === "layerzero-21-byte-recipient")!;
    const address = tron.encode(hexToBytes(v.recipient.slice(2)));
    const { burnReason, destination } = checkBurnDestination(
      { version: 1, chainId: "tron:728126428", address, dstEid: 30420 },
      ALL_ROUTES,
    );
    expect(`0x${burnReason}`).toBe(v.hash);
    expect(destination).toEqual({ version: 1, chainId: "tron:728126428", address, dstEid: 30420 });
  });
});

describe("burn destination validation", () => {
  const ok = {
    version: 1,
    chainId: "eip155:42161",
    address: "0x1111111111111111111111111111111111111111",
    dstEid: 0,
  };

  it.each([
    ["an extra field", { ...ok, recipient: "0x11" }],
    ["a missing field", { version: 1, chainId: ok.chainId, address: ok.address }],
    ["another version", { ...ok, version: 2 }],
    ["a string version", { ...ok, version: "1" }],
    ["a noncanonical chain id", { ...ok, chainId: "eip155:042161" }],
    ["an unsupported namespace", { ...ok, chainId: "solana:1" }],
    ["a non-u32 endpoint", { ...ok, dstEid: -1 }],
    ["a zero address", { ...ok, address: "0x" + "0".repeat(40) }],
    ["a short address", { ...ok, address: "0x1234" }],
    [
      "a bad EIP-55 checksum",
      { ...ok, address: "0x52908400098527886E0F7030069857D2E4169EE7".replace("E7", "e7") },
    ],
    ["an unconfigured route", { ...ok, chainId: "eip155:10", dstEid: 30111 }],
    ["a known chain on another endpoint", { ...ok, dstEid: 30110 }],
    [
      "Tron without its endpoint",
      {
        ...ok,
        chainId: "tron:728126428",
        address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
        dstEid: 0,
      },
    ],
    [
      "a bad Tron checksum",
      {
        ...ok,
        chainId: "tron:728126428",
        address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u",
        dstEid: 30420,
      },
    ],
  ])("rejects %s", (_name, value) => {
    expect(() => checkBurnDestination(value, ALL_ROUTES)).toThrow();
  });

  it("accepts valid EIP-55 and Tron addresses", () => {
    expect(() =>
      checkBurnDestination(
        { ...ok, address: "0x52908400098527886E0F7030069857D2E4169EE7" },
        ALL_ROUTES,
      ),
    ).not.toThrow();
    expect(() =>
      checkBurnDestination(
        {
          ...ok,
          chainId: "tron:728126428",
          address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
          dstEid: 30420,
        },
        ALL_ROUTES,
      ),
    ).not.toThrow();
  });

  it("has no routes outside public signet", () => {
    expect(burnRoutesFor("mainnet")).toEqual([]);
    expect(burnRoutesFor("mutinynet")).toEqual([]);
    expect(() => checkBurnDestination(ok, burnRoutesFor("mainnet"))).toThrow(/No payout route/);
  });
});
