import { describe, expect, it, vi } from "vitest";
import {
  canonicalizeRgbTransportEndpoints,
  checkRgbProxy,
  hostOf,
  MAX_DAPP_RGB_TRANSPORT_ENDPOINTS,
  proxyHttpUrl,
  validateDappRgbTransportEndpoints,
} from "@/lib/transfers/rgb-connection";

const answer = (body: unknown, status = 200) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe("RGB proxy connection", () => {
  it("turns rgb-lib transport endpoints into the URL they stand for", () => {
    expect(proxyHttpUrl("rpcs://proxy.kaleidoswap.com/0.4/json-rpc")).toBe(
      "https://proxy.kaleidoswap.com/0.4/json-rpc",
    );
    expect(proxyHttpUrl("rpc://localhost:3000/json-rpc")).toBe("http://localhost:3000/json-rpc");
    expect(hostOf("https://proxy.kaleidoswap.com/0.4/json-rpc")).toBe("proxy.kaleidoswap.com");
  });

  it("asks server.info and reports the proxy version", async () => {
    const fetchImpl = answer({
      jsonrpc: "2.0",
      id: "1",
      result: { version: "0.4.0", protocol_version: "1.0" },
    });
    await expect(checkRgbProxy("https://proxy.test/json-rpc", { fetchImpl })).resolves.toEqual({
      state: "online",
      version: "0.4.0",
      protocolVersion: "1.0",
    });
    const [, init] = fetchImpl.mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({ method: "server.info" });
  });

  it("reports an HTTP failure, an RPC error and a network failure as unreachable", async () => {
    await expect(
      checkRgbProxy("https://proxy.test", { fetchImpl: answer({}, 502) }),
    ).resolves.toEqual({ state: "unreachable", reason: "HTTP 502" });
    await expect(
      checkRgbProxy("https://proxy.test", {
        fetchImpl: answer({ error: { message: "method not found" } }),
      }),
    ).resolves.toEqual({ state: "unreachable", reason: "method not found" });
    await expect(
      checkRgbProxy("https://proxy.test", {
        fetchImpl: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
      }),
    ).resolves.toEqual({ state: "unreachable", reason: "Not reachable" });
  });
});

describe("dApp RGB transport endpoint security", () => {
  it("canonicalizes a bounded rpcs endpoint without changing its relay path", () => {
    expect(
      canonicalizeRgbTransportEndpoints(["  RPCS://PROXY.Example:443/0.4/json-rpc?version=1  "]),
    ).toEqual(["rpcs://proxy.example/0.4/json-rpc?version=1"]);
  });

  const rejectedEndpoints: Array<{ endpoints: unknown; message: RegExp }> = [
    { endpoints: ["https://proxy.example/json-rpc"], message: /must use rpc/ },
    { endpoints: ["rpcs://user:pass@proxy.example/json-rpc"], message: /credentials/ },
    { endpoints: ["rpcs://proxy.example/json-rpc#hidden"], message: /fragment/ },
    { endpoints: ["rpcs://localhost/json-rpc"], message: /local or private/ },
    { endpoints: ["rpcs://127.0.0.1/json-rpc"], message: /local or private/ },
    { endpoints: ["rpcs://2130706433/json-rpc"], message: /local or private/ },
    { endpoints: ["rpcs://10.0.0.1/json-rpc"], message: /local or private/ },
    {
      endpoints: ["rpcs://169.254.169.254/latest/meta-data"],
      message: /local or private/,
    },
    { endpoints: ["rpcs://proxy.example/ok", 7], message: /must be a string/ },
  ];

  it.each(rejectedEndpoints)(
    "rejects malformed or local endpoint input %#",
    ({ endpoints, message }) => {
      expect(() => canonicalizeRgbTransportEndpoints(endpoints)).toThrow(message);
    },
  );

  it("rejects oversized endpoint lists instead of truncating them", () => {
    const endpoints = Array.from(
      { length: MAX_DAPP_RGB_TRANSPORT_ENDPOINTS + 1 },
      (_, index) => `rpcs://proxy${index}.example/json-rpc`,
    );
    expect(() => canonicalizeRgbTransportEndpoints(endpoints)).toThrow(/too many/);
  });

  it("preserves a canonical public relay after DNS safety validation", async () => {
    await expect(
      validateDappRgbTransportEndpoints(["rpcs://PROXY.example/json-rpc"], {
        resolveHostIps: async () => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"],
      }),
    ).resolves.toEqual(["rpcs://proxy.example/json-rpc"]);
  });

  it.each([
    "0:0:0:0:0:0:0:1",
    "ff02::1",
    "224.0.0.1",
    "127.0.0.1",
    "10.0.0.5",
    "169.254.169.254",
    "fd00::1",
    "fe80::1",
  ])("rejects a relay whose DNS includes private address %s", async (privateIp) => {
    await expect(
      validateDappRgbTransportEndpoints(["rpcs://rebind.example/json-rpc"], {
        resolveHostIps: async () => ["93.184.216.34", privateIp],
      }),
    ).rejects.toThrow(/resolves to a local or private address/);
  });

  it("fails closed when DNS safety cannot be established", async () => {
    await expect(
      validateDappRgbTransportEndpoints(["rpcs://unknown.example/json-rpc"], {
        resolveHostIps: async () => [],
      }),
    ).rejects.toThrow(/has no public network address/);
  });
});
