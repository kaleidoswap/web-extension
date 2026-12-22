import { describe, it, expect } from "vitest";
import {
  detectCrossChainAddress,
  chainsForFamily,
  isCuratedWithdrawChain,
  familyForChain,
  isValidRecipientForFamily,
  CURATED_WITHDRAW_CHAINS,
  WITHDRAW_DEST_TOKENS,
} from "@/lib/transfers/crosschain";
import { classifyWithdrawDestination } from "@/lib/transfers/withdraw-execution";

describe("detectCrossChainAddress", () => {
  it("detects an EVM address and returns EIP-55 checksum", () => {
    const lower = "0x52908400098527886e0f7030069857d2e4169ee7";
    const res = detectCrossChainAddress(lower);
    expect(res?.family).toBe("evm");
    // Known EIP-55 vector.
    expect(res?.normalized).toBe("0x52908400098527886E0F7030069857D2E4169EE7");
  });

  it("accepts an all-lowercase EVM address and canonicalises it", () => {
    const lower = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed";
    const res = detectCrossChainAddress(lower);
    expect(res?.family).toBe("evm");
    expect(res?.normalized).toBe("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
  });

  it("accepts a correctly-checksummed mixed-case EVM address", () => {
    const checksummed = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
    expect(detectCrossChainAddress(checksummed)?.normalized).toBe(checksummed);
  });

  it("rejects a mixed-case EVM address with an invalid EIP-55 checksum (likely typo)", () => {
    // Same address as above with one case flipped: was 'A', now 'a' at index 3.
    const badChecksum = "0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
    expect(detectCrossChainAddress(badChecksum)).toBeNull();
  });

  it("detects a Solana (base58) address unchanged", () => {
    const sol = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const res = detectCrossChainAddress(sol);
    expect(res?.family).toBe("solana");
    expect(res?.normalized).toBe(sol);
  });

  it("trims whitespace before detecting", () => {
    const res = detectCrossChainAddress("  0x52908400098527886e0f7030069857d2e4169ee7  ");
    expect(res?.family).toBe("evm");
  });

  it("rejects too-short hex, empty, and non-base58 input", () => {
    expect(detectCrossChainAddress("")).toBeNull();
    expect(detectCrossChainAddress("0x1234")).toBeNull();
    expect(detectCrossChainAddress("not an address!!!")).toBeNull(); // spaces + '!' not base58
  });

  it("rejects a base58 string that decodes to fewer than 32 bytes (truncated Solana address)", () => {
    // 35 base58 chars: passes the length/charset regex but decodes to 26 bytes,
    // i.e. a typo that dropped characters. Must be rejected so funds can't be
    // routed to an unrecoverable Solana address. (Full 44-char case above.)
    const truncated = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLV";
    expect(truncated).toHaveLength(35);
    expect(detectCrossChainAddress(truncated)).toBeNull();
  });

  it("does not shadow addresses the shared classifier already recognises", () => {
    // A Bitcoin bech32 address must resolve to "bitcoin", not fall through to
    // cross-chain detection (detection only runs on classifier == "invalid").
    const btc = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
    expect(classifyWithdrawDestination(btc)).not.toBe("invalid");
  });
});

describe("curated destinations", () => {
  it("only lists EVM + Solana chains", () => {
    for (const c of CURATED_WITHDRAW_CHAINS) {
      expect(["evm", "solana"]).toContain(c.family);
    }
  });

  it("offers exactly USDC and USDT tokens", () => {
    expect([...WITHDRAW_DEST_TOKENS].sort()).toEqual(["USDC", "USDT"]);
  });

  it("chainsForFamily filters by family and solana is unambiguous", () => {
    expect(chainsForFamily("solana").map((c) => c.chain)).toEqual(["solana"]);
    expect(chainsForFamily("evm").length).toBeGreaterThan(1);
  });

  it("isCuratedWithdrawChain is case-insensitive", () => {
    expect(isCuratedWithdrawChain("Base")).toBe(true);
    expect(isCuratedWithdrawChain("ethereum")).toBe(true);
    expect(isCuratedWithdrawChain("dogechain")).toBe(false);
  });
});

describe("familyForChain", () => {
  it("maps EVM chains to evm and solana to solana (case-insensitive)", () => {
    expect(familyForChain("base")).toBe("evm");
    expect(familyForChain("Polygon")).toBe("evm");
    expect(familyForChain("solana")).toBe("solana");
  });

  it("returns null for an unknown chain", () => {
    expect(familyForChain("dogechain")).toBeNull();
  });
});

describe("isValidRecipientForFamily", () => {
  it("accepts a checksummed EVM address for the evm family, rejects it for solana", () => {
    const evm = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
    expect(isValidRecipientForFamily(evm, "evm")).toBe(true);
    expect(isValidRecipientForFamily(evm, "solana")).toBe(false);
  });

  it("rejects a bad-checksum EVM address (typo protection)", () => {
    expect(isValidRecipientForFamily("0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "evm")).toBe(
      false,
    );
  });

  it("accepts a base58 Solana address for the solana family", () => {
    expect(
      isValidRecipientForFamily("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", "solana"),
    ).toBe(true);
  });

  it("rejects empty / whitespace", () => {
    expect(isValidRecipientForFamily("", "evm")).toBe(false);
    expect(isValidRecipientForFamily("   ", "solana")).toBe(false);
  });

  it("rejects a base58 Solana address that decodes to fewer than 32 bytes", () => {
    // The pre-send gate must reject a truncated pubkey (regex-valid, 26 bytes),
    // matching the EIP-55 rigor the EVM path already has.
    expect(isValidRecipientForFamily("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLV", "solana")).toBe(false);
  });
});
