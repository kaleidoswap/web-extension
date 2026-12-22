import { beforeEach, describe, expect, it, vi } from "vitest";

const connect = vi.hoisted(() => vi.fn(async (_config: Record<string, unknown>) => {}));
vi.mock("@/protocols/arkade/adapter", () => ({
  ArkadeAdapter: class {
    connect = connect;
  },
}));

import { ARKADE_ESPLORA_URLS, ARKADE_SERVER_URLS } from "@/lib/config";
import { LazyArkadeAdapter } from "@/protocols/base/LazyProtocolAdapters";
import type { ArkadeConfig } from "@/protocols/types/arkade";

async function esploraFor(config: Partial<ArkadeConfig>): Promise<unknown> {
  await new LazyArkadeAdapter().connect({
    protocol: "ARKADE",
    mnemonic: "secret",
    arkServerUrl: ARKADE_SERVER_URLS.mainnet,
    ...config,
  } as ArkadeConfig);
  return connect.mock.lastCall?.[0].esploraUrl;
}

describe("Arkade chain source", () => {
  beforeEach(() => connect.mockClear());

  it("follows the wallet's network", async () => {
    expect(await esploraFor({ network: "mainnet" })).toBe(ARKADE_ESPLORA_URLS.mainnet);
    expect(await esploraFor({ network: "signet", arkServerUrl: ARKADE_SERVER_URLS.signet })).toBe(
      ARKADE_ESPLORA_URLS.signet,
    );
  });

  it("trusts a test-network server over a mainnet label", async () => {
    expect(await esploraFor({ network: "mainnet", arkServerUrl: ARKADE_SERVER_URLS.signet })).toBe(
      ARKADE_ESPLORA_URLS.signet,
    );
  });

  it("keeps an explicit URL", async () => {
    expect(
      await esploraFor({ network: "mainnet", esploraUrl: "https://esplora.example/api" }),
    ).toBe("https://esplora.example/api");
  });
});
