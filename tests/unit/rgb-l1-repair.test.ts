import { beforeEach, describe, expect, it, vi } from "vitest";

const permission = vi.hoisted(() => ({ granted: true }));
vi.mock("@/lib/runtime/host-permissions", () => ({
  hasOriginPermission: vi.fn(async () => permission.granted),
}));
vi.mock("@/background/rgb-l1-evm-chains", () => ({
  resolveRgbL1BfaOptions: vi.fn(async () => ({})),
}));

import { repairRgbL1Store } from "@/background/rgb-l1-repair";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import {
  isRgbL1InconsistentError,
  rgbL1InconsistentOutputs,
} from "@/lib/wallet/rgb-l1-inconsistency";

const txA = "e0f272a475d900eb6d266e27ba339b1d5f4fa273b68cd8a742b27441bd8424c4";
const txB = "6faed7e23a1d2b1fef931914febde7628e950c4dee705dd0805239796f7dfb82";
const refusal = `Connection failed: RGB wallet state is inconsistent: Data is inconsistent (spent bitcoins with another wallet: {"${txB}:0", "${txA}:0"}). Please check its integrity.`;

function fakeManager(rescan?: () => Promise<void>) {
  const calls: string[] = [];
  let connectConfig: Record<string, unknown> | undefined;
  const manager = {
    connect: vi.fn(async (_protocol: string, config: Record<string, unknown>) => {
      calls.push("connect");
      connectConfig = config;
    }),
    disconnect: vi.fn(async () => {
      calls.push("disconnect");
    }),
    getAdapter: vi.fn(() =>
      rescan
        ? {
            rescanAndSaveRgbL1Store: async () => {
              calls.push("rescan");
              await rescan();
            },
          }
        : {},
    ),
  };
  return {
    manager: manager as unknown as ProtocolManager,
    calls,
    config: () => connectConfig,
  };
}

const config = { network: "signet", indexerUrl: "https://esplora.example" };

describe("RGB-L1 consistency refusal", () => {
  it("is recognised by its code or, across the message boundary, its text", () => {
    expect(isRgbL1InconsistentError(new Error(refusal))).toBe(true);
    expect(isRgbL1InconsistentError({ code: "INCONSISTENT" })).toBe(true);
    expect(isRgbL1InconsistentError(new Error("Connection failed: timeout"))).toBe(false);
  });

  it("lists each output the check named once", () => {
    expect(rgbL1InconsistentOutputs(refusal)).toEqual([`${txB}:0`, `${txA}:0`]);
    expect(rgbL1InconsistentOutputs(`${refusal} ${txA}:0`)).toHaveLength(2);
    expect(rgbL1InconsistentOutputs("no outputs here")).toEqual([]);
  });
});

describe("repairRgbL1Store", () => {
  beforeEach(() => {
    permission.granted = true;
  });

  it("opens the wallet with the check skipped, rescans and saves, then closes it", async () => {
    const { manager, calls, config: connected } = fakeManager(async () => {});
    await repairRgbL1Store({ protocolManager: manager, mnemonic: "seed", config });
    expect(calls).toEqual(["disconnect", "connect", "rescan", "disconnect"]);
    expect(connected()).toMatchObject({
      protocol: "RGB_L1",
      mnemonic: "seed",
      network: "signet",
      indexerUrl: "https://esplora.example",
      skipConsistencyCheck: true,
    });
  });

  it("never leaves the wallet online with the check skipped when the rescan fails", async () => {
    const { manager, calls } = fakeManager(async () => {
      throw new Error("indexer down");
    });
    await expect(
      repairRgbL1Store({ protocolManager: manager, mnemonic: "seed", config }),
    ).rejects.toThrow("indexer down");
    expect(calls.at(-1)).toBe("disconnect");
  });

  it("refuses an engine that cannot rescan, and closes the wallet", async () => {
    const { manager, calls } = fakeManager();
    await expect(
      repairRgbL1Store({ protocolManager: manager, mnemonic: "seed", config }),
    ).rejects.toThrow("cannot rescan");
    expect(calls).toEqual(["disconnect", "connect", "disconnect"]);
  });

  it("does not open the wallet without permission for the indexer", async () => {
    permission.granted = false;
    const { manager, calls } = fakeManager(async () => {});
    await expect(
      repairRgbL1Store({ protocolManager: manager, mnemonic: "seed", config }),
    ).rejects.toThrow("Missing host permission");
    expect(calls).toEqual([]);
  });
});

describe("the engine steps the repair relies on", () => {
  it("are still on wallet-engine's RGB-L1 adapter", async () => {
    // Private in the engine's types: a rename would only show at repair time.
    const { RgbLibWasmAdapter } = await import("@kaleidoswap/wallet-engine/adapters/wdk/wasm-rgb");
    const proto = RgbLibWasmAdapter.prototype as unknown as Record<string, unknown>;
    expect(typeof proto.syncWallet).toBe("function");
    expect(typeof proto.flushState).toBe("function");
  });
});
