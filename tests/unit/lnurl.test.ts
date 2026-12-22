import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bech32 } from "@scure/base";

vi.mock("@/lib/transfers/bolt11", () => ({
  getInvoiceDescriptionHash: vi.fn(),
  getInvoiceDescription: vi.fn(),
  getInvoiceAmountMsat: vi.fn(),
}));

import {
  decodeLnurlBech32,
  isLnurl,
  isLocalNetworkHost,
  isLightningAddress,
  lnurlPayDisplayData,
  lnurlPayFixedAmountSat,
  lnurlPayLimitsSat,
  normalizeLnurlInput,
  parseNodeUri,
  parseSuccessAction,
  performLnurlAuth,
  requestLnurlChannel,
  requestLnurlPayInvoice,
  requestLnurlWithdraw,
  resolveLnurlAuth,
  resolveLnurlChannel,
  resolveLnurlPayParams,
  LnurlUnreachableError,
  resolveLnurlWithdraw,
} from "@/lib/transfers/lnurl";
import {
  getInvoiceAmountMsat,
  getInvoiceDescription,
  getInvoiceDescriptionHash,
} from "@/lib/transfers/bolt11";

const mockedDescriptionHash = vi.mocked(getInvoiceDescriptionHash);
const mockedDescription = vi.mocked(getInvoiceDescription);
const mockedInvoiceAmount = vi.mocked(getInvoiceAmountMsat);

function encodeLnurl(url: string): string {
  return bech32.encode("lnurl", bech32.toWords(new TextEncoder().encode(url)), 2048);
}

function mockFetchOnce(body: unknown, status = 200, redirectedTo?: string) {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    redirected: redirectedTo !== undefined,
    url: redirectedTo ?? "",
    json: vi.fn().mockResolvedValue(body),
  };
  return vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response as unknown as Response);
}

describe("lnurl", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    mockedDescriptionHash.mockReset();
    mockedDescription.mockReset();
    mockedInvoiceAmount.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("isLnurl", () => {
    it("identifies lnurl1 bech32 strings", () => {
      expect(isLnurl("lnurl1dp68gurn8ghj7mrww4exctt")).toBe(true);
      expect(isLnurl("LNURL1DP68GURN8GHJ7MRW")).toBe(true);
    });

    it("identifies lightning: prefixed LNURL strings", () => {
      expect(isLnurl("lightning:lnurl1dp68gurn8ghj7mrww4exctt")).toBe(true);
      expect(isLnurl("LIGHTNING:LNURL1DP68GURN")).toBe(true);
    });

    it("identifies lnurl URI and URL-ish LNURL inputs", () => {
      expect(isLnurl("lnurl:lnurl1dp68gurn8ghj7mrww4exctt")).toBe(true);
      expect(isLnurl("lnurlp:example.com/alice")).toBe(true);
      expect(isLnurl("lnurlw:https://example.com/withdraw/abc")).toBe(true);
      expect(isLnurl("example.com/.well-known/lnurlp/alice")).toBe(true);
    });

    it("rejects non-LNURL strings", () => {
      expect(isLnurl("lnbc1pvjluez")).toBe(false);
      expect(isLnurl("user@example.com")).toBe(false);
      expect(isLnurl("bc1qw508d6")).toBe(false);
      expect(isLnurl("")).toBe(false);
    });
  });

  describe("isLightningAddress", () => {
    it("identifies valid Lightning addresses", () => {
      expect(isLightningAddress("user@example.com")).toBe(true);
      expect(isLightningAddress("alice@getalby.com")).toBe(true);
      expect(isLightningAddress("test.user@domain.org")).toBe(true);
    });

    it("rejects non-Lightning-address strings", () => {
      expect(isLightningAddress("lnbc1pvjluez")).toBe(false);
      expect(isLightningAddress("notanemail")).toBe(false);
      expect(isLightningAddress("@domain.com")).toBe(false);
    });
  });

  describe("decodeLnurlBech32", () => {
    // Valid bech32 encoding of "https://service.com/api?q=3fc3645b439ce8e7"
    const VALID_LNURL =
      "lnurl1dp68gurn8ghj7um9wfmxjcm99e3k7mf0v9cxj0m385ekvcenxc6r2c35xvukxefcv5ms47h9zs";

    it("decodes a bech32-encoded LNURL to a URL", () => {
      const url = decodeLnurlBech32(VALID_LNURL);
      expect(url).toBe("https://service.com/api?q=3fc3645b439ce8e7");
    });

    it("strips lightning: prefix before decoding", () => {
      const direct = decodeLnurlBech32(VALID_LNURL);
      const prefixed = decodeLnurlBech32(`lightning:${VALID_LNURL}`);
      expect(direct).toBe(prefixed);
    });

    it("throws on invalid bech32 strings", () => {
      expect(() => decodeLnurlBech32("notabech32string")).toThrow();
    });

    it("normalizes lnurl schemes and direct URLs to HTTPS callback URLs", () => {
      expect(decodeLnurlBech32("lnurlp:example.com/alice")).toBe("https://example.com/alice");
      expect(decodeLnurlBech32("lnurlw:https://example.com/withdraw/abc")).toBe(
        "https://example.com/withdraw/abc",
      );
      expect(decodeLnurlBech32("example.com/.well-known/lnurlp/alice")).toBe(
        "https://example.com/.well-known/lnurlp/alice",
      );
    });
  });

  describe("normalizeLnurlInput", () => {
    it("treats lightning-prefixed Lightning addresses as pay inputs", () => {
      expect(normalizeLnurlInput("lightning:alice@example.com")).toEqual({
        kind: "lightning-address",
        value: "alice@example.com",
      });
    });

    it("keeps bech32 LNURLs distinct from URL inputs", () => {
      expect(normalizeLnurlInput("lnurl:LNURL1DP68GURN8GHJ7MRW")).toEqual({
        kind: "bech32",
        value: "LNURL1DP68GURN8GHJ7MRW",
      });
    });
  });

  describe("LNURL-pay limits in sats", () => {
    it("converts the msat range for display, min up and max down", () => {
      expect(lnurlPayLimitsSat({ min: 1000, max: 500_000_000 })).toEqual({
        minSat: 1,
        maxSat: 500_000,
      });
      expect(lnurlPayLimitsSat({ min: 1500, max: 2_999_999 })).toEqual({
        minSat: 2,
        maxSat: 2_999,
      });
    });

    it("hands WithdrawAmountInput sats, keeping the description", () => {
      const resolved = {
        kind: "lightning-address",
        input: "someone@example.com",
        params: { min: 1000, max: 500_000_000, description: "tip jar" },
      } as any;
      expect(lnurlPayDisplayData(resolved)).toEqual({
        params: { min: 1, max: 500_000, description: "tip jar" },
      });
    });

    it("pre-fills a fixed amount in sats, not msat", () => {
      expect(lnurlPayFixedAmountSat({ min: 21_000, max: 21_000 })).toBe(21);
      expect(lnurlPayFixedAmountSat({ min: 1000, max: 500_000_000 })).toBeNull();
      expect(lnurlPayFixedAmountSat({ min: 500, max: 500 })).toBeNull();
    });
  });

  describe("requestLnurlPayInvoice", () => {
    const resolved = {
      kind: "lnurl-pay",
      input: "lnurl1example",
      _callbackUrl: "https://service.example/callback",
      params: {
        callback: "https://service.example/callback",
        min: 1000,
        max: 100000,
        metadataHash: "expected-hash",
        description: "Pay to Wallet of Satoshi user: someone",
        commentAllowed: 5,
      },
    } as any;

    it("requests an invoice, verifies the metadata hash and amount, and surfaces successAction", async () => {
      mockedDescriptionHash.mockReturnValue("expected-hash");
      mockedInvoiceAmount.mockReturnValue(21000);
      const fetchSpy = mockFetchOnce({
        pr: "lnbc210n1fixture",
        successAction: { tag: "message", message: "paid" },
      });

      const invoice = await requestLnurlPayInvoice(resolved, 21, "hello world");

      expect(fetchSpy).toHaveBeenCalledOnce();
      const callbackUrl = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(callbackUrl.searchParams.get("amount")).toBe("21000");
      expect(callbackUrl.searchParams.get("comment")).toBe("hello");
      expect(invoice).toEqual({
        paymentRequest: "lnbc210n1fixture",
        paymentHash: "",
        amountMsat: 21000,
        successAction: { tag: "message", message: "paid" },
      });
    });

    it("fetches the pay callback without following redirects", async () => {
      mockedDescriptionHash.mockReturnValue("expected-hash");
      mockedInvoiceAmount.mockReturnValue(21000);
      const fetchSpy = mockFetchOnce({ pr: "lnbc210n1fixture" });

      await requestLnurlPayInvoice(resolved, 21);

      expect(fetchSpy.mock.calls[0][1]).toEqual({ redirect: "error", credentials: "omit" });
    });

    it.each([
      "http://localhost:3001/invoice",
      "https://192.168.1.1/cb",
      "https://10.0.0.5/cb",
      "https://[fd00::1]/cb",
    ])("refuses a public service whose pay callback points at %s", async (callback) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const local = {
        ...resolved,
        input: encodeLnurl("https://service.example/lnurlp"),
        _callbackUrl: callback,
        params: { ...resolved.params, callback },
      };

      await expect(requestLnurlPayInvoice(local, 21)).rejects.toThrow(
        "must not point to a local or private network host",
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it.each([
      "http://localhost",
      "https://127.1",
      "https://[::1]",
      "https://[::ffff:7f00:1]",
      "https://printer",
      "https://169.254.1.1",
      "https://10.1.2.3",
    ])("checks %s before the first request", async (target) => {
      const spy = vi.spyOn(globalThis, "fetch");
      await expect(resolveLnurlPayParams(encodeLnurl(target))).rejects.toThrow(/local or private/);
      expect(spy).not.toHaveBeenCalled();
    });

    it("refuses a resolved pay request whose callback points at a private host", async () => {
      mockFetchOnce({
        tag: "payRequest",
        callback: "https://192.168.1.1/cb",
        minSendable: 1000,
        maxSendable: 2000,
        metadata: '[["text/plain","x"]]',
      });

      await expect(
        resolveLnurlPayParams(encodeLnurl("https://service.example/lnurlp")),
      ).rejects.toThrow("must not point to a local or private network host");
    });

    it.each([
      ["pay", () => resolveLnurlPayParams(encodeLnurl("https://service.example/lnurlp"))],
      ["withdraw", () => resolveLnurlWithdraw(encodeLnurl("https://service.example/withdraw"))],
      ["channel", () => resolveLnurlChannel(encodeLnurl("https://service.example/channel"))],
      ["auth", () => resolveLnurlAuth(encodeLnurl("https://service.example/auth"))],
    ])("refuses redirects on the LNURL-%s endpoint", async (_tag, resolve) => {
      const fetchSpy = mockFetchOnce({ status: "ERROR", reason: "stop" });

      await expect(resolve()).rejects.toThrow("stop");
      expect(fetchSpy.mock.calls[0][1]).toEqual({ redirect: "error", credentials: "omit" });
    });

    it("refuses invoices whose description hash does not match LNURL metadata", async () => {
      mockedDescriptionHash.mockReturnValue("wrong-hash");
      mockedInvoiceAmount.mockReturnValue(21000);
      mockFetchOnce({ pr: "lnbc210n1fixture" });

      await expect(requestLnurlPayInvoice(resolved, 21)).rejects.toThrow(
        "description hash does not match",
      );
    });

    // Wallet of Satoshi (and other large services) send a plain `d` description
    // instead of the `h` hash LUD-06 asks for. Accept it when it matches the
    // text/plain metadata we were served — refusing locks users out of paying
    // some of the most widely used Lightning addresses.
    it("accepts a plain description that matches the LNURL metadata", async () => {
      mockedDescriptionHash.mockReturnValue(null);
      mockedDescription.mockReturnValue("Pay to Wallet of Satoshi user: someone");
      mockedInvoiceAmount.mockReturnValue(21000);
      mockFetchOnce({ pr: "lnbc210n1fixture" });

      const invoice = await requestLnurlPayInvoice(resolved, 21);
      expect(invoice.paymentRequest).toBe("lnbc210n1fixture");
    });

    it("refuses a plain description that does not match the LNURL metadata", async () => {
      mockedDescriptionHash.mockReturnValue(null);
      mockedDescription.mockReturnValue("Pay to someone else entirely");
      mockedInvoiceAmount.mockReturnValue(21000);
      mockFetchOnce({ pr: "lnbc210n1fixture" });

      await expect(requestLnurlPayInvoice(resolved, 21)).rejects.toThrow(
        "missing description hash",
      );
    });

    it("refuses invoices carrying neither a description hash nor a description", async () => {
      mockedDescriptionHash.mockReturnValue(null);
      mockedDescription.mockReturnValue(null);
      mockedInvoiceAmount.mockReturnValue(21000);
      mockFetchOnce({ pr: "lnbc210n1fixture" });

      await expect(requestLnurlPayInvoice(resolved, 21)).rejects.toThrow(
        "missing description hash",
      );
    });

    it("refuses invoices whose BOLT-11 amount does not match the requested amount", async () => {
      mockedDescriptionHash.mockReturnValue("expected-hash");
      mockedInvoiceAmount.mockReturnValue(22000);
      mockFetchOnce({ pr: "lnbc220n1fixture" });

      await expect(requestLnurlPayInvoice(resolved, 21)).rejects.toThrow(
        "invoice amount (22000 msat) does not match requested (21000 msat)",
      );
    });

    // `getInvoiceAmountMsat` returns null both for a genuinely amountless
    // invoice and for any HRP it cannot parse. Treating "unknown" as "matches"
    // would let a malicious service return an invoice the local parser can't
    // read but the paying node can — bypassing the amount cap entirely, and on
    // the allowance path doing so with no confirmation prompt. LUD-06 requires
    // the invoice amount to equal the requested amount, so refusing is correct.
    it("refuses invoices whose amount cannot be determined", async () => {
      mockedDescriptionHash.mockReturnValue("expected-hash");
      mockedInvoiceAmount.mockReturnValue(null);
      mockFetchOnce({ pr: "lnbc1amountless" });

      await expect(requestLnurlPayInvoice(resolved, 21)).rejects.toThrow(
        "amount could not be determined",
      );
    });
  });

  describe("parseSuccessAction", () => {
    it("accepts message, https URL, and AES success actions", () => {
      expect(parseSuccessAction({ tag: "message", message: "thanks" })).toEqual({
        tag: "message",
        message: "thanks",
      });
      expect(
        parseSuccessAction({
          tag: "url",
          description: "receipt",
          url: "https://service.example/receipt",
        }),
      ).toEqual({
        tag: "url",
        description: "receipt",
        url: "https://service.example/receipt",
      });
      expect(
        parseSuccessAction({
          tag: "aes",
          description: "secret",
          ciphertext: "abc",
          iv: "def",
        }),
      ).toEqual({ tag: "aes", description: "secret", ciphertext: "abc", iv: "def" });
    });

    it("rejects non-https URL success actions", () => {
      expect(
        parseSuccessAction({
          tag: "url",
          description: "receipt",
          url: "http://service.example/receipt",
        }),
      ).toBeUndefined();
    });
  });

  describe("LNURL-auth", () => {
    it("resolves query-string login challenges without fetching first", async () => {
      const lnurl = encodeLnurl(
        "https://auth.example/login?tag=login&k1=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      );

      const resolved = await resolveLnurlAuth(lnurl);

      expect(resolved).toEqual({
        tag: "loginRequest",
        host: "auth.example",
        k1: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        url: "https://auth.example/login?tag=login&k1=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("performs auth by appending sig and key to the original URL", async () => {
      const fetchSpy = mockFetchOnce({ status: "OK" });
      const resolved = {
        tag: "loginRequest",
        host: "auth.example",
        k1: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        url: "https://auth.example/login?tag=login&k1=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      } as const;

      await performLnurlAuth(resolved, new Uint8Array(32).fill(1));

      const callbackUrl = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(callbackUrl.searchParams.get("tag")).toBe("login");
      expect(callbackUrl.searchParams.get("k1")).toBe(resolved.k1);
      expect(callbackUrl.searchParams.get("sig")).toMatch(/^[0-9a-f]+$/);
      expect(callbackUrl.searchParams.get("key")).toMatch(/^[0-9a-f]{66}$/);
      // LUD-04 callback params only — no non-standard extras a strict verifier
      // (e.g. bitrefill) could reject.
      expect(callbackUrl.searchParams.get("t")).toBeNull();
    });

    const AUTH_RESOLVED = {
      tag: "loginRequest",
      host: "auth.example",
      k1: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      url: "https://auth.example/login?tag=login&k1=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    } as const;

    it("treats a 2xx response without {status:'OK'} as success (e.g. LN Markets)", async () => {
      // Service returns a bare 2xx with no canonical body — login still worked.
      mockFetchOnce(null);
      await expect(
        performLnurlAuth(AUTH_RESOLVED, new Uint8Array(32).fill(1)),
      ).resolves.toBeUndefined();
    });

    it("throws on an explicit {status:'ERROR'} with the service reason", async () => {
      mockFetchOnce({ status: "ERROR", reason: "bad signature" });
      await expect(performLnurlAuth(AUTH_RESOLVED, new Uint8Array(32).fill(1))).rejects.toThrow(
        "bad signature",
      );
    });

    it("throws on a non-2xx response", async () => {
      mockFetchOnce(null, 500);
      await expect(performLnurlAuth(AUTH_RESOLVED, new Uint8Array(32).fill(1))).rejects.toThrow(
        /500/,
      );
    });
  });

  describe("LNURL-withdraw", () => {
    it("resolves withdraw parameters and calls the callback with k1 and invoice", async () => {
      const k1 = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
      mockFetchOnce({
        tag: "withdrawRequest",
        callback: "https://withdraw.example/callback",
        k1,
        minWithdrawable: 1000,
        maxWithdrawable: 2000,
        defaultDescription: "withdraw test",
      });

      const resolved = await resolveLnurlWithdraw(encodeLnurl("https://withdraw.example/lnurlw"));

      expect(resolved).toMatchObject({
        tag: "withdrawRequest",
        callback: "https://withdraw.example/callback",
        k1,
        minWithdrawable: 1000,
        maxWithdrawable: 2000,
        defaultDescription: "withdraw test",
      });

      const callbackSpy = mockFetchOnce({ status: "OK" });
      await requestLnurlWithdraw(resolved, "lnbc1withdraw", 1000);

      const callbackUrl = new URL(callbackSpy.mock.calls.at(-1)?.[0] as string);
      expect(callbackUrl.searchParams.get("k1")).toBe(k1);
      expect(callbackUrl.searchParams.get("pr")).toBe("lnbc1withdraw");
    });

    it("refuses a withdraw callback on a private host", async () => {
      mockFetchOnce({
        tag: "withdrawRequest",
        callback: "https://10.1.2.3/withdraw",
        k1: "c".repeat(64),
        minWithdrawable: 1000,
        maxWithdrawable: 2000,
      });

      await expect(
        resolveLnurlWithdraw(encodeLnurl("https://withdraw.example/lnurlw")),
      ).rejects.toThrow("must not point to a local or private network host");
    });
  });

  describe("LNURL-channel", () => {
    it("parses node URIs and calls channel callbacks with local pubkey and private flag", async () => {
      const peerPubkey = `02${"d".repeat(64)}`;
      const localPubkey = `03${"e".repeat(64)}`;
      const k1 = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

      expect(parseNodeUri(`${peerPubkey}@127.0.0.1:9735`)).toEqual({
        pubkey: peerPubkey,
        host: "127.0.0.1",
        port: 9735,
      });

      mockFetchOnce({
        tag: "channelRequest",
        callback: "https://channel.example/callback",
        k1,
        uri: `${peerPubkey}@node.example:9735`,
      });
      const resolved = await resolveLnurlChannel(encodeLnurl("https://channel.example/lnurlc"));

      expect(resolved.peer).toEqual({ pubkey: peerPubkey, host: "node.example", port: 9735 });
      expect(resolved.uri).toBe(`${peerPubkey}@node.example:9735`);

      const callbackSpy = mockFetchOnce({ status: "OK" });
      await requestLnurlChannel(resolved, localPubkey, { private: true });

      const callbackUrl = new URL(callbackSpy.mock.calls.at(-1)?.[0] as string);
      expect(callbackUrl.searchParams.get("k1")).toBe(k1);
      expect(callbackUrl.searchParams.get("remoteid")).toBe(localPubkey);
      expect(callbackUrl.searchParams.get("private")).toBe("1");
    });

    it.each(["127.1", "0x7f.1", "017700000001"])("reads the node host %s as loopback", (host) => {
      expect(parseNodeUri(`02${"d".repeat(64)}@${host}:9735`).host).toBe("127.0.0.1");
    });

    it("rejects node URIs whose host carries URL syntax", () => {
      expect(() => parseNodeUri(`02${"d".repeat(64)}@a@127.0.0.1:9735`)).toThrow(
        "Invalid node URI host",
      );
      expect(() => parseNodeUri(`02${"d".repeat(64)}@node.example/x:9735`)).toThrow(
        "Invalid node URI host",
      );
    });

    it("refuses a public service that points the channel at a private node", async () => {
      mockFetchOnce({
        tag: "channelRequest",
        callback: "https://channel.example/callback",
        k1: "f".repeat(64),
        uri: `02${"d".repeat(64)}@192.168.1.20:9735`,
      });

      await expect(
        resolveLnurlChannel(encodeLnurl("https://channel.example/lnurlc")),
      ).rejects.toThrow("must not be on a local or private network host");

      mockFetchOnce({
        tag: "channelRequest",
        callback: "https://channel.example/callback",
        k1: "f".repeat(64),
        uri: `02${"d".repeat(64)}@127.1:9735`,
      });

      await expect(
        resolveLnurlChannel(encodeLnurl("https://channel.example/lnurlc")),
      ).rejects.toThrow("must not be on a local or private network host");
    });
  });

  describe("Lightning address", () => {
    const payRequest = {
      tag: "payRequest",
      callback: "https://pay.example/cb/alice",
      minSendable: 1000,
      maxSendable: 2000,
      metadata: '[["text/plain","alice"]]',
    };

    it("refuses redirects on every Lightning address lookup", async () => {
      const fetchSpy = mockFetchOnce(payRequest);

      const resolved = await resolveLnurlPayParams("Alice@Pay.Example");

      expect(fetchSpy.mock.calls[0]).toEqual([
        "https://pay.example/.well-known/lnurlp/alice",
        { redirect: "error", credentials: "omit" },
      ]);
      expect(resolved).toMatchObject({
        kind: "lightning-address",
        input: "Alice@Pay.Example",
        _callbackUrl: "https://pay.example/cb/alice",
      });
    });

    it("refuses an unexpectedly redirected lookup before parsing the body", async () => {
      const json = vi.fn();
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce({ redirected: true, ok: true, json } as unknown as Response);
      await expect(resolveLnurlPayParams("alice@pay.example")).rejects.toThrow();
      expect(spy).toHaveBeenCalledWith("https://pay.example/.well-known/lnurlp/alice", {
        redirect: "error",
        credentials: "omit",
      });
      expect(json).not.toHaveBeenCalled();
    });

    it("resolves a .onion Lightning address over HTTP", async () => {
      const onion = "pay2bdekvhscw6qwlsgdzqkxmqjzz6mjbuzbk2ewqdcuy4rfhghbjjad.onion";
      const fetchSpy = mockFetchOnce({ ...payRequest, callback: `http://${onion}/cb/alice` });

      const resolved = await resolveLnurlPayParams(`alice@${onion}`);

      expect(fetchSpy.mock.calls[0][0]).toBe(`http://${onion}/.well-known/lnurlp/alice`);
      expect(resolved._callbackUrl).toBe(`http://${onion}/cb/alice`);
    });

    it("refuses a Lightning address whose callback points at a private host", async () => {
      mockFetchOnce({ ...payRequest, callback: "http://localhost:3001/invoice" });

      await expect(resolveLnurlPayParams("alice@pay.example")).rejects.toThrow(
        "must not point to a local or private network host",
      );
    });

    it("reports an unreachable Lightning address", async () => {
      mockFetchOnce({}, 404);

      await expect(resolveLnurlPayParams("alice@pay.example")).rejects.toThrow(
        "Could not resolve Lightning address: alice@pay.example",
      );
    });

    it("marks a host that answered with an error as unreachable, with its status", async () => {
      mockFetchOnce({}, 404);

      const err = await resolveLnurlPayParams("alice@pay.example").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LnurlUnreachableError);
      expect(err).toMatchObject({ host: "pay.example", status: 404 });
    });

    it("marks a network failure as unreachable, without a status", async () => {
      vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));

      const err = await resolveLnurlPayParams("alice@pay.example").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LnurlUnreachableError);
      expect(err).toMatchObject({ host: "pay.example", status: undefined });
    });

    it("does not treat a service error reply as unreachable", async () => {
      mockFetchOnce({ status: "ERROR", reason: "user not found" });

      const err = await resolveLnurlPayParams("alice@pay.example").catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(LnurlUnreachableError);
      expect((err as Error).message).toBe("user not found");
    });
  });
});

describe("isLocalNetworkHost", () => {
  it("flags loopback, private and link-local literals", () => {
    for (const host of [
      "localhost",
      "node.localhost",
      "printer.local",
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "[::1]",
      "::ffff:127.0.0.1",
      "fd12::1",
      "fe80::1",
      "localhost.",
      "printer.local.",
      "router.lan",
      "metadata.google.internal",
      "nas.home.arpa",
      "router",
      "::7f00:1",
      "64:ff9b::a00:1",
      "fec0::1",
    ]) {
      expect(isLocalNetworkHost(host), host).toBe(true);
    }
  });

  it("leaves public hosts alone", () => {
    for (const host of [
      "example.com",
      "8.8.8.8",
      "172.32.0.1",
      "100.128.0.1",
      "2001:db8::1",
      "fe.example",
    ]) {
      expect(isLocalNetworkHost(host), host).toBe(false);
    }
  });
});
