import { describe, expect, it, vi } from "vitest";

import { connectRgbLnHttp, withRlnPrivilegedOps } from "@/background/rgb-ln-http-connect";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";
import {
  checkRlnMakerNetworkCompatibility,
  normalizeRlnNetwork,
  RlnMakerNetworkMismatchError,
} from "@/lib/wallet/rln-maker-network";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { RgbConfig } from "@/protocols/types/rgb";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("normalizeRlnNetwork", () => {
  it.each([
    ["Regtest", "regtest"],
    ["signet", "signet"],
    ["SignetCustom", "signetcustom"],
    ["signet-custom", "signetcustom"],
    ["mutinynet", "signetcustom"],
    ["Testnet", "testnet"],
    ["Testnet4", "testnet4"],
  ])("normalizes %s to %s", (raw, expected) => {
    expect(normalizeRlnNetwork(raw)).toBe(expected);
  });
});

describe("checkRlnMakerNetworkCompatibility", () => {
  it("rejects a Regtest node paired with a Signet maker", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/networkinfo")) return jsonResponse({ network: "Regtest" });
      return jsonResponse({ network: "signetcustom", assets: [] });
    });

    const promise = checkRlnMakerNetworkCompatibility({
      nodeUrl: "http://localhost:3001",
      makerUrl: "https://api.signet.kaleidoswap.com",
      fetchImpl,
    });

    await expect(promise).rejects.toMatchObject({
      name: "RlnMakerNetworkMismatchError",
      nodeNetwork: "regtest",
      makerNetwork: "signetcustom",
    });
    await expect(promise).rejects.toThrow(
      "RLN node is on Regtest, but the maker is on SignetCustom",
    );
  });

  it("authenticates the node compatibility probe with Authorization Bearer", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith("/networkinfo")) {
        return request.headers.get("Authorization") === "Bearer node-secret"
          ? jsonResponse({ network: "SignetCustom" })
          : jsonResponse({ error: "unauthorized" }, 401);
      }
      return jsonResponse({ network: "signetcustom", assets: [] });
    });

    await expect(
      checkRlnMakerNetworkCompatibility({
        nodeUrl: "http://localhost:3001/",
        makerUrl: "https://api.signet.kaleidoswap.com/",
        nodeJwt: "node-secret",
        makerApiKey: "maker-secret",
        timeoutMs: 100,
        fetchImpl,
      }),
    ).resolves.toEqual({ nodeNetwork: "signetcustom", makerNetwork: "signetcustom" });

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://localhost:3001/networkinfo",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer node-secret" }),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.signet.kaleidoswap.com/api/v1/market/assets?limit=1",
      expect.objectContaining({
        headers: { Authorization: "Bearer maker-secret" },
      }),
    );
  });

  it("never sends the node token to an anonymous maker probe", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).endsWith("/networkinfo")
        ? jsonResponse({ network: "Regtest" })
        : jsonResponse({ network: "regtest", assets: [] }),
    );

    await checkRlnMakerNetworkCompatibility({
      nodeUrl: "http://localhost:3001",
      makerUrl: "https://maker.example",
      nodeJwt: "node-secret",
      fetchImpl,
    });

    const nodeCall = fetchImpl.mock.calls.find(([input]) => String(input).endsWith("/networkinfo"));
    const makerCall = fetchImpl.mock.calls.find(([input]) =>
      String(input).includes("maker.example"),
    );
    expect(nodeCall?.[1]?.headers).toEqual({ Authorization: "Bearer node-secret" });
    expect(makerCall?.[1]?.headers).toEqual({});
    expect(JSON.stringify(makerCall)).not.toContain("node-secret");
  });

  it.each([
    ["Signet", "SignetCustom"],
    ["Testnet", "Testnet4"],
  ])("rejects distinct test chains: %s node vs %s maker", async (nodeNetwork, makerNetwork) => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).endsWith("/networkinfo")
        ? jsonResponse({ network: nodeNetwork })
        : jsonResponse({ network: makerNetwork, assets: [] }),
    );

    await expect(
      checkRlnMakerNetworkCompatibility({
        nodeUrl: "http://localhost:3001",
        makerUrl: "https://maker.example",
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(RlnMakerNetworkMismatchError);
  });

  it("fails open when a custom endpoint does not expose network metadata", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      return url.endsWith("/networkinfo")
        ? jsonResponse({ network: "Regtest" })
        : jsonResponse({ assets: [] });
    });

    await expect(
      checkRlnMakerNetworkCompatibility({
        nodeUrl: "http://localhost:3001",
        makerUrl: "https://custom-maker.example",
        fetchImpl,
      }),
    ).resolves.toEqual({ nodeNetwork: "regtest", makerNetwork: null });
  });
});

describe("connectRgbLnHttp", () => {
  const config = {
    protocol: "RGB_LN",
    transport: "http",
    nodeUrl: "http://localhost:3001",
    makerUrl: "https://maker.example",
    jwt: "node-secret",
    apiKey: "legacy-node-secret",
  } as RgbConfig;

  it("does not call the adapter when compatibility validation fails", async () => {
    const protocolManager = { connect: vi.fn() } as unknown as ProtocolManager;
    const mismatch = new RlnMakerNetworkMismatchError("regtest", "signetcustom");
    const compatibilityCheck = vi.fn().mockRejectedValue(mismatch);

    await expect(connectRgbLnHttp(protocolManager, config, { compatibilityCheck })).rejects.toBe(
      mismatch,
    );
    expect(protocolManager.connect).not.toHaveBeenCalled();
  });

  it("connects through the adapter only after compatibility validation passes", async () => {
    const protocolManager = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as ProtocolManager;
    const reset = vi.spyOn(kaleidoClientManager, "reset").mockImplementation(() => {});
    const compatibilityCheck = vi.fn().mockResolvedValue({
      nodeNetwork: "regtest",
      makerNetwork: "regtest",
    });

    await connectRgbLnHttp(protocolManager, config, { compatibilityCheck });

    expect(compatibilityCheck).toHaveBeenCalledWith({
      nodeUrl: config.nodeUrl,
      makerUrl: config.makerUrl,
      nodeJwt: config.jwt,
      makerApiKey: undefined,
    });
    expect(reset).toHaveBeenCalledOnce();
    expect(reset.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(protocolManager.connect).mock.invocationCallOrder[0],
    );
    const connectedConfig = vi.mocked(protocolManager.connect).mock.calls[0][1] as RgbConfig;
    expect(connectedConfig.jwt).toBe("node-secret");
    expect(connectedConfig).not.toHaveProperty("apiKey");
    reset.mockRestore();
  });

  // wallet-engine >= beta.61 gates fund-moving RLN escape-hatch ops behind
  // this flag. The swap flow needs `atomicTaker`; without the flag every RGB
  // swap fails at the taker-whitelist step with PRIVILEGED_OP. Pin it so a
  // future refactor of the connect seam cannot silently drop the capability.
  it("grants the RLN privileged-op capability the swap taker step needs", async () => {
    const protocolManager = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as ProtocolManager;
    const reset = vi.spyOn(kaleidoClientManager, "reset").mockImplementation(() => {});
    const compatibilityCheck = vi.fn().mockResolvedValue({
      nodeNetwork: "regtest",
      makerNetwork: "regtest",
    });

    await connectRgbLnHttp(protocolManager, config, { compatibilityCheck });

    const connectedConfig = vi.mocked(protocolManager.connect).mock.calls[0][1] as RgbConfig;
    expect(connectedConfig.allowPrivilegedOps).toBe(true);
    reset.mockRestore();
  });

  it("withRlnPrivilegedOps preserves the rest of the config", () => {
    const result = withRlnPrivilegedOps(config);
    expect(result.allowPrivilegedOps).toBe(true);
    expect(result.nodeUrl).toBe(config.nodeUrl);
    expect(result.makerUrl).toBe(config.makerUrl);
    // Must not mutate the caller's object.
    expect(config).not.toHaveProperty("allowPrivilegedOps");
  });

  it("uses legacy apiKey only as node auth when jwt is absent", async () => {
    const protocolManager = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as ProtocolManager;
    const compatibilityCheck = vi.fn().mockResolvedValue({
      nodeNetwork: "regtest",
      makerNetwork: "regtest",
    });
    const legacyConfig = {
      ...config,
      jwt: undefined,
      makerApiKey: undefined,
    } as RgbConfig;

    await connectRgbLnHttp(protocolManager, legacyConfig, { compatibilityCheck });

    expect(compatibilityCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeJwt: "legacy-node-secret",
        makerApiKey: undefined,
      }),
    );
    const connectedConfig = vi.mocked(protocolManager.connect).mock.calls[0][1] as RgbConfig;
    expect(connectedConfig.jwt).toBe("legacy-node-secret");
    expect(connectedConfig).not.toHaveProperty("apiKey");
  });
});
