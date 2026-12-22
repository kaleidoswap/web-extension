import { describe, expect, test } from "vitest";
import { getPathSuffix, deriveLnurlAuthKey } from "@/lib/wallet/lnurl-auth-key";

describe("LNURL-auth linking key derivation (LUD-04/05)", () => {
  // Reference vector from Alby's auth test
  // (HMAC-SHA256 over "site.com" with the given hashing-key hex)
  test("getPathSuffix matches LUD-05 test vector", () => {
    expect(
      getPathSuffix(
        "site.com",
        "7d417a6a5e9a6a4a879aeaba11a11838764c8fa2b959c242d43dea682b3e409b",
      ),
    ).toStrictEqual([1588488367, 2659270754, 38110259, 4136336762]);
  });

  test("deriveLnurlAuthKey returns 32-byte priv + 33-byte compressed pub", () => {
    // A known test mnemonic — same one used elsewhere in the test suite when needed.
    const mnemonic =
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const { privateKey, publicKey } = deriveLnurlAuthKey(mnemonic, "example.com");
    expect(privateKey).toMatch(/^[0-9a-f]{64}$/);
    expect(publicKey).toMatch(/^0[23][0-9a-f]{64}$/);
  });

  test("different domains yield different linking keys", () => {
    const mnemonic =
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const a = deriveLnurlAuthKey(mnemonic, "alice.example.com");
    const b = deriveLnurlAuthKey(mnemonic, "bob.example.com");
    expect(a.privateKey).not.toEqual(b.privateKey);
    expect(a.publicKey).not.toEqual(b.publicKey);
  });

  test("same domain + same mnemonic yields stable linking key", () => {
    const mnemonic =
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const a = deriveLnurlAuthKey(mnemonic, "alice.example.com");
    const b = deriveLnurlAuthKey(mnemonic, "alice.example.com");
    expect(a.privateKey).toEqual(b.privateKey);
    expect(a.publicKey).toEqual(b.publicKey);
  });

  // nsec-rooted wallets: the stored "mnemonic" is an nsec, not a word phrase.
  // This used to throw "Invalid mnemonic" inside mnemonicToSeedSync — the bug
  // that blocked LNURL-auth (bitrefill / LN Markets) on nsec-restored wallets.
  const NSEC = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";

  test("nsec-rooted wallet derives a valid linking key (no 'Invalid mnemonic')", () => {
    const { privateKey, publicKey } = deriveLnurlAuthKey(NSEC, "example.com");
    expect(privateKey).toMatch(/^[0-9a-f]{64}$/);
    expect(publicKey).toMatch(/^0[23][0-9a-f]{64}$/);
  });

  test("nsec root is stable per domain and unique across domains", () => {
    const a1 = deriveLnurlAuthKey(NSEC, "alice.example.com");
    const a2 = deriveLnurlAuthKey(NSEC, "alice.example.com");
    const b = deriveLnurlAuthKey(NSEC, "bob.example.com");
    expect(a1.privateKey).toEqual(a2.privateKey);
    expect(a1.privateKey).not.toEqual(b.privateKey);
  });

  test("nsec and 64-hex form of the same key derive identically", () => {
    // The nsec above decodes to this 32-byte hex private key.
    const hex = "67dea2ed018072d675f5415ecfaed7d2597555e202d85b3d65ea4e58d2d92ffa";
    expect(deriveLnurlAuthKey(NSEC, "example.com").privateKey).toEqual(
      deriveLnurlAuthKey(hex, "example.com").privateKey,
    );
  });

  test("an nsec-rooted key differs from a BIP39-mnemonic key", () => {
    const mnemonic =
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    expect(deriveLnurlAuthKey(NSEC, "example.com").privateKey).not.toEqual(
      deriveLnurlAuthKey(mnemonic, "example.com").privateKey,
    );
  });
});
