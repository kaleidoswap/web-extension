/**
 * An on-chain BTC send the RLN node accepted must never come back as a
 * retryable failure because its txid was lost. Through the real SEND_BTC
 * route: the txid is recovered from the history where it shows, the account
 * is held while it does not, and a plain validation failure stays retryable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BTC_UNRESOLVED_MIN_AGE_MS, BTC_UNRESOLVED_RECHECK_MS } from "@/background/btc-send-guard";
import { rememberOwnSpend } from "@/background/own-spends";
import { handleRouteMessage } from "@/background/routes";
import type { MiddlewareDeps } from "@/background/middleware";

import { clearStorage } from "./setup";

const tx = (id: string, type: "send" | "receive", amount = 5_120) => ({
  id,
  type,
  status: "pending",
  timestamp: 0,
  // A send's net debit: the amount plus its fee.
  amount,
  amountDisplay: "",
  asset: { id: "BTC" },
});

function makeRln(history: { rows: unknown[] }, protocolName = "RGB_LN") {
  const adapter = {
    protocolName,
    isConnected: () => true,
    listTransactions: vi.fn(async () => history.rows),
    refreshBalances: vi.fn(async () => undefined),
    sendBtcOnchain: vi.fn(),
  };
  const protocolManager = {
    getAdapter: (protocol: string) => {
      if (protocol !== protocolName) throw new Error(`No adapter for ${protocol}`);
      return adapter;
    },
    getActiveAdapter: () => adapter,
    getActiveProtocol: () => protocolName,
    getSupportedProtocols: () => [protocolName],
  } as unknown as MiddlewareDeps["protocolManager"];
  const deps: MiddlewareDeps = { protocolManager, ensureAdapterConnected: vi.fn(async () => {}) };
  const send = () =>
    handleRouteMessage({
      action: "SEND_BTC",
      data: { protocol: protocolName, address: "tb1qrecipient", amountSat: 5_000 },
      deps,
    });
  return { adapter, send };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    return err as Error & { data?: { transferError?: { decision: { action: string } } } };
  }
  throw new Error("expected the send to fail");
}

const MISSING_TXID = new Error("BTC send did not return a transaction ID");

beforeEach(() => {
  clearStorage();
  vi.useFakeTimers({ now: new Date("2026-11-06T12:00:00Z") });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Let the hold age past the point where a clean listing may lift it. */
function ageTheHold() {
  vi.setSystemTime(Date.now() + BTC_UNRESOLVED_MIN_AGE_MS + 1_000);
}

describe("BTC send guard", () => {
  it("recovers the txid of an accepted send from the history and hands it over to verify, not as a success", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    adapter.sendBtcOnchain.mockImplementationOnce(async () => {
      history.rows = [tx("bb", "send"), ...history.rows];
      throw MISSING_TXID;
    });
    const err = await failure(send());
    expect(err.message).toMatch(/shows bb as the likely transaction/);
    expect(err.data?.transferError).toMatchObject({
      assessment: { state: "submitted", txid: "bb" },
      decision: { action: "inspect", allowsResend: false },
    });
    // The matched transaction is now the wallet's own, and no hold is stored:
    // the outcome is known, so a later send is a new payment.
    adapter.sendBtcOnchain.mockResolvedValueOnce({ ok: true, txid: "cc" });
    await expect(send()).resolves.toEqual({ ok: true, txid: "cc" });
  });

  it("holds the account while an accepted send is not in the history yet, then resolves by txid", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    adapter.sendBtcOnchain.mockRejectedValueOnce(MISSING_TXID);

    const err = await failure(send());
    expect(err.data?.transferError?.decision).toMatchObject({
      action: "inspect",
      allowsResend: false,
    });

    // The send turns up in the history: this attempt is refused by txid...
    history.rows = [tx("cc", "send"), ...history.rows];
    const blocked = await failure(send());
    expect(blocked.message).toMatch(/on the network \(cc\)/);
    expect(adapter.sendBtcOnchain).toHaveBeenCalledTimes(1);

    // ...and the hold is released: the outcome is known, the next send is new.
    adapter.sendBtcOnchain.mockResolvedValueOnce({ ok: true, txid: "dd" });
    await expect(send()).resolves.toEqual({ ok: true, txid: "dd" });
  });

  it("lifts the hold only once it is old enough and a fresh listing still shows nothing new", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    adapter.sendBtcOnchain.mockRejectedValueOnce(MISSING_TXID);
    await failure(send());

    // Seconds later the node's listing may simply not have caught up.
    const tooSoon = await failure(send());
    expect(tooSoon.message).toMatch(/unresolved outcome/);
    expect(adapter.sendBtcOnchain).toHaveBeenCalledTimes(1);

    ageTheHold();
    // One clean listing is recorded; a second, spaced apart, lifts.
    const firstClean = await failure(send());
    expect(firstClean.message).toMatch(/unresolved outcome/);
    vi.setSystemTime(Date.now() + BTC_UNRESOLVED_RECHECK_MS + 1_000);
    adapter.sendBtcOnchain.mockResolvedValueOnce({ ok: true, txid: "dd" });
    await expect(send()).resolves.toEqual({ ok: true, txid: "dd" });
    // The lift-deciding listings were taken after a forced sync.
    expect(adapter.refreshBalances).toHaveBeenCalled();
  });

  it("does not lift the hold on a listing that failed, or whose sync failed, however old the hold is", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    adapter.sendBtcOnchain.mockRejectedValueOnce(MISSING_TXID);
    await failure(send());
    ageTheHold();
    adapter.listTransactions.mockRejectedValueOnce(new Error("node unreachable"));
    const stillHeld = await failure(send());
    expect(stillHeld.message).toMatch(/unresolved outcome/);
    adapter.refreshBalances.mockRejectedValueOnce(new Error("node unreachable"));
    const stillHeldAgain = await failure(send());
    expect(stillHeldAgain.message).toMatch(/unresolved outcome/);
    expect(adapter.sendBtcOnchain).toHaveBeenCalledTimes(1);
  });

  it("never takes a lockup the wallet registered as its own for the send, whatever its amount", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    adapter.sendBtcOnchain.mockImplementationOnce(async () => {
      history.rows = [tx("lockup", "send", 5_120), ...history.rows];
      await rememberOwnSpend("lockup");
      throw MISSING_TXID;
    });
    const err = await failure(send());
    expect(err.data?.transferError?.decision).toMatchObject({ action: "inspect" });
    expect(err.message).not.toMatch(/lockup/);
  });

  it("refuses a second send while one is in flight", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    let release!: () => void;
    const pending = new Promise<unknown>((resolve) => {
      release = () => resolve({ ok: true, txid: "ff" });
    });
    adapter.sendBtcOnchain.mockImplementationOnce(() => pending);
    const first = send();
    for (let i = 0; i < 50 && adapter.sendBtcOnchain.mock.calls.length === 0; i++) {
      await Promise.resolve();
    }
    const second = await failure(send());
    expect(second.message).toMatch(/already in progress/);
    release();
    await expect(first).resolves.toEqual({ ok: true, txid: "ff" });
  });

  it("does not take another spend from the account for the send", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    adapter.sendBtcOnchain.mockImplementationOnce(async () => {
      // A swap lockup of a very different amount lands in the history.
      history.rows = [tx("lockup", "send", 250_000), ...history.rows];
      throw MISSING_TXID;
    });
    const err = await failure(send());
    expect(err.data?.transferError?.decision).toMatchObject({ action: "inspect" });
    expect(err.message).not.toMatch(/lockup/);
  });

  it("refuses to send at all when the pre-send history cannot be read", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    adapter.listTransactions.mockRejectedValueOnce(new Error("node unreachable"));
    const err = await failure(send());
    expect(err.message).toMatch(/history/);
    expect(adapter.sendBtcOnchain).not.toHaveBeenCalled();
  });

  it("keeps a node-side validation failure retryable and does not hold the account", async () => {
    const history = { rows: [tx("aa", "receive")] };
    const { adapter, send } = makeRln(history);
    adapter.sendBtcOnchain.mockRejectedValueOnce(new Error("Invalid address: tb1qrecipient"));
    const err = await failure(send());
    expect(err.data?.transferError?.decision).toMatchObject({
      action: "edit-input",
      allowsResend: false,
    });
    adapter.sendBtcOnchain.mockResolvedValueOnce({ ok: true, txid: "ee" });
    await expect(send()).resolves.toEqual({ ok: true, txid: "ee" });
  });

  it("leaves other rails alone", async () => {
    const history = { rows: [] };
    const { adapter, send } = makeRln(history, "SPARK");
    adapter.sendBtcOnchain.mockResolvedValueOnce({ txid: "ff" });
    await expect(send()).resolves.toEqual({ txid: "ff" });
    expect(adapter.listTransactions).not.toHaveBeenCalled();
  });
});
