import { beforeEach, describe, expect, it, vi } from "vitest";

import { DappAuthorityChangedError } from "@/background/dapp-authority";
import { sendBtcGuarded } from "@/background/guarded-btc-send";
import type { IProtocolAdapter } from "@/protocols/types/base";
import { clearStorage } from "./setup";

const REQUEST = { address: "tb1qsite", amount: 10_000 };

function adapter(protocolName: string) {
  const mock = {
    protocolName,
    listTransactions: vi.fn(async () => [] as unknown[]),
    listTransfers: vi.fn(async () => [] as unknown[]),
    refreshBalances: vi.fn(async () => undefined),
    sendBtcOnchain: vi.fn(async () => ({ txid: "ab".repeat(32) })),
  };
  return { mock, adapter: mock as unknown as IProtocolAdapter };
}

beforeEach(async () => {
  await clearStorage();
  await chrome.storage.local.clear();
});

describe("sendBtcGuarded", () => {
  it.each(["RGB_L1", "LIQUID"])("holds the next %s send after an unclear failure", async (name) => {
    const { mock, adapter: wallet } = adapter(name);
    mock.sendBtcOnchain.mockRejectedValueOnce(new Error("network timeout"));
    await expect(sendBtcGuarded(wallet, REQUEST)).rejects.toThrow("network timeout");
    await expect(sendBtcGuarded(wallet, REQUEST)).rejects.toThrow(/unresolved outcome/);
    expect(mock.sendBtcOnchain).toHaveBeenCalledOnce();
  });

  it("tells a site nothing about an earlier send, and keeps the hold for the user", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { mock, adapter: wallet } = adapter("RGB_L1");
      mock.sendBtcOnchain.mockRejectedValueOnce(new Error("network timeout"));
      await expect(sendBtcGuarded(wallet, REQUEST)).rejects.toThrow("network timeout");
      const earlier = "ef".repeat(32);
      mock.listTransactions.mockResolvedValue([{ txid: earlier, type: "send", amount: 10_200 }]);
      const refused = await sendBtcGuarded(wallet, REQUEST, { fromSite: true }).catch(
        (error: unknown) => error,
      );
      if (!(refused instanceof Error)) throw new Error("the send was not refused");
      expect(refused.message).toMatch(/earlier send/);
      expect(JSON.stringify([refused.message, (refused as { data?: unknown }).data])).not.toContain(
        earlier,
      );
      await expect(sendBtcGuarded(wallet, REQUEST)).rejects.toThrow(earlier);
      expect(mock.sendBtcOnchain).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves no hold when the site's authority ended before the wallet was called", async () => {
    const { mock, adapter: wallet } = adapter("RGB_L1");
    const dispatch = vi.fn(async () => {
      throw new DappAuthorityChangedError("Website permissions changed.");
    });
    await expect(sendBtcGuarded(wallet, REQUEST, { dispatch })).rejects.toThrow("permissions");
    expect(mock.sendBtcOnchain).not.toHaveBeenCalled();
    await expect(sendBtcGuarded(wallet, REQUEST)).resolves.toEqual({ txid: "ab".repeat(32) });
  });

  it("refuses a second send while one is in flight", async () => {
    const { mock, adapter: wallet } = adapter("RGB_L1");
    let finish!: (value: { txid: string }) => void;
    mock.sendBtcOnchain.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const first = sendBtcGuarded(wallet, REQUEST);
    await expect(sendBtcGuarded(wallet, REQUEST)).rejects.toThrow("already in progress");
    await vi.waitFor(() => expect(mock.sendBtcOnchain).toHaveBeenCalledOnce());
    finish({ txid: "cd".repeat(32) });
    await expect(first).resolves.toEqual({ txid: "cd".repeat(32) });
  });

  it("sends directly from an account without a guard", async () => {
    const { mock, adapter: wallet } = adapter("SPARK");
    await sendBtcGuarded(wallet, REQUEST);
    expect(mock.listTransactions).not.toHaveBeenCalled();
  });
});
