import { describe, it, expect } from "vitest";
import {
  PROTOCOL_CAPABILITIES,
  getProtocolCapabilities,
  protocolSupports,
} from "@/protocols/protocol-capabilities";
import type { ProtocolType } from "@/protocols/types/base";

describe("PROTOCOL_CAPABILITIES manifest", () => {
  it("declares a capability list for every protocol", () => {
    const protocols: ProtocolType[] = ["RGB_LN", "SPARK", "ARKADE", "BTC"];
    for (const p of protocols) {
      expect(Array.isArray(PROTOCOL_CAPABILITIES[p])).toBe(true);
    }
  });

  it("contains no duplicate capabilities per protocol", () => {
    for (const caps of Object.values(PROTOCOL_CAPABILITIES)) {
      expect(new Set(caps).size).toBe(caps.length);
    }
  });

  it("does not model provider-routed swaps as native adapter capabilities", () => {
    for (const caps of Object.values(PROTOCOL_CAPABILITIES)) {
      expect(caps).not.toContain("swap");
    }
  });

  it("scopes rgb-invoice to RGB only", () => {
    expect(protocolSupports("RGB_LN", "rgb-invoice")).toBe(true);
    expect(protocolSupports("SPARK", "rgb-invoice")).toBe(false);
    expect(protocolSupports("ARKADE", "rgb-invoice")).toBe(false);
  });

  it("scopes Arkade onboard/offboard to ARKADE only", () => {
    expect(protocolSupports("ARKADE", "arkade-onboard")).toBe(true);
    expect(protocolSupports("ARKADE", "arkade-offboard")).toBe(true);
    expect(protocolSupports("RGB_LN", "arkade-onboard")).toBe(false);
    expect(protocolSupports("SPARK", "arkade-offboard")).toBe(false);
  });

  it("scopes spark-transfer to SPARK only", () => {
    expect(protocolSupports("SPARK", "spark-transfer")).toBe(true);
    expect(protocolSupports("RGB_LN", "spark-transfer")).toBe(false);
  });
});

describe("getProtocolCapabilities", () => {
  it("returns the manifest entry for a known protocol", () => {
    expect(getProtocolCapabilities("RGB_LN")).toBe(PROTOCOL_CAPABILITIES.RGB_LN);
  });

  it("returns an empty list for an unknown protocol", () => {
    expect(getProtocolCapabilities("UNKNOWN" as ProtocolType)).toEqual([]);
  });
});
