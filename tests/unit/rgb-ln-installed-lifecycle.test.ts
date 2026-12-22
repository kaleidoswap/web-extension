import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import {
  setNwcRlnClientFactory,
  type NwcRlnClientLike,
} from "@kaleidoswap/wallet-engine/adapters/rgb";
import { initializeProtocolsFromStorage, ensureRgbConnected } from "@/background/accounts";
import {
  connectProtocolWithStorage,
  updateProtocolNetworkWithStorage,
} from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { LazyRgbAdapter } from "@/protocols/base/LazyProtocolAdapters";
import { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";
import { NwcRlnClient } from "@/protocols/rgb/nwc-rln-client";
import { clearStorage, seedStorage } from "./setup";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const NWC_URI =
  "nostr+walletconnect://b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4?relay=wss%3A%2F%2Frelay.example&secret=71a8c14c1628aa9c14a3c4a02b3d2a7b9f1c0e5d6a7b8c9d0e1f2a3b4c5d6e7f";
const CRYPTO_TIMEOUT = 30_000;

function createInstalledProtocolManager(): ProtocolManager {
  const protocolManager = new ProtocolManager();
  protocolManager.registerAdapter(new LazyRgbAdapter());
  return protocolManager;
}

describe("installed RGB_LN NWC lifecycle", () => {
  afterEach(() => {
    kaleidoClientManager.reset();
    clearStorage();
  });

  afterAll(() => {
    setNwcRlnClientFactory((nwcUri) => new NwcRlnClient(nwcUri) as unknown as NwcRlnClientLike);
  });

  it(
    "connects manual, cold-start, unlock, lazy, and network-change configs through NWC",
    async () => {
      const getNodeInfo = vi.fn().mockResolvedValue({
        pubkey: `02${"33".repeat(32)}`,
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
      seedStorage({ [STORAGE_KEYS.FIRST_TIME_SETUP]: true });

      // Manual connect stores the URI encrypted and passes the normalized NWC
      // config into the installed lazy adapter.
      let protocolManager = createInstalledProtocolManager();
      await connectProtocolWithStorage({
        protocolManager,
        protocol: "RGB_LN",
        config: { transport: "nwc", nwcUri: NWC_URI, network: "regtest" },
        defaultMakerUrl: "",
        getMnemonic: async () => MNEMONIC,
      });
      expect(kaleidoClientManager.getConfig()).toMatchObject({
        transport: "nwc",
      });
      await protocolManager.disconnect("RGB_LN");

      // The same stored config is consumed on both a worker cold-start and the
      // unlock path; run fresh installed managers to prove each registration.
      for (const source of ["cold-start", "unlock"]) {
        protocolManager = createInstalledProtocolManager();
        await initializeProtocolsFromStorage({ protocolManager, walletMnemonic: MNEMONIC });
        expect(protocolManager.getAdapter("RGB_LN").isConnected(), source).toBe(true);
        expect(kaleidoClientManager.getConfig(), source).toMatchObject({
          transport: "nwc",
        });
        await protocolManager.disconnect("RGB_LN");
      }

      // A route-triggered lazy reconnect reconstructs the same NWC transport.
      protocolManager = createInstalledProtocolManager();
      await ensureRgbConnected({
        protocolManager,
        walletMnemonic: MNEMONIC,
        getSessionMnemonic: async () => null,
      });
      expect(kaleidoClientManager.getConfig()).toMatchObject({
        transport: "nwc",
      });

      // Network changes disconnect and reconnect the live adapter without
      // replacing the encrypted URI or falling back to WDK/HTTP.
      await updateProtocolNetworkWithStorage({
        protocolManager,
        protocol: "RGB_LN",
        network: "signet",
        walletMnemonic: MNEMONIC,
        getSessionMnemonic: async () => null,
        defaultMakerUrl: "",
        defaultArkadeServerUrl: "https://ark.example",
      });
      expect(protocolManager.getAdapter("RGB_LN").isConnected()).toBe(true);
      expect(kaleidoClientManager.getConfig()).toMatchObject({
        transport: "nwc",
      });

      expect(factory).toHaveBeenCalledTimes(5);
      expect(factory).toHaveBeenCalledWith(NWC_URI);
      expect(getNodeInfo).toHaveBeenCalledTimes(5);

      await protocolManager.disconnect("RGB_LN");
      expect(close).toHaveBeenCalledTimes(5);

      const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      expect(stored.protocols.rgb.transport).toBe("nwc");
      expect(stored.protocols.rgb.network).toBe("signet");
      expect(stored.protocols.rgb).not.toHaveProperty("nwcUri");
    },
    CRYPTO_TIMEOUT,
  );
});
