import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import {
  setNwcRlnClientFactory,
  type NwcRlnClientLike,
} from "@kaleidoswap/wallet-engine/adapters/rgb";
import { LazyRgbAdapter } from "@/protocols/base/LazyProtocolAdapters";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";
import { NwcRlnClient } from "@/protocols/rgb/nwc-rln-client";
import type { RgbConfig } from "@/protocols/types/rgb";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const NWC_URI =
  "nostr+walletconnect://remote-node?relay=wss%3A%2F%2Frelay.example&secret=client-secret";

describe("installed RGB_LN transport routing", () => {
  afterEach(() => {
    kaleidoClientManager.reset();
    vi.unstubAllGlobals();
  });

  afterAll(() => {
    setNwcRlnClientFactory((nwcUri) => new NwcRlnClient(nwcUri) as unknown as NwcRlnClientLike);
  });

  it("routes every production NWC config through the real NWC adapter while HTTP stays on WDK", async () => {
    const getNodeInfo = vi.fn().mockResolvedValue({
      pubkey: `02${"11".repeat(32)}`,
      network: "Regtest",
    });
    const close = vi.fn();
    const factory = vi.fn(
      () =>
        ({
          getNodeInfo,
          close,
        }) as unknown as NwcRlnClientLike,
    );
    setNwcRlnClientFactory(factory);

    const nwcConfigs: Array<{ source: string; config: RgbConfig }> = [
      {
        source: "manual connect",
        config: {
          protocol: "RGB_LN",
          mnemonic: MNEMONIC,
          network: "regtest",
          makerUrl: "",
          makerUrlExplicit: false,
          transport: "nwc",
          nwcUri: NWC_URI,
        },
      },
      {
        source: "cold-start restore",
        config: {
          protocol: "RGB_LN",
          mnemonic: MNEMONIC,
          network: "regtest",
          makerUrl: "",
          transport: "nwc",
          nwcUri: NWC_URI,
          nodeUrl: undefined,
        },
      },
      {
        source: "unlock reconnect",
        config: {
          protocol: "RGB_LN",
          mnemonic: MNEMONIC,
          network: "regtest",
          makerUrl: "",
          transport: "nwc",
          nwcUri: NWC_URI,
          nodeUrl: undefined,
        },
      },
      {
        source: "lazy reconnect",
        config: {
          protocol: "RGB_LN",
          mnemonic: MNEMONIC,
          makerUrl: "",
          transport: "nwc",
          nwcUri: NWC_URI,
        },
      },
      {
        source: "network change",
        config: {
          protocol: "RGB_LN",
          mnemonic: MNEMONIC,
          network: "signet",
          makerUrl: "",
          transport: "nwc",
          nwcUri: NWC_URI,
        },
      },
    ];

    const adapter = new LazyRgbAdapter();
    for (const { source, config } of nwcConfigs) {
      await adapter.connect(config);

      expect(adapter.isConnected(), source).toBe(true);
      expect(kaleidoClientManager.getConfig(), source).toMatchObject({
        transport: "nwc",
      });
      expect(kaleidoClientManager.getConfig()?.nodeUrl, source).toBeUndefined();

      await adapter.disconnect();
    }

    expect(factory).toHaveBeenCalledTimes(nwcConfigs.length);
    expect(factory).toHaveBeenCalledWith(NWC_URI);
    expect(getNodeInfo).toHaveBeenCalledTimes(nwcConfigs.length);
    expect(close).toHaveBeenCalledTimes(nwcConfigs.length);

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            pubkey: `02${"22".repeat(32)}`,
            network: "Regtest",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await adapter.connect({
      protocol: "RGB_LN",
      mnemonic: MNEMONIC,
      network: "regtest",
      makerUrl: "",
      transport: "http",
      nodeUrl: "https://node.example",
      jwt: "node-token",
    } satisfies RgbConfig);
    await adapter.getNodeInfo();

    const [input, init] = fetchMock.mock.calls[0];
    const request = input instanceof Request ? input : new Request(input, init);
    expect(request.url).toBe("https://node.example/nodeinfo");
    expect(request.headers.get("Authorization")).toBe("Bearer node-token");
    expect(factory).toHaveBeenCalledTimes(nwcConfigs.length);

    await adapter.disconnect();

    // A settings change can switch an already-loaded worker back from HTTP to
    // NWC. The same lazy registration must replace WDK instead of retaining it.
    await adapter.connect(nwcConfigs[0].config);
    expect(kaleidoClientManager.getConfig()).toMatchObject({
      transport: "nwc",
    });
    expect(factory).toHaveBeenCalledTimes(nwcConfigs.length + 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await adapter.disconnect();
    expect(close).toHaveBeenCalledTimes(nwcConfigs.length + 1);
  });
});
