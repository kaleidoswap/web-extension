import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";

import { ensureArkadeConnected, initializeProtocolsFromStorage } from "@/background/accounts";
import { updateArkadeLifecycleSettingsWithStorage } from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

describe("Arkade lifecycle background wiring", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("restores lifecycle settings during startup auto-connect", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const onArkadeConnected = vi.fn();
    const protocolManager = {
      connect,
      setActiveProtocol: vi.fn(),
      getAdapter: vi.fn(),
    } as unknown as ProtocolManager;

    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.PROTOCOLS]: {
        arkade: {
          connected: true,
          network: "mainnet",
          arkServerUrl: "https://arkade.computer",
        },
      },
      [STORAGE_KEYS.ARKADE_SERVER_URL]: "https://arkade.computer",
      [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: true,
      [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: "https://delegator.example.com",
      [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: 86400,
    });

    await initializeProtocolsFromStorage({
      protocolManager,
      walletMnemonic: "test mnemonic",
      onArkadeConnected,
    });

    expect(connect).toHaveBeenCalledWith(
      "ARKADE",
      expect.objectContaining({
        protocol: "ARKADE",
        mnemonic: "test mnemonic",
        network: "mainnet",
        arkServerUrl: "https://arkade.computer",
        delegationEnabled: true,
        delegatorUrl: "https://delegator.example.com",
        vtxoThresholdSeconds: 86400,
      }),
    );
    expect(onArkadeConnected).toHaveBeenCalledTimes(1);
  });

  it("restores lifecycle settings when Arkade reconnects on demand", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const onConnected = vi.fn();
    const protocolManager = {
      connect,
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as unknown as ProtocolManager;

    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        arkade: {
          connected: true,
          walletMode: "hd",
          network: "mainnet",
          arkServerUrl: "https://arkade.computer",
        },
      },
      [STORAGE_KEYS.ARKADE_SERVER_URL]: "https://arkade.computer",
      [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: true,
      [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: "https://delegator.example.com",
      [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: 432000,
    });

    await ensureArkadeConnected({
      protocolManager,
      walletMnemonic: "test mnemonic",
      getSessionMnemonic: async () => null,
      onConnected,
    });

    expect(connect).toHaveBeenCalledWith(
      "ARKADE",
      expect.objectContaining({
        protocol: "ARKADE",
        mnemonic: "test mnemonic",
        walletMode: "hd",
        network: "mainnet",
        arkServerUrl: "https://arkade.computer",
        delegationEnabled: true,
        delegatorUrl: "https://delegator.example.com",
        vtxoThresholdSeconds: 432000,
      }),
    );
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it("persists and applies Arkade lifecycle settings immediately", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const onArkadeConnected = vi.fn();
    const protocolManager = {
      connect,
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as unknown as ProtocolManager;

    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        arkade: {
          connected: true,
          network: "mainnet",
          arkServerUrl: "https://arkade.computer",
        },
      },
      [STORAGE_KEYS.ARKADE_SERVER_URL]: "https://arkade.computer",
    });

    await expect(
      updateArkadeLifecycleSettingsWithStorage({
        protocolManager,
        delegationEnabled: true,
        delegatorUrl: " https://delegator.example.com ",
        vtxoThresholdSeconds: 172800,
        walletMnemonic: "test mnemonic",
        getSessionMnemonic: async () => null,
        onArkadeConnected,
      }),
    ).resolves.toEqual({ success: true, reconnected: true });

    expect(connect).toHaveBeenCalledWith(
      "ARKADE",
      expect.objectContaining({
        protocol: "ARKADE",
        mnemonic: "test mnemonic",
        network: "mainnet",
        arkServerUrl: "https://arkade.computer",
        delegationEnabled: true,
        delegatorUrl: "https://delegator.example.com",
        vtxoThresholdSeconds: 172800,
      }),
    );
    expect(onArkadeConnected).toHaveBeenCalledTimes(1);

    await expect(chrome.storage.local.get(null)).resolves.toMatchObject({
      [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: "https://delegator.example.com",
      [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: true,
      [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: 172800,
    });

    // Single source of truth: lifecycle fields must NOT leak into
    // protocols.arkade. That copy was dead weight and drifted over time.
    const finalState = await chrome.storage.local.get(null);
    const finalArkade = (finalState[STORAGE_KEYS.PROTOCOLS] as { arkade: Record<string, unknown> })
      .arkade;
    expect(finalArkade.delegatorUrl).toBeUndefined();
    expect(finalArkade.delegationEnabled).toBeUndefined();
    expect(finalArkade.vtxoThresholdSeconds).toBeUndefined();
  });

  it("does not reconnect Arkade when the saved settings are unchanged", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const onArkadeConnected = vi.fn();
    const protocolManager = {
      connect,
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as unknown as ProtocolManager;

    // Storage already has the settings we're about to "save" again.
    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        arkade: {
          connected: true,
          network: "mainnet",
          arkServerUrl: "https://arkade.computer",
        },
      },
      [STORAGE_KEYS.ARKADE_SERVER_URL]: "https://arkade.computer",
      [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: "https://delegator.example.com",
      [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: true,
      [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: 172800,
    });

    await expect(
      updateArkadeLifecycleSettingsWithStorage({
        protocolManager,
        delegationEnabled: true,
        delegatorUrl: "https://delegator.example.com",
        vtxoThresholdSeconds: 172800,
        walletMnemonic: "test mnemonic",
        getSessionMnemonic: async () => null,
        onArkadeConnected,
      }),
    ).resolves.toEqual({ success: true, reconnected: false });

    // No reconnect, no user-visible flicker when the user clicks Save on
    // unchanged values.
    expect(connect).not.toHaveBeenCalled();
    expect(onArkadeConnected).not.toHaveBeenCalled();
  });

  it("migrates away from dual storage: stale lifecycle fields in protocols.arkade are purged", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as unknown as ProtocolManager;

    // Pre-fix state: lifecycle fields persisted in protocols.arkade.
    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        arkade: {
          connected: true,
          network: "mainnet",
          arkServerUrl: "https://arkade.computer",
          delegatorUrl: "https://old-delegator.example.com",
          delegationEnabled: true,
          vtxoThresholdSeconds: 86400,
        },
      },
      [STORAGE_KEYS.ARKADE_SERVER_URL]: "https://arkade.computer",
    });

    await updateArkadeLifecycleSettingsWithStorage({
      protocolManager,
      delegationEnabled: true,
      delegatorUrl: "https://new-delegator.example.com",
      vtxoThresholdSeconds: 259200,
      walletMnemonic: "test mnemonic",
      getSessionMnemonic: async () => null,
    });

    const finalState = await chrome.storage.local.get(null);
    const finalArkade = (finalState[STORAGE_KEYS.PROTOCOLS] as { arkade: Record<string, unknown> })
      .arkade;
    expect(finalArkade.delegatorUrl).toBeUndefined();
    expect(finalArkade.delegationEnabled).toBeUndefined();
    expect(finalArkade.vtxoThresholdSeconds).toBeUndefined();
    // Non-lifecycle fields on protocols.arkade are preserved.
    expect(finalArkade).toEqual(
      expect.objectContaining({
        connected: true,
        network: "mainnet",
        arkServerUrl: "https://arkade.computer",
      }),
    );
  });
});
