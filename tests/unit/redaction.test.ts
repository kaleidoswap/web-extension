import { describe, expect, it } from "vitest";
import { redactSensitive, redactValue } from "@/lib/redaction";

describe("redactSensitive", () => {
  describe("Bitcoin addresses", () => {
    it("redacts mainnet bech32 addresses", () => {
      const out = redactSensitive("send to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq please");
      expect(out).toContain("bc1…<REDACTED>");
      expect(out).not.toContain("bc1qar0srrr7xfkvy");
    });

    it("redacts testnet and signet (tb1) bech32 addresses", () => {
      expect(redactSensitive("tb1q9zpgru0kpdy2v6cu44g03vqyf3pmlk49ndg6up")).toContain(
        "tb1…<REDACTED>",
      );
    });

    it("redacts regtest (bcrt1) addresses", () => {
      expect(redactSensitive("addr bcrt1q9zpgru0kpdy2v6cu44g03vqyf3pmlk49ndg6up")).toContain(
        "bcrt1…<REDACTED>",
      );
    });
  });

  describe("Lightning invoices", () => {
    it("redacts mainnet BOLT-11 invoices (lnbc)", () => {
      const invoice =
        "lnbc1pjexample00pp5xy9vkqkfhxh6s9wzn0jq3vxlfvkqkfhxh6s9wzn0jq3vxlfvkqzkjwerty";
      const out = redactSensitive(`paying ${invoice} now`);
      expect(out).toContain("lnbc…<REDACTED>");
      expect(out).not.toContain(invoice);
    });

    it("redacts testnet (lntb) and regtest (lnbcrt) invoices", () => {
      const lntb = "lntb1pjexample00pp5xy9vkqkfhxh6s9wzn0jq3vxlfvkqkfhxh";
      expect(redactSensitive(lntb)).toContain("lntb…<REDACTED>");
      expect(redactSensitive(lntb)).not.toContain("pjexample");

      // `lnbcrt` invoices match the `lnbc` pattern first (the `rt` falls in
      // the `[a-z0-9]{20,}` body), so they get the `lnbc…` marker rather
      // than a dedicated `lnbcrt…` one. That's a marker-precision quirk,
      // not a security gap — the secret body is still scrubbed.
      const lnbcrt = "lnbcrt1pjexample00pp5xy9vkqkfhxh6s9wzn0jq3vxlfvkqkfhxh";
      const redacted = redactSensitive(lnbcrt);
      expect(redacted).toMatch(/<REDACTED>/);
      expect(redacted).not.toContain("pjexample");
    });
  });

  describe("protocol-specific identifiers", () => {
    it("redacts Spark addresses (sp1…)", () => {
      expect(redactSensitive("send to sp1qvk5gtwfxh39gwc8s48xeqkzv90za47ll9 ok")).toContain(
        "sp1…<REDACTED>",
      );
    });

    it("redacts Arkade addresses (ark1…)", () => {
      expect(redactSensitive("ark1qexamplev5gtwfxh39gwc8s48xeqkzv90zaexample")).toContain(
        "ark1…<REDACTED>",
      );
    });

    it("redacts RGB invoice URIs", () => {
      expect(
        redactSensitive("rgb:abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRST"),
      ).toContain("rgb:<REDACTED>");
    });
  });

  describe("opaque blobs", () => {
    it("keeps labelled txids, outpoints and pubkeys readable", () => {
      const txid = "a".repeat(64);
      const pubkey = "02" + "b".repeat(64);
      expect(redactSensitive(`txid=${txid} confirmed`)).toBe(`txid=${txid} confirmed`);
      expect(redactSensitive(`{"fundingTxid":"${txid}"}`)).toBe(`{"fundingTxid":"${txid}"}`);
      expect(redactSensitive(`payment_hash: ${txid}`)).toBe(`payment_hash: ${txid}`);
      expect(redactSensitive(`spending ${txid}:1`)).toBe(`spending ${txid}:1`);
      expect(redactSensitive(`peer ${pubkey}`)).toBe(`peer ${pubkey}`);
    });

    it("redacts unlabelled or secret-labelled 32-byte hex", () => {
      const key = "c".repeat(64);
      expect(redactSensitive(`got ${key}`)).toBe("got <REDACTED-HEX>");
      expect(redactSensitive(`privkey=${key}`)).toBe("privkey=<REDACTED-HEX>");
      expect(redactSensitive(`{"preimage":"${key}"}`)).toBe('{"preimage":"<REDACTED-HEX>"}');
    });

    it("redacts long hex blobs (seeds, ciphertexts)", () => {
      const seed = "d".repeat(128);
      expect(redactSensitive(`txid=${seed}`)).toBe("txid=<REDACTED-HEX>");
    });

    it("redacts long base64 blobs (encrypted mnemonic ciphertext)", () => {
      // Avoid hex-only chars (a-f, 0-9) so the broader hex pattern doesn't
      // win the race; avoid `+` / `/` since the `\b` anchors don't span
      // non-word chars and would prevent any match at all.
      const b64 =
        "GHIJKLMNOPQRSTUVWXYZghijklmnopqrstuvwxyz0123456789GHIJKLMNOPQRSTUVWXYZghijklmnopqr==";
      const out = redactSensitive(`payload ${b64}`);
      expect(out).toContain("<REDACTED-B64>");
      expect(out).not.toContain("GHIJKLMNOP");
    });

    it("does NOT redact short hex strings that look like legitimate identifiers", () => {
      // 32 chars is below the 64-char threshold — these are common in error
      // codes, short ids, etc.
      const shortHex = "deadbeefcafebabe";
      expect(redactSensitive(`code ${shortHex}`)).toContain(shortHex);
    });
  });

  describe("Nostr / extended-key / WIF secret material", () => {
    it("redacts a bech32 nsec secret key", () => {
      const nsec = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
      const out = redactSensitive(`identity ${nsec} loaded`);
      expect(out).toContain("nsec1…<REDACTED>");
      expect(out).not.toContain("vl029mgpspedva");
    });

    it("redacts a nostr+walletconnect URI (carries the client secret)", () => {
      const uri =
        "nostr+walletconnect://b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4?relay=wss://relay.example&secret=71a8c14c";
      const out = redactSensitive(`connect ${uri}`);
      expect(out).toContain("nostr+walletconnect://<REDACTED>");
      expect(out).not.toContain("secret=71a8c14c");
    });

    it("drops connectionUri fields even when the pasted value is malformed", () => {
      const out = redactValue({ connectionUri: "opaque-client-secret-before-validation" });
      expect(out).toEqual({ connectionUri: "<REDACTED>" });
      expect(JSON.stringify(out)).not.toContain("opaque-client-secret");
    });

    it("drops LND macaroon and certificate fields before logs or diagnostics persist them", () => {
      const out = redactValue({
        baseUrl: "https://user:pass@lnd.example:8080/v1/getinfo?macaroon=secret#frag",
        macaroon: "aa".repeat(32),
        tlsCert: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
        certificate: "hex-der-certificate",
      });
      expect(out).toEqual({
        baseUrl: "https://lnd.example:8080/v1/getinfo",
        macaroon: "<REDACTED>",
        tlsCert: "<REDACTED>",
        certificate: "<REDACTED>",
      });
      expect(JSON.stringify(out)).not.toContain("user:pass");
      expect(JSON.stringify(out)).not.toContain("macaroon=secret");
      expect(JSON.stringify(out)).not.toContain("BEGIN CERTIFICATE");
    });

    it("drops payment preimage fields before logs or diagnostics persist them", () => {
      const out = redactValue({
        paymentHash: "public-correlation-id",
        preimage: "short-provider-preimage-that-pattern-redaction-would-miss",
        paymentPreimage: "alternate-preimage-field",
      });
      expect(out).toEqual({
        paymentHash: "public-correlation-id",
        preimage: "<REDACTED>",
        paymentPreimage: "<REDACTED>",
      });
      expect(JSON.stringify(out)).not.toContain("provider-preimage");
      expect(JSON.stringify(out)).not.toContain("alternate-preimage");
    });

    it("redacts a BIP32 extended private key (xprv)", () => {
      const xprv =
        "xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi";
      expect(redactSensitive(`root ${xprv}`)).toContain("<REDACTED-XPRV>");
    });

    it("redacts a WIF private key", () => {
      const wif = "L1aW4aubDFB7yfras2S1mav8r2ALkTVUyEHNw9eEjbVAuoeDmJ8K";
      expect(redactSensitive(`key ${wif} imported`)).toContain("<REDACTED-WIF>");
    });
  });

  describe("BIP39 mnemonics", () => {
    it("redacts a 12-word mnemonic", () => {
      const mnemonic =
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon";
      expect(redactSensitive(mnemonic)).toContain("<REDACTED-WORDS>");
      expect(redactSensitive(mnemonic)).not.toContain("abandon abandon abandon");
    });

    it("redacts a 24-word mnemonic", () => {
      const words = Array(24).fill("abandon").join(" ");
      expect(redactSensitive(words)).toBe("<REDACTED-WORDS>");
    });

    it("does NOT redact 11 or fewer consecutive words (sub-mnemonic)", () => {
      // 11 words shouldn't trigger — false-positive guard for normal prose.
      const elevenWords = Array(11).fill("hello").join(" ");
      expect(redactSensitive(elevenWords)).toBe(elevenWords);
    });
  });

  describe("idempotency", () => {
    it("is idempotent — passing redacted output through again is a no-op", () => {
      const original = "tx 0000000000000000000000000000000000000000000000000000000000000001 done";
      const once = redactSensitive(original);
      const twice = redactSensitive(once);
      expect(twice).toBe(once);
    });
  });

  describe("regression guards", () => {
    it("preserves surrounding text and only redacts the secret substring", () => {
      const out = redactSensitive("user paid bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq for tea");
      expect(out).toMatch(/^user paid /);
      expect(out).toMatch(/ for tea$/);
    });

    it("handles empty strings without throwing", () => {
      expect(redactSensitive("")).toBe("");
    });
  });
});

describe("redactValue", () => {
  it("redacts strings the same way redactSensitive does", () => {
    const blob = "a".repeat(128);
    const out = redactValue(`tx ${blob}`);
    expect(out).toBe(`tx <REDACTED-HEX>`);
  });

  it("passes primitives through unchanged", () => {
    expect(redactValue(null)).toBe(null);
    expect(redactValue(undefined)).toBe(undefined);
    expect(redactValue(42)).toBe(42);
    expect(redactValue(true)).toBe(true);
  });

  it("walks plain objects and redacts leaf strings", () => {
    const out = redactValue({
      label: "ok",
      address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
    }) as Record<string, unknown>;
    expect(out.label).toBe("ok");
    expect(out.address).toContain("bc1…<REDACTED>");
  });

  it("walks arrays and redacts each element", () => {
    const out = redactValue(["ok", "sp1qvk5gtwfxh39gwc8s48xeqkzv90za47ll9", 42]) as unknown[];
    expect(out[0]).toBe("ok");
    expect(out[1]).toContain("sp1…<REDACTED>");
    expect(out[2]).toBe(42);
  });

  it("drops known-secret keys outright regardless of value type", () => {
    const out = redactValue({
      mnemonic: "abandon abandon abandon abandon",
      password: "hunter2",
      passphrase: { nested: "still gone" },
      seed: ["a", "b"],
      privKey: "0xdeadbeef",
      secret: 12345,
      wif: true,
      xpriv: "xprv...",
      encryptionKey: "key",
      sessionKey: "k",
    }) as Record<string, unknown>;

    expect(out.mnemonic).toBe("<REDACTED>");
    expect(out.password).toBe("<REDACTED>");
    expect(out.passphrase).toBe("<REDACTED>");
    expect(out.seed).toBe("<REDACTED>");
    expect(out.privKey).toBe("<REDACTED>");
    expect(out.secret).toBe("<REDACTED>");
    expect(out.wif).toBe("<REDACTED>");
    expect(out.xpriv).toBe("<REDACTED>");
    expect(out.encryptionKey).toBe("<REDACTED>");
    expect(out.sessionKey).toBe("<REDACTED>");
  });

  it("matches secret keys case-insensitively", () => {
    const out = redactValue({
      MNEMONIC: "x",
      Password: "y",
      privatekey: "z",
    }) as Record<string, unknown>;
    expect(out.MNEMONIC).toBe("<REDACTED>");
    expect(out.Password).toBe("<REDACTED>");
    expect(out.privatekey).toBe("<REDACTED>");
  });

  it("matches secret field names in any case or separator style", () => {
    const hex = "e".repeat(64);
    const out = redactValue({
      seedPhrase: "short words",
      private_key: hex,
      "NOSTR-SECRET": "x",
      walletPassword: "hunter2",
      txid: hex,
      amount: 5,
    }) as Record<string, unknown>;
    expect(out.seedPhrase).toBe("<REDACTED>");
    expect(out.private_key).toBe("<REDACTED>");
    expect(out["NOSTR-SECRET"]).toBe("<REDACTED>");
    expect(out.walletPassword).toBe("<REDACTED>");
    expect(out.txid).toBe(hex);
    expect(out.amount).toBe(5);
  });

  it("redacts Error instances by cloning with scrubbed message + stack", () => {
    const e = new Error("failed paying bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq");
    e.stack = `Error: failed paying bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq\n    at foo`;
    const out = redactValue(e) as Error;
    expect(out).toBeInstanceOf(Error);
    expect(out.message).toContain("bc1…<REDACTED>");
    expect(out.message).not.toContain("bc1qar0srrr7xfkvy");
    expect(out.stack).toContain("bc1…<REDACTED>");
  });

  it("scrubs strings at depth 5 and drops objects it cannot inspect", () => {
    const deep = {
      a: { b: { c: { d: { text: "a".repeat(64), nested: [{ password: "qa-marker" }] } } } },
    };
    const out = redactValue(deep);
    expect(out).toEqual({
      a: { b: { c: { d: { text: "<REDACTED-HEX>", nested: "<REDACTED>" } } } },
    });
    expect(JSON.stringify(out)).not.toContain("qa-marker");
  });

  it("survives circular references without throwing", () => {
    type Cycle = { name: string; self?: Cycle };
    const root: Cycle = { name: "root" };
    root.self = root;
    expect(() => redactValue(root)).not.toThrow();
  });

  it("handles nested arrays of secret-keyed objects", () => {
    const out = redactValue({
      transactions: [
        { id: "1", mnemonic: "leak" },
        { id: "2", password: "leak" },
      ],
    }) as Record<string, Array<Record<string, unknown>>>;

    expect(out.transactions[0].id).toBe("1");
    expect(out.transactions[0].mnemonic).toBe("<REDACTED>");
    expect(out.transactions[1].id).toBe("2");
    expect(out.transactions[1].password).toBe("<REDACTED>");
  });
});

describe("node credentials", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJub2RlIn0.c2lnbmF0dXJlLXZhbHVl_-x";

  it("redacts a JWT in an error string and under its own key", () => {
    expect(redactSensitive(`401 for Bearer ${jwt} at /nodeinfo`)).toBe(
      "401 for Bearer <REDACTED-JWT> at /nodeinfo",
    );
    expect(redactValue({ jwt: "opaque", nodeUrl: "https://node.example/" })).toEqual({
      jwt: "<REDACTED>",
      nodeUrl: "https://node.example/",
    });
  });
});
