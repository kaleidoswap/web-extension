import { describe, expect, it } from "vitest";
import {
  getDefaultRgbL1Proxy,
  isLegacyRgbL1Proxy,
  resolveRgbL1TransportEndpoints,
} from "@/lib/config";

describe("RGB-L1 transport endpoints", () => {
  it("defaults to a proxy protocol 1.0 endpoint", () => {
    expect(isLegacyRgbL1Proxy(getDefaultRgbL1Proxy("mutinynet"))).toBe(false);
  });

  it("recognizes the 0.2 proxies earlier versions stored", () => {
    expect(isLegacyRgbL1Proxy("rpcs://proxy.iriswallet.com/0.2/json-rpc")).toBe(true);
    expect(isLegacyRgbL1Proxy("rpcs://proxy.kaleidoswap.com/json-rpc")).toBe(true);
    expect(isLegacyRgbL1Proxy("rpcs://proxy.kaleidoswap.com/0.4/json-rpc")).toBe(false);
  });

  it("drops stored 0.2 proxies and falls back to the default when none is left", () => {
    expect(
      resolveRgbL1TransportEndpoints(["rpcs://proxy.iriswallet.com/0.2/json-rpc"], "mutinynet"),
    ).toEqual([getDefaultRgbL1Proxy("mutinynet")]);
    expect(resolveRgbL1TransportEndpoints(undefined, "mutinynet")).toEqual([
      getDefaultRgbL1Proxy("mutinynet"),
    ]);
  });

  it("keeps a user's own 1.0 proxy", () => {
    expect(
      resolveRgbL1TransportEndpoints(
        ["rpcs://proxy.iriswallet.com/0.2/json-rpc", "rpcs://my.proxy/json-rpc"],
        "signet",
      ),
    ).toEqual(["rpcs://my.proxy/json-rpc"]);
  });
});
