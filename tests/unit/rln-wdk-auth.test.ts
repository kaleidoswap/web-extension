import type { RlnAdapterConfig } from "@kaleidoswap/wallet-engine/adapters/wdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RlnWdkAdapter } from "@kaleidoswap/wallet-engine/adapters/wdk";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const NODE_URL = "https://node.example";

function nodeResponse(): Response {
  return new Response(
    JSON.stringify({
      pubkey: `02${"11".repeat(32)}`,
      network: "Regtest",
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

describe("RlnWdkAdapter node authentication", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    {
      name: "prefers canonical jwt over a legacy apiKey",
      jwt: "node-jwt",
      apiKey: "legacy-node-token",
      expected: "node-jwt",
    },
    {
      name: "falls back to a legacy apiKey when jwt is absent",
      jwt: undefined,
      apiKey: "legacy-node-token",
      expected: "legacy-node-token",
    },
  ])("$name", async ({ jwt, apiKey, expected }) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      nodeResponse(),
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new RlnWdkAdapter();
    const config = {
      protocol: "RGB_LN",
      mnemonic: MNEMONIC,
      nodeUrl: `${NODE_URL}/`,
      jwt,
      apiKey,
    } as const;
    await adapter.connect(config);
    await adapter.getNodeInfo();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0];
    const request = input instanceof Request ? input : new Request(input, init);
    expect(request.url).toBe(`${NODE_URL}/nodeinfo`);
    expect(request.headers.get("Authorization")).toBe(`Bearer ${expected}`);

    await adapter.disconnect();
  });

  it("clears the API-key-bearing account on disconnect", async () => {
    const adapter = new RlnWdkAdapter() as unknown as Pick<RlnWdkAdapter, "connect" | "disconnect"> & {
      manager: unknown;
      account: unknown;
    };
    const config: RlnAdapterConfig = {
      protocol: "RGB_LN",
      mnemonic: MNEMONIC,
      nodeUrl: NODE_URL,
      jwt: "sensitive-node-token",
    };
    await adapter.connect(config);

    expect(adapter.manager).not.toBeNull();
    expect(adapter.account).not.toBeNull();

    await adapter.disconnect();

    expect(adapter.manager).toBeNull();
    expect(adapter.account).toBeNull();
  });
});
