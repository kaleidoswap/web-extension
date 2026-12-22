import { afterEach, describe, expect, it, vi } from "vitest";

import { handleWeblnMessage } from "@/background/webln-messages";
import type { WebappHandlerContext } from "@/background/webapp-handler-types";

describe("site-initiated LNURL-pay", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["alice@pay.example", "https://service.example/lnurlp/alice"])(
    "refuses redirects when a page asks to pay %s",
    async (lnurl) => {
      const fetchSpy = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      vi.stubGlobal("fetch", fetchSpy);

      await expect(
        handleWeblnMessage({
          type: "WEBLN_LNURL_PAY",
          params: { lnurl, amount: 21 },
          origin: "https://site.example",
          domain: "site.example",
        } as unknown as WebappHandlerContext),
      ).rejects.toThrow();

      expect(fetchSpy).toHaveBeenCalledOnce();
      expect(fetchSpy.mock.calls[0][1]).toEqual({ redirect: "error", credentials: "omit" });
    },
  );

  it("without an amount, asks for the minimum rounded up to whole sats", async () => {
    const fetchSpy = vi.fn(async (input: string | URL) => {
      if (String(input).includes("/.well-known/lnurlp/")) {
        return new Response(
          JSON.stringify({
            tag: "payRequest",
            callback: "https://svc.example/cb",
            minSendable: 1500,
            maxSendable: 1_500_000,
            metadata: JSON.stringify([["text/plain", "hi"]]),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      // Stop after the invoice request; only its amount matters here.
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      handleWeblnMessage({
        type: "WEBLN_LNURL_PAY",
        params: { lnurl: "alice@svc.example" },
        origin: "https://site.example",
        domain: "site.example",
      } as unknown as WebappHandlerContext),
    ).rejects.toThrow();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const callback = new URL(String(fetchSpy.mock.calls[1][0]));
    expect(callback.searchParams.get("amount")).toBe("2000");
  });
});
