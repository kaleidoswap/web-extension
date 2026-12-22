import { describe, expect, it } from "vitest";
import { plainFromWasm } from "@/protocols/rgb-l1/wasm-loader";

describe("RGB WASM message values", () => {
  it("preserves getter fields while converting nested bigint for Chrome JSON messaging", () => {
    class Issued {
      get assetId() {
        return "rgb:qa";
      }
      get issuedSupply() {
        return 1000n;
      }
      get balance() {
        return { settled: 1000n, future: 9007199254740993n };
      }
    }
    const asset = plainFromWasm(new Issued());
    expect(JSON.parse(JSON.stringify(asset))).toEqual({
      assetId: "rgb:qa",
      issuedSupply: 1000,
      balance: { settled: 1000, future: "9007199254740993" },
    });
  });
  it("normalizes the toJSON path too, without losing large integer precision", () => {
    const asset = plainFromWasm({
      toJSON: () => ({ assetId: "rgb:qa", issuedSupply: 18446744073709551615n }),
    });
    expect(JSON.parse(JSON.stringify(asset))).toEqual({
      assetId: "rgb:qa",
      issuedSupply: "18446744073709551615",
    });
  });
});
