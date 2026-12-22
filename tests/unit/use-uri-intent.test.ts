/**
 * URI intent classification — `classifyUriIntent` from useUriIntent.
 *
 * This used to test a hand-maintained *copy* of the hook's parsing logic,
 * "kept in sync by convention". That could pass while the real hook was
 * broken, so it now exercises the exported function directly; the hook's
 * remaining surface (storage/DOM sources, routing) is covered by
 * tests/unit/pending-uri.test.ts and tests/uri-intent.spec.ts.
 */

import { describe, expect, it } from "vitest";
import { classifyUriIntent } from "@/hooks/useUriIntent";

// Real bech32 LNURLs — `peekLnurlTag` decodes these and reads `tag`, so the
// routing below depends on the actual payload rather than an injected stub.
const LNURL_AUTH =
  "lnurl1dp68gurn8ghj7etcv9khqmr99e3k7mf0d3h82unv8a6xzeead3hkw6twye4nz0tyv4skgcn9v4nq3z3s5j";
const LNURL_WITHDRAW =
  "lnurl1dp68gurn8ghj7etcv9khqmr99e3k7mf0d3h82unv8a6xzeeawa5hg6rywfshw5n9w96k2um562vmcd";
const LNURL_PAY = "lnurl1dp68gurn8ghj7etcv9khqmr99e3k7mf0d3h82unv9acxz7gk6wc8d";

describe("classifyUriIntent — bitcoin", () => {
  it("detects an onchain address", () => {
    const result = classifyUriIntent("bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
    expect(result.type).toBe("bitcoin-onchain");
    expect(result.payload?.address).toBe("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
  });

  it("carries the BIP-21 amount through", () => {
    const result = classifyUriIntent(
      "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.00005",
    );
    expect(result.type).toBe("bitcoin-onchain");
    expect(result.payload?.amount).toBe(0.00005);
  });

  it("prefers the embedded BOLT-11 in a unified BIP-21 URI", () => {
    const result = classifyUriIntent(
      "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?lightning=lnbc100n1ptest123",
    );
    expect(result.type).toBe("lightning-payment");
    expect(result.payload?.invoice).toBe("lnbc100n1ptest123");
  });
});

describe("classifyUriIntent — lightning", () => {
  it("detects BOLT-11 via the lightning: scheme", () => {
    expect(classifyUriIntent("lightning:lnbc100n1ptest123").type).toBe("lightning-payment");
  });

  it("detects BOLT-11 via the web+lightning: scheme", () => {
    expect(classifyUriIntent("web+lightning:lnbc100n1ptest123").type).toBe("lightning-payment");
  });

  it("detects signet/test-chain BOLT-11 prefixes", () => {
    expect(classifyUriIntent("lightning:lnsb100n1ptest123").type).toBe("lightning-payment");
    expect(classifyUriIntent("web+lightning:lntb100n1ptest123").type).toBe("lightning-payment");
    expect(classifyUriIntent("lightning:lnbcrt100n1ptest123").type).toBe("lightning-payment");
  });
});

describe("classifyUriIntent — LNURL", () => {
  it("routes a tag=login LNURL to auth", () => {
    expect(classifyUriIntent(`lnurl:${LNURL_AUTH}`).type).toBe("lnurl-auth");
  });

  it("routes a tag=withdrawRequest LNURL to withdraw", () => {
    expect(classifyUriIntent(`lnurl:${LNURL_WITHDRAW}`).type).toBe("lnurl-withdraw");
  });

  it("routes an untagged LNURL to pay", () => {
    expect(classifyUriIntent(`lnurl:${LNURL_PAY}`).type).toBe("lnurl");
  });

  it("applies the same tag routing under the lightning: scheme", () => {
    expect(classifyUriIntent(`lightning:${LNURL_AUTH}`).type).toBe("lnurl-auth");
    expect(classifyUriIntent(`web+lightning:${LNURL_WITHDRAW}`).type).toBe("lnurl-withdraw");
  });

  it("lnurlw: always maps to lnurl-withdraw", () => {
    const result = classifyUriIntent("lnurlw:some-bech32-value");
    expect(result.type).toBe("lnurl-withdraw");
    expect(result.payload?.lnurl).toBe("some-bech32-value");
  });

  it("lnurlp: always maps to lnurl (pay)", () => {
    const result = classifyUriIntent("lnurlp:some-bech32-value");
    expect(result.type).toBe("lnurl");
    expect(result.payload?.lnurl).toBe("some-bech32-value");
  });

  it("preserves the lnurl value in the payload", () => {
    expect(classifyUriIntent(`lnurl:${LNURL_AUTH}`).payload?.lnurl).toBe(LNURL_AUTH);
  });
});

describe("classifyUriIntent — unknown", () => {
  it("returns unknown for unrecognised schemes", () => {
    expect(classifyUriIntent("ftp://example.com").type).toBe("unknown");
  });

  it("returns unknown rather than throwing on a malformed lnurl", () => {
    expect(classifyUriIntent("lnurl:not-a-bech32-string").type).toBe("unknown");
  });

  it("always echoes the input URI back", () => {
    expect(classifyUriIntent("ftp://example.com").uri).toBe("ftp://example.com");
  });
});
