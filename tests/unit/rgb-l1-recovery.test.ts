import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";

const h = vi.hoisted(() => ({
  state: {} as Record<string, string>,
  connectFamily: vi.fn(),
  setAside: vi.fn(),
}));
vi.mock("@/protocols/rgb-l1/previous-data-hold", async (original) => ({
  ...(await original<typeof import("@/protocols/rgb-l1/previous-data-hold")>()),
  setAsideUnreadableSnapshots: h.setAside,
}));
vi.mock("@/background/accounts", () => ({ connectRgbFamilyAfterUnlock: h.connectFamily }));
vi.mock("@/background/rgb-l1-evm-chains", () => ({ resolveRgbL1BfaOptions: async () => ({}) }));
vi.mock("@/background/rgb-backup-copies", () => ({
  countRgbAssets: (assets: unknown[]) => assets.length,
  keepRgbCopy: vi.fn(),
  loadRgbCopy: vi.fn(),
  rgbCopyNetwork: () => "mutinynet",
  setRgbCopyContext: vi.fn(),
  summarizeRgbState: vi.fn().mockResolvedValue({ assets: 1, transfers: 1 }),
}));
vi.mock("@/background/rgb-local-copies", async (original) => ({
  ...(await original<typeof import("@/background/rgb-local-copies")>()),
  readCurrentState: vi.fn(async () => ({ ...h.state })),
  putStateInPlace: vi.fn(async (_network: string, next: Record<string, string>) => {
    h.state = { ...next };
  }),
}));

import {
  continueWithOutdatedRgbL1,
  restoreRgbL1Backup,
  startNewRgbL1Wallet,
} from "@/background/rgb-l1-recovery";
import { keepRgbCopy } from "@/background/rgb-backup-copies";
import { putStateInPlace } from "@/background/rgb-local-copies";
import { isPreviousDataHeld } from "@/protocols/rgb-l1/previous-data-hold";
import { readRgbBackupSync } from "@/background/rgb-backup-state";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { isOutdatedBackupError } from "@/lib/wallet/rgb-l1-inconsistency";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const mnemonic =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const txid = "ab".repeat(32);
const row = (spent: boolean, vout = 1) =>
  `{"idx":${vout},"txid":"${txid}","vout":${vout},"btc_amount":"600","spent":${spent},"exists":true}`;
const state = (...rows: string[]) => ({ key: `{"db":{"txos":[${rows.join(",")}]}}` });
const CURRENT = state();
const OUTDATED = state(row(false), row(false, 2));

/** rgb-lib's check: output 1 was spent on chain. */
function refusesOutdated(open: { value: boolean }) {
  h.connectFamily.mockImplementation(async () => {
    if (h.state.key.includes(row(false))) {
      throw new Error(
        `RGB wallet state is inconsistent: Data is inconsistent (spent bitcoins with another wallet: ["${txid}:1"])`,
      );
    }
    open.value = true;
  });
}

function wallet(open: { value: boolean }) {
  const connect = vi.fn(async () => {
    open.value = true;
  });
  const protocolManager = {
    connect,
    disconnect: vi.fn(async () => {
      open.value = false;
    }),
    getAdapter: () => ({ isConnected: () => open.value }),
  } as unknown as ProtocolManager;
  return { protocolManager, mnemonic, connect };
}

describe("restoring an RGB state older than the chain", () => {
  beforeEach(async () => {
    clearStorage();
    h.connectFamily.mockReset();
    h.state = { ...CURRENT };
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mutinynet" } },
    });
  });
  const restore = async () => {
    h.state = { ...OUTDATED };
    return "done";
  };

  it("keeps the previous state and stays online until the user accepts", async () => {
    const open = { value: true };
    refusesOutdated(open);
    const error = await restoreRgbL1Backup({
      ...wallet(open),
      acceptOutdated: false,
      restore,
    }).catch((e: unknown) => e);
    expect(isOutdatedBackupError(error)).toBe(true);
    expect(h.state).toEqual(CURRENT);
    expect(open.value).toBe(true);
  });

  it("marks only the spent output when accepted", async () => {
    const open = { value: true };
    refusesOutdated(open);
    await expect(
      restoreRgbL1Backup({ ...wallet(open), acceptOutdated: true, restore }),
    ).resolves.toBe("done");
    expect(h.state).toEqual(state(row(true), row(false, 2)));
    expect(open.value).toBe(true);
  });

  it("opens a wallet the check keeps offline only for the restore", async () => {
    const open = { value: false };
    refusesOutdated(open);
    h.state = { ...OUTDATED };
    const w = wallet(open);
    await restoreRgbL1Backup({
      ...w,
      acceptOutdated: false,
      restore: async () => {
        h.state = { ...CURRENT };
      },
    });
    expect(w.connect).toHaveBeenCalledWith(
      "RGB_L1",
      expect.objectContaining({ skipConsistencyCheck: true, network: "mutinynet" }),
    );
    expect(h.connectFamily).toHaveBeenCalledOnce();
    expect(open.value).toBe(true);
  });

  it("leaves an open wallet alone when the restore itself fails", async () => {
    const open = { value: true };
    const w = wallet(open);
    await expect(
      restoreRgbL1Backup({
        ...w,
        acceptOutdated: false,
        restore: () => Promise.reject(new Error("wrong password")),
      }),
    ).rejects.toThrow("wrong password");
    expect(w.protocolManager.disconnect).not.toHaveBeenCalled();
    expect(open.value).toBe(true);
  });

  it("changes nothing when the current state cannot be copied first", async () => {
    vi.mocked(keepRgbCopy).mockRejectedValueOnce(new Error("disk full"));
    const open = { value: false };
    refusesOutdated(open);
    h.state = { ...OUTDATED };
    await expect(continueWithOutdatedRgbL1(wallet(open))).rejects.toThrow("disk full");
    expect(h.state).toEqual(OUTDATED);
    expect((await readRgbBackupSync()).held ?? []).toEqual([]);
  });

  it("puts the state back when a step after the restore fails", async () => {
    const open = { value: true };
    refusesOutdated(open);
    await expect(
      restoreRgbL1Backup({
        ...wallet(open),
        acceptOutdated: false,
        restore: async () => {
          h.state = { ...OUTDATED };
          throw new Error("asset list failed");
        },
      }),
    ).rejects.toThrow("asset list failed");
    expect(h.state).toEqual(CURRENT);
    expect(open.value).toBe(true);
  });

  it("refuses other operations until the state is replaced", async () => {
    const open = { value: false };
    refusesOutdated(open);
    let during = false;
    await restoreRgbL1Backup({
      ...wallet(open),
      acceptOutdated: false,
      restore: async () => {
        during = await isPreviousDataHeld();
      },
    });
    expect(during).toBe(true);
    expect(await isPreviousDataHeld()).toBe(false);
  });

  it("reconnects and reports the first error when the state cannot be put back", async () => {
    const open = { value: true };
    refusesOutdated(open);
    vi.mocked(putStateInPlace).mockRejectedValueOnce(new Error("unknown format"));
    const error = await restoreRgbL1Backup({
      ...wallet(open),
      acceptOutdated: false,
      restore,
    }).catch((e: unknown) => e);
    expect(isOutdatedBackupError(error)).toBe(true);
    expect(h.connectFamily).toHaveBeenCalledTimes(2);
  });

  it("continues a blocked wallet and holds cloud uploads", async () => {
    const open = { value: false };
    refusesOutdated(open);
    h.state = { ...OUTDATED };
    await continueWithOutdatedRgbL1(wallet(open));
    expect(h.state).toEqual(state(row(true), row(false, 2)));
    expect((await readRgbBackupSync()).held).toEqual(["mutinynet"]);
  });
});

describe("starting a new RGB wallet", () => {
  const SET_ASIDE = "rgb-l1-unreadable-signetcustom/73c5da0a/1";

  beforeEach(async () => {
    clearStorage();
    h.connectFamily.mockReset();
    h.setAside.mockReset().mockResolvedValue([SET_ASIDE]);
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mutinynet" } },
    });
  });

  it("sets the old state aside, acknowledged, and reopens the wallet empty", async () => {
    const open = { value: true };
    h.connectFamily.mockImplementation(async () => {
      open.value = true;
    });
    const w = wallet(open);
    await startNewRgbL1Wallet(w);
    expect(h.setAside).toHaveBeenCalledWith("mutinynet");
    expect(w.protocolManager.disconnect).toHaveBeenCalled();
    expect(h.connectFamily).toHaveBeenCalledOnce();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_PREVIOUS_DATA_ACKED);
    expect(stored[STORAGE_KEYS.RGB_L1_PREVIOUS_DATA_ACKED]).toEqual([SET_ASIDE]);
    expect(await isPreviousDataHeld()).toBe(false);
    expect(open.value).toBe(true);
  });

  it("refuses while earlier data still holds the wallet", async () => {
    await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_PREVIOUS_DATA]: { keys: ["x"] } });
    await expect(startNewRgbL1Wallet(wallet({ value: true }))).rejects.toThrow();
    expect(h.setAside).not.toHaveBeenCalled();
  });
});
