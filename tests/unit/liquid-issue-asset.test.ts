import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({
  connectConfig: undefined as Record<string, unknown> | undefined,
  capabilities: ["onchain-send", "liquid-asset-issue"] as string[],
  issueAsset: vi.fn(),
}));

vi.mock("@/protocols/liquid/wasm-loader", () => ({
  loadLiquidWasmAdapter: async () => ({
    get capabilities() {
      return engine.capabilities;
    },
    connect: async (config: Record<string, unknown>) => {
      engine.connectConfig = config;
    },
    isConnected: () => true,
    issueAsset: engine.issueAsset,
  }),
}));

import { LazyLiquidAdapter } from "@/protocols/base/LazyProtocolAdapters";
import type { ProtocolConfig } from "@/protocols/base/IProtocolAdapter";

const ISSUED = "ab".repeat(32);
const CONFIG = { protocol: "LIQUID", mnemonic: "test", network: "mainnet" } as ProtocolConfig;

describe("LazyLiquidAdapter asset issuance", () => {
  beforeEach(async () => {
    await chrome.storage.local.remove("liquidIssuedAssets");
    engine.capabilities = ["onchain-send", "liquid-asset-issue"];
    engine.issueAsset.mockReset();
  });

  it("remembers issued metadata and hands it back to the engine on connect", async () => {
    engine.issueAsset.mockResolvedValue({ assetId: ISSUED, txid: "tx", contract: "{}" });
    const adapter = new LazyLiquidAdapter();
    await adapter.connect(CONFIG);
    expect(engine.connectConfig?.knownAssets).toEqual({});
    expect(adapter.canIssueAssets()).toBe(true);

    await adapter.issueAsset({
      ticker: "USDK",
      name: "Kaleido Dollar",
      precision: 2,
      amount: 100,
      domain: "kaleidoswap.com",
    });

    const next = new LazyLiquidAdapter();
    await next.connect(CONFIG);
    expect(engine.connectConfig?.knownAssets).toEqual({
      [ISSUED]: { ticker: "USDK", name: "Kaleido Dollar", precision: 2 },
    });
  });

  it("refuses to issue when the engine does not advertise the capability", async () => {
    engine.capabilities = ["onchain-send"];
    const adapter = new LazyLiquidAdapter();
    await adapter.connect(CONFIG);
    expect(adapter.canIssueAssets()).toBe(false);
    await expect(
      adapter.issueAsset({ ticker: "ABC", name: "A", precision: 0, amount: 1, domain: "a.com" }),
    ).rejects.toMatchObject({ code: "NOT_SUPPORTED" });
    expect(engine.issueAsset).not.toHaveBeenCalled();
  });
});
