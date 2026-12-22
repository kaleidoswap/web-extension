import { describe, it, expect } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, bytesToHex } from "@noble/hashes/utils.js";
import { base64 } from "@scure/base";
import { signBitcoinEcdsaMessage } from "@/lib/wallet/btc-message-sign";
import { signOnchainMessage, deriveOnchainAccounts } from "@/lib/wallet/bip322";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const P2WPKH_ADDRESS = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";

const MAGIC = new TextEncoder().encode("Bitcoin Signed Message:\n");
function varStr(bytes: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([bytes.length]), bytes);
}
function magicHash(message: string): Uint8Array {
  return sha256(sha256(concatBytes(varStr(MAGIC), varStr(new TextEncoder().encode(message)))));
}

describe("deriveOnchainAccounts", () => {
  it("returns the canonical BIP-84 / BIP-86 addresses", () => {
    const acc = deriveOnchainAccounts(MNEMONIC, "mainnet");
    expect(acc.p2wpkh.address).toBe(P2WPKH_ADDRESS);
    expect(acc.p2tr.address).toBe("bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr");
    expect(acc.p2wpkh.publicKey).toMatch(/^0[23][0-9a-f]{64}$/);
  });
});

describe("Bitcoin Core ECDSA signMessage", () => {
  it("produces a recoverable signature for the P2WPKH key", () => {
    const { signature, address, type } = signOnchainMessage({
      message: "hello bitcoin",
      mnemonic: MNEMONIC,
      network: "mainnet",
    });
    expect(type).toBe("ecdsa");
    expect(address).toBe(P2WPKH_ADDRESS);

    // Recover the pubkey from the 65-byte header||r||s signature.
    const bytes = base64.decode(signature);
    expect(bytes.length).toBe(65);
    const header = bytes[0];
    const recid = (header - 27) & 0x03;
    const recovered = new Uint8Array(65);
    recovered[0] = recid;
    recovered.set(bytes.subarray(1), 1);
    const pub = secp256k1.recoverPublicKey(recovered, magicHash("hello bitcoin"), { prehash: false });
    const acc = deriveOnchainAccounts(MNEMONIC, "mainnet");
    expect(bytesToHex(pub)).toBe(acc.p2wpkh.publicKey);
  });

  it("signs bip322-simple when requested", () => {
    const { signature, type } = signOnchainMessage({
      message: "hello bitcoin",
      mnemonic: MNEMONIC,
      network: "mainnet",
      type: "bip322-simple",
    });
    expect(type).toBe("bip322-simple");
    expect(signature.length).toBeGreaterThan(0);
  });

  it("is deterministic (RFC6979)", () => {
    const a = signOnchainMessage({ message: "m", mnemonic: MNEMONIC, network: "mainnet" });
    const b = signOnchainMessage({ message: "m", mnemonic: MNEMONIC, network: "mainnet" });
    expect(a.signature).toBe(b.signature);
  });

  it("exposes a standalone low-level ECDSA signer", () => {
    const sig = signBitcoinEcdsaMessage("m", secp256k1.utils.randomSecretKey(), true);
    expect(base64.decode(sig).length).toBe(65);
  });
});
