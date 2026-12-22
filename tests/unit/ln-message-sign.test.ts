import { describe, expect, test } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  signLnMessage,
  verifyLnMessage,
  verifyLnMessageFrom,
  assertSafeToSign,
  signRgbMessage,
  signWeblnMessage,
  signWithWalletMessageKey,
} from "@/lib/wallet/ln-message-sign";

const PRIV_KEY = new Uint8Array(32);
for (let i = 0; i < 32; i++) PRIV_KEY[i] = i + 1;
const PUB_KEY_HEX = bytesToHex(secp256k1.getPublicKey(PRIV_KEY, true));

describe("LN-style signMessage / verifyMessage", () => {
  test("sign + verify recovers the signing pubkey", () => {
    const sig = signLnMessage("hello world", PRIV_KEY);
    expect(sig.length).toBeGreaterThan(0);
    const recovered = verifyLnMessage("hello world", sig);
    expect(recovered).toEqual(PUB_KEY_HEX);
  });

  test("verifyMessageFrom rejects wrong pubkey", () => {
    const sig = signLnMessage("hello", PRIV_KEY);
    expect(() =>
      verifyLnMessageFrom(
        "hello",
        sig,
        "020000000000000000000000000000000000000000000000000000000000000001",
      ),
    ).toThrow();
  });

  test("tampered message fails to recover original signer", () => {
    const sig = signLnMessage("first", PRIV_KEY);
    const recovered = verifyLnMessage("second", sig);
    expect(recovered).not.toEqual(PUB_KEY_HEX);
  });

  test("refuses to sign the LNURL-auth canonical phrase", () => {
    const phrase =
      "DO NOT EVER SIGN THIS TEXT WITH YOUR PRIVATE KEYS! IT IS ONLY USED FOR DERIVATION OF LNURL-AUTH HASHING-KEY, DISCLOSING ITS SIGNATURE WILL COMPROMISE YOUR LNURL-AUTH IDENTITY AND MAY LEAD TO LOSS OF FUNDS!";
    expect(() => assertSafeToSign(phrase)).toThrow();
    expect(() => signLnMessage(phrase, PRIV_KEY)).toThrow();
  });
});

describe("webln.signMessage per-origin key", () => {
  const MNEMONIC =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const SITE_A = "https://a.example";
  const SITE_B = "https://b.example";
  const signer = (origin: string, message = "hello") =>
    verifyLnMessage(message, signWeblnMessage(message, origin, MNEMONIC));

  test("different sites get different pubkeys", () => {
    expect(signer(SITE_A)).not.toEqual(signer(SITE_B));
  });

  test("the same site keeps one pubkey across messages", () => {
    expect(signer(SITE_A, "one")).toEqual(signer(SITE_A, "two"));
  });

  test("verifies the raw message without any scope prefix", () => {
    const sig = signWeblnMessage("hello", SITE_A, MNEMONIC);
    expect(() => verifyLnMessageFrom("hello", sig, signer(SITE_A))).not.toThrow();
  });

  test("differs from the shared wallet key and the RGB key for the same site", () => {
    const shared = verifyLnMessage("hello", signWithWalletMessageKey("hello", MNEMONIC));
    const rgbMessage = `KaleidoSwap RGB Signed Message v1\n${SITE_A}\nhello`;
    const rgb = verifyLnMessage(rgbMessage, signRgbMessage("hello", SITE_A, MNEMONIC));
    expect(signer(SITE_A)).not.toEqual(shared);
    expect(signer(SITE_A)).not.toEqual(rgb);
  });

  test("still refuses the LNURL-auth canonical phrase", () => {
    const phrase =
      "DO NOT EVER SIGN THIS TEXT WITH YOUR PRIVATE KEYS! IT IS ONLY USED FOR DERIVATION OF LNURL-AUTH HASHING-KEY, DISCLOSING ITS SIGNATURE WILL COMPROMISE YOUR LNURL-AUTH IDENTITY AND MAY LEAD TO LOSS OF FUNDS!";
    expect(() => signWeblnMessage(phrase, SITE_A, MNEMONIC)).toThrow();
  });
});
