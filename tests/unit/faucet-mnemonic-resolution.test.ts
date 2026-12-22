import { afterEach, describe, expect, it } from "vitest";

import { resolveFaucetMnemonic } from "../integration-e2e/helpers/_helpers";

// All suites share the same faucet. A base64 value takes precedence over
// the plain environment variable, and legacy per-suite overrides are ignored.

const PHRASE = "abandon ".repeat(11) + "about";

afterEach(() => {
  delete process.env.FAUCET_MNEMONIC;
  delete process.env.FAUCET_MNEMONIC_B64;
  delete process.env.SPARK_FAUCET_MNEMONIC;
  delete process.env.ARKADE_FAUCET_MNEMONIC;
});

describe("resolveFaucetMnemonic", () => {
  it("decodes the base64 form", () => {
    process.env.FAUCET_MNEMONIC_B64 = Buffer.from(PHRASE, "utf8").toString("base64");
    expect(resolveFaucetMnemonic("liquid")).toBe(PHRASE);
  });

  it("tolerates trailing whitespace in the encoded value", () => {
    // `echo | base64` adds a newline; a CI variable pasted by hand often keeps it.
    const encoded = Buffer.from(`${PHRASE}\n`, "utf8").toString("base64");
    process.env.FAUCET_MNEMONIC_B64 = `  ${encoded}  `;
    expect(resolveFaucetMnemonic("liquid")).toBe(PHRASE);
  });

  it("accepts the plaintext form for local runs", () => {
    process.env.FAUCET_MNEMONIC = PHRASE;
    expect(resolveFaucetMnemonic("spark")).toBe(PHRASE);
  });

  it("prefers the maskable base64 form when both are set", () => {
    process.env.FAUCET_MNEMONIC = "wrong wrong wrong";
    process.env.FAUCET_MNEMONIC_B64 = Buffer.from(PHRASE, "utf8").toString("base64");
    expect(resolveFaucetMnemonic("arkade")).toBe(PHRASE);
  });

  it("ignores the retired per-suite overrides", () => {
    // These used to WIN over the shared value. If someone re-adds one as a CI
    // variable it must not silently redirect a suite to another wallet.
    process.env.SPARK_FAUCET_MNEMONIC = "some other wallet phrase entirely here now ok";
    process.env.ARKADE_FAUCET_MNEMONIC = "yet another wallet phrase entirely here ok";
    process.env.FAUCET_MNEMONIC = PHRASE;
    expect(resolveFaucetMnemonic("spark")).toBe(PHRASE);
    expect(resolveFaucetMnemonic("arkade")).toBe(PHRASE);
  });

  it("rejects a truncated base64 value instead of returning garbage", () => {
    // Mis-pasted base64 decodes to nonsense rather than throwing, which would
    // otherwise surface much later as an unfundable address.
    process.env.FAUCET_MNEMONIC_B64 = Buffer.from("abandon abandon", "utf8").toString("base64");
    expect(() => resolveFaucetMnemonic("liquid")).toThrow(/expected at least 12/);
  });

  it("names both variables when neither is set", () => {
    expect(() => resolveFaucetMnemonic("rgb-l1")).toThrow(/FAUCET_MNEMONIC_B64/);
    expect(() => resolveFaucetMnemonic("rgb-l1")).toThrow(/rgb-l1/);
  });
});
