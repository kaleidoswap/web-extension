import { describe, expect, it, vi } from "vitest";

import { handleAssetMessage, listRgbLnSwaps } from "@/background/assets";
import type { MiddlewareDeps } from "@/background/middleware";
import type { NodeSwap } from "@/lib/runtime/background-api-protocol";

function makeRgbLnDeps(adapter: Record<string, unknown>): MiddlewareDeps {
  return {
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
    protocolManager: {
      getActiveProtocol: () => "RGB_LN",
      getAdapter: (protocol: string) => {
        if (protocol !== "RGB_LN") throw new Error(`Unexpected protocol ${protocol}`);
        return adapter;
      },
    } as unknown as MiddlewareDeps["protocolManager"],
  };
}

describe("background asset history", () => {
  it("lists RGB-LN swaps through the connected adapter operation", async () => {
    const settledSwap = {
      qty_from: 3_000_000,
      qty_to: 1_234_567,
      from_asset: null,
      to_asset: "rgb:asset-1",
      payment_hash: "settled-payment-hash",
      status: "Succeeded",
      requested_at: 1_700_000_000,
      expires_at: 1_700_000_300,
      completed_at: 1_700_000_030,
    } satisfies NodeSwap;
    const executeProtocolOperation = vi.fn().mockResolvedValue({ maker: [], taker: [settledSwap] });
    const deps = makeRgbLnDeps({
      protocolName: "RGB_LN",
      isConnected: () => true,
      executeProtocolOperation,
    });

    const result = await handleAssetMessage({
      action: "LIST_NODE_SWAPS",
      data: { protocol: "RGB_LN" },
      deps,
      ensureArkadeConnected: vi.fn().mockResolvedValue(undefined),
      ensureSparkConnected: vi.fn().mockResolvedValue(undefined),
    });

    expect(executeProtocolOperation).toHaveBeenCalledWith("listSwaps", undefined);
    expect(result).toEqual({ maker: [], taker: [settledSwap] });
  });

  it("preserves the legacy client path and normalizes its output", async () => {
    const listLegacySwaps = vi.fn().mockResolvedValue({ maker: undefined, taker: [] });
    const adapter = {
      protocolName: "RGB_LN",
      isConnected: () => true,
    } as unknown as Parameters<typeof listRgbLnSwaps>[0];

    await expect(listRgbLnSwaps(adapter, "legacy", listLegacySwaps)).resolves.toEqual({
      maker: [],
      taker: [],
    });
    expect(listLegacySwaps).toHaveBeenCalledOnce();
  });
});
