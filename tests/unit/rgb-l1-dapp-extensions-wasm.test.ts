import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { attachDappExtensions } from "@/protocols/rgb-l1/wasm-loader";
import type { RgbL1DappExtensions } from "@/protocols/rgb-l1/dapp-extensions";

const ONLINE = { id: 7 };

function wallet(online: unknown = ONLINE) {
  const account = {
    listUnspents: vi.fn(async () => []),
    listUnspentsVanilla: vi.fn(async () => [{ outpoint: { txid: "aa".repeat(32), vout: 1 } }]),
    sync: vi.fn(async () => undefined),
    refresh: vi.fn(async () => ({})),
    flush: vi.fn(async () => undefined),
  };
  const adapter = { account, online } as Record<string, unknown>;
  attachDappExtensions(adapter);
  return { account, ext: adapter as unknown as RgbL1DappExtensions };
}

describe("RGB-L1 reads that reach the wasm wallet directly", () => {
  it("lists colored and vanilla outputs with the online handle", async () => {
    const { account, ext } = wallet();
    const { colored, vanilla } = await ext.listRgbWalletUtxos();
    expect(account.listUnspents).toHaveBeenCalledWith(ONLINE, false, true);
    expect(account.listUnspentsVanilla).toHaveBeenCalledWith(ONLINE, 0, true);
    expect(colored).toEqual([]);
    expect(vanilla).toEqual([`${"aa".repeat(32)}:1`]);
  });

  it("refuses to list outputs while the wallet is offline instead of reporting none", async () => {
    const { account, ext } = wallet(null);
    await expect(ext.listRgbWalletUtxos()).rejects.toThrow(/offline/);
    expect(account.listUnspents).not.toHaveBeenCalled();
  });

  it("syncs both keychains, then refreshes the transfers it was asked about", async () => {
    const { account, ext } = wallet();
    await ext.refreshRgbTransfers("rgb:asset");
    expect(account.sync).toHaveBeenNthCalledWith(1, ONLINE, {
      keychain: "Colored",
      strategy: "FastSync",
    });
    expect(account.sync).toHaveBeenNthCalledWith(2, ONLINE, {
      keychain: { Vanilla: { lookback: 20 } },
      strategy: "FastSync",
    });
    expect(account.refresh).toHaveBeenCalledWith(ONLINE, "rgb:asset", [], true);
    expect(account.flush).toHaveBeenCalled();
  });
});
