import { beforeEach, expect, it, vi } from "vitest";
import { resolveRgbL1BfaOptions } from "@/background/rgb-l1-evm-chains";
import { enqueueRgbLifecycleOperation } from "@/background/rgb-lifecycle-queue";
import { isNewMainnetAck, reopenRgbL1AfterMainnetAck } from "@/background/rgb-l1-mainnet-ack";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

const manager = (network: string, connected = true) =>
  ({
    getAdapter: () => ({
      isConnected: () => connected,
      getConnectionInfo: async () => ({ network }),
    }),
  }) as unknown as ProtocolManager;

beforeEach(() => clearStorage());

it("opens USDT on mainnet with the wallet's own notice", async () => {
  expect((await resolveRgbL1BfaOptions("mainnet")).allowBfaOnMainnet).toBe(false);
  // Terms accepted on test networks only.
  await chrome.storage.local.set({ betaAckAt: 1, mainnetRiskAckAt: false });
  expect((await resolveRgbL1BfaOptions("mainnet")).allowBfaOnMainnet).toBe(false);
  await chrome.storage.local.set({ mainnetRiskAckAt: 2 });
  expect((await resolveRgbL1BfaOptions("mainnet")).allowBfaOnMainnet).toBe(true);
});

it("accepts a notice saved before the two were split", async () => {
  await chrome.storage.local.set({ betaAckAt: 1 });
  expect((await resolveRgbL1BfaOptions("mainnet")).allowBfaOnMainnet).toBe(true);
});

it("reacts to the first acceptance only", () => {
  expect(isNewMainnetAck({ newValue: 5 })).toBe(true);
  expect(isNewMainnetAck({ oldValue: false, newValue: 5 })).toBe(true);
  expect(isNewMainnetAck({ oldValue: 4, newValue: 5 })).toBe(false);
  expect(isNewMainnetAck({ newValue: false })).toBe(false);
  expect(isNewMainnetAck({ oldValue: 4 })).toBe(false);
  expect(isNewMainnetAck(undefined)).toBe(false);
});

it("reopens a wallet already on mainnet with its saved indexer", async () => {
  await chrome.storage.local.set({ protocols: { rgbL1: { indexerUrl: "https://my.example" } } });
  const connect = vi.fn();
  expect(await reopenRgbL1AfterMainnetAck(manager("mainnet"), connect)).toBe(true);
  expect(connect).toHaveBeenCalledExactlyOnceWith({
    network: "mainnet",
    indexerUrl: "https://my.example",
  });
});

it("leaves a test network or a disconnected wallet alone", async () => {
  const connect = vi.fn();
  expect(await reopenRgbL1AfterMainnetAck(manager("signet"), connect)).toBe(false);
  expect(await reopenRgbL1AfterMainnetAck(manager("mainnet", false), connect)).toBe(false);
  expect(connect).not.toHaveBeenCalled();
});

it("never overrides a network change made while the first connect runs", async () => {
  let network = "mainnet";
  const order: string[] = [];
  const pm = {
    getAdapter: () => ({
      isConnected: () => true,
      getConnectionInfo: async () => ({ network }),
    }),
  } as unknown as ProtocolManager;
  const firstConnect = enqueueRgbLifecycleOperation(
    () => new Promise<void>((resolve) => setTimeout(resolve, 20)),
  );
  const reopen = reopenRgbL1AfterMainnetAck(pm, async () => {
    order.push("reopen");
    network = "mainnet";
  });
  const change = enqueueRgbLifecycleOperation(async () => {
    order.push("signet");
    network = "signet";
  });
  await Promise.all([firstConnect, reopen, change]);
  expect(order).toEqual(["reopen", "signet"]);
  expect(network).toBe("signet");
});
