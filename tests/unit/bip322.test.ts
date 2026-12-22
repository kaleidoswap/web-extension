import { describe, it, expect } from "vitest";
import { signBip322Simple, verifyBip322Simple } from "@/lib/wallet/bip322";

// Fixed BIP-39 test mnemonic ("abandon … about") so the derived addresses are
// the canonical BIP-84 / BIP-86 test vectors and signatures are deterministic.
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
// BIP-84 m/84'/0'/0'/0/0 (mainnet).
const P2WPKH_ADDRESS = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
// BIP-86 m/86'/0'/0'/0/0 (mainnet) — canonical BIP-86 test vector.
const P2TR_ADDRESS = "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr";

describe("BIP-322 simple signing", () => {
  it("derives the canonical BIP-84 receive address by default", () => {
    const result = signBip322Simple({
      message: "Hello World",
      mnemonic: MNEMONIC,
      network: "mainnet",
    });
    expect(result.address).toBe(P2WPKH_ADDRESS);
  });

  it("signs a P2WPKH message and verifies it", () => {
    const result = signBip322Simple({
      message: "Hello World",
      mnemonic: MNEMONIC,
      network: "mainnet",
    });
    expect(
      verifyBip322Simple({
        message: "Hello World",
        signature: result.signature,
        address: result.address,
        network: "mainnet",
      }),
    ).toBe(true);
  });

  it("fails verification when the message differs", () => {
    const result = signBip322Simple({ message: "original", mnemonic: MNEMONIC, network: "mainnet" });
    expect(
      verifyBip322Simple({
        message: "tampered",
        signature: result.signature,
        address: result.address,
        network: "mainnet",
      }),
    ).toBe(false);
  });

  it("is deterministic (RFC6979)", () => {
    const a = signBip322Simple({ message: "same", mnemonic: MNEMONIC, network: "mainnet" });
    const b = signBip322Simple({ message: "same", mnemonic: MNEMONIC, network: "mainnet" });
    expect(a.signature).toBe(b.signature);
  });

  it("signs for the taproot address when requested", () => {
    const result = signBip322Simple({
      message: "taproot",
      mnemonic: MNEMONIC,
      network: "mainnet",
      requestedAddress: P2TR_ADDRESS,
    });
    expect(result.address).toBe(P2TR_ADDRESS);
    expect(result.signature.length).toBeGreaterThan(0);
  });

  it("rejects an address the wallet does not own", () => {
    expect(() =>
      signBip322Simple({
        message: "x",
        mnemonic: MNEMONIC,
        network: "mainnet",
        requestedAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
      }),
    ).toThrow();
  });

  it("refuses to sign the LNURL-auth canonical phrase", () => {
    expect(() =>
      signBip322Simple({
        message:
          "DO NOT EVER SIGN THIS TEXT WITH YOUR PRIVATE KEYS! IT IS ONLY USED FOR DERIVATION OF LNURL-AUTH HASHING-KEY, DISCLOSING ITS SIGNATURE WILL COMPROMISE YOUR LNURL-AUTH IDENTITY AND MAY LEAD TO LOSS OF FUNDS!",
        mnemonic: MNEMONIC,
        network: "mainnet",
      }),
    ).toThrow();
  });
});
