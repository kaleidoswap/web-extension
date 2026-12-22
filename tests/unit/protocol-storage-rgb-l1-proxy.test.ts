import { beforeEach, describe, expect, it, vi } from "vitest";

import { connectProtocolWithStorage } from "@/background/protocol-storage";
import { getDefaultRgbL1Proxy } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

vi.mock("@/lib/runtime/host-permissions", () => ({
  hasOriginPermission: vi.fn().mockResolvedValue(true),
}));

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function makeProtocolManager() {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    setActiveProtocol: vi.fn(),
    getActiveProtocol: vi.fn().mockReturnValue("RGB_L1"),
    getAdapter: vi.fn().mockReturnValue(undefined),
  } as never as Parameters<typeof connectProtocolWithStorage>[0]["protocolManager"] & {
    connect: ReturnType<typeof vi.fn>;
  };
}

async function connect(config: Record<string, unknown>) {
  const protocolManager = makeProtocolManager();
  await connectProtocolWithStorage({
    protocolManager,
    protocol: "RGB_L1",
    config: { protocol: "RGB_L1", indexerUrl: "https://esplora.example", ...config },
    defaultMakerUrl: "https://maker.example",
    getMnemonic: async () => TEST_MNEMONIC,
  }).catch(() => undefined);
  return protocolManager.connect.mock.calls[0]?.[1] as Record<string, unknown>;
}

describe("connectProtocolWithStorage — RGB-L1 proxy", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("gives a connect from the popup the network's proxy", async () => {
    const engineConfig = await connect({ network: "mutinynet" });
    expect(engineConfig.transportEndpoints).toEqual([getDefaultRgbL1Proxy("mutinynet")]);
  });

  it("keeps the proxy the user saved", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: {
        rgbL1: { transportEndpoints: ["rpcs://proxy.example/json-rpc"] },
      },
    });
    const engineConfig = await connect({ network: "mutinynet" });
    expect(engineConfig.transportEndpoints).toEqual(["rpcs://proxy.example/json-rpc"]);
  });
});
