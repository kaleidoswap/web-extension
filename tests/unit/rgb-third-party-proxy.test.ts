import { describe, expect, it } from "vitest";
import { thirdPartyRgbProxies } from "@/lib/transfers/rgb-connection";

describe("third-party RGB proxies", () => {
  const own = "https://proxy-v1.kaleidoswap.com/json-rpc";

  it("trusts KaleidoSwap's proxies and the one set in Settings", () => {
    expect(
      thirdPartyRgbProxies(
        ["rpcs://proxy-v1.kaleidoswap.com/json-rpc", "rpcs://proxy.kaleidoswap.com/0.2/json-rpc"],
        own,
      ),
    ).toEqual([]);
    expect(
      thirdPartyRgbProxies(["rpc://my-proxy.example/json-rpc"], "http://my-proxy.example/json-rpc"),
    ).toEqual([]);
  });

  it("names every other proxy once, with its operator when known", () => {
    expect(
      thirdPartyRgbProxies(
        [
          "rpcs://proxy.iriswallet.com/0.2/json-rpc",
          "rpcs://PROXY.iriswallet.com/other",
          "rpcs://evil-kaleidoswap.com/json-rpc",
        ],
        own,
      ),
    ).toEqual([
      { host: "proxy.iriswallet.com", operator: "Iris Wallet" },
      { host: "evil-kaleidoswap.com", operator: null },
    ]);
  });

  it("reads the host like a URL parser and distrusts credentials or odd schemes", () => {
    for (const endpoint of [
      "rpcs://proxy-v1.kaleidoswap.com@evil.example/json-rpc",
      "rpcs://evil.example@proxy-v1.kaleidoswap.com/json-rpc",
      "rpcs://user:pass@proxy-v1.kaleidoswap.com/json-rpc",
      "ftp://proxy-v1.kaleidoswap.com/json-rpc",
      "not a url",
    ]) {
      expect(thirdPartyRgbProxies([endpoint], own)).not.toEqual([]);
    }
    // Shown exactly as written, so the user sees the credentials trick.
    expect(thirdPartyRgbProxies(["rpcs://proxy-v1.kaleidoswap.com@evil.example/x"], own)).toEqual([
      { host: "rpcs://proxy-v1.kaleidoswap.com@evil.example/x", operator: null },
    ]);
  });
});
