/**
 * The swap list reads the engine store's keys directly, because the venue's
 * store port only lists `prepared`/`funded` records — not the stuck ones a
 * refund section is for, nor the terminal ones history is made of.
 *
 * That makes the key layout a cross-package coupling. These tests write
 * through the engine's OWN store and then read with our walker, so a renamed
 * prefix or a changed value encoding fails here instead of silently
 * presenting an empty history and no refunds.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ArkadeIntentsStore } from "@kaleidoswap/wallet-engine/swap";

const scope = { network: "signet", walletId: "11".repeat(32) };
const initialized = vi.hoisted(() => ({ value: true }));
const wallet = vi.hoisted(() => ({
  identity: { xOnlyPublicKey: async () => new Uint8Array(32).fill(17) },
  arkProvider: { getInfo: async () => ({ network: "signet" }) },
}));
const scopedStore = () => ArkadeIntentsStore.fromPlatform(scope);
const scopedPrefix = `arkade:intents:${scope.network}:${scope.walletId}:swap:`;
const refundSend = vi.fn();
vi.mock("@kaleidoswap/wallet-engine/adapters/arkade", () => ({
  arkadeIntentsClientManager: { getVenue: () => ({ refundSend }) },
  arkadeClientManager: { isInitialized: () => initialized.value, getWallet: () => wallet },
}));

import { initEnginePlatform } from "@/lib/runtime/engine-platform";
import type { ArkadeSwapRecord } from "kaleidoswap/arkade";

import {
  arkadeIntentsSendOutcome,
  invalidateArkadeIntentsLockups,
  listArkadeIntentsLockups,
  listArkadeIntentsSwaps,
  refundArkadeIntentsSwap,
} from "@/background/arkade-intents-swaps";

const HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000);

/**
 * The engine's store takes a record with an index signature, which the SDK's
 * interface does not carry — hence the intersection rather than a cast that
 * would also throw away `quote`'s type.
 */
type StorableRecord = ArkadeSwapRecord & Record<string, unknown>;

function record(over: Partial<ArkadeSwapRecord> = {}): StorableRecord {
  return {
    id: "rfq-1",
    route: "arkade:BTC->lightning:BTC",
    phase: "funded",
    createdAt: now() - HOUR,
    quote: {
      v: 1,
      type: "rfq_quote",
      rfq_id: "rfq-1",
      pair: "arkade:BTC/lightning:BTC",
      from_amount: 10_100,
      to_amount: 10_000,
      solver_pubkey: "ab".repeat(32),
      valid_until: now() + HOUR,
      refund_locktime: now() + HOUR,
      profile: {},
    },
    address: "tark1qtest",
    swapPkScriptHex: "00",
    scriptOptions: {},
    secrets: {},
    ...over,
    // The covenant fields are irrelevant here and expensive to fabricate
    // faithfully; the walker never reads them.
  } as StorableRecord;
}

describe("arkade intents swap list", () => {
  beforeEach(async () => {
    initialized.value = true;
    invalidateArkadeIntentsLockups();
    await chrome.storage.local.clear();
    initEnginePlatform();
  });

  it("finds a record written through the engine's own store", async () => {
    // The guard: not a hand-built key, the engine's `put`.
    await scopedStore().put(record());

    const swaps = await listArkadeIntentsSwaps();
    expect(swaps).toHaveLength(1);
    expect(swaps[0]?.id).toBe("rfq-1");
    expect(swaps[0]?.direction).toBe("send");
    // The wire quote has no fee field; the spread is the difference.
    expect(swaps[0]?.feeSats).toBe(100);
  });

  it("lists the lockups of funded sends that have not ended, for the balance", async () => {
    const store = scopedStore();
    await store.put(record({ id: "open", fundingTxid: "aa".repeat(32), fundAmountSats: 10_100 }));
    await store.put(record({ id: "stuck", phase: "failed", fundingTxid: "bb".repeat(32) }));
    await store.put(record({ id: "paid", phase: "settled", fundingTxid: "cc".repeat(32) }));
    await store.put(record({ id: "unfunded", phase: "prepared" }));
    await store.put(
      record({
        id: "receive",
        route: "lightning:BTC->arkade:BTC",
        fundingTxid: "dd".repeat(32),
      } as Partial<ArkadeSwapRecord>),
    );

    const lockups = await listArkadeIntentsLockups();
    expect(lockups.sort((a, b) => a.fundingTxid.localeCompare(b.fundingTxid))).toEqual([
      { fundingTxid: "aa".repeat(32), amountSats: 10_100 },
      { fundingTxid: "bb".repeat(32), amountSats: 10_100 },
    ]);
  });

  it("shares one storage read between close balance reads until invalidated", async () => {
    const store = scopedStore();
    await store.put(record({ id: "first", fundingTxid: "aa".repeat(32), fundAmountSats: 10_100 }));
    expect(await listArkadeIntentsLockups()).toHaveLength(1);

    await store.put(record({ id: "second", fundingTxid: "bb".repeat(32), fundAmountSats: 5_000 }));
    expect(await listArkadeIntentsLockups()).toHaveLength(1);

    invalidateArkadeIntentsLockups();
    expect(await listArkadeIntentsLockups()).toHaveLength(2);
  });

  it("lists terminal swaps the store's own listPending() hides", async () => {
    const store = scopedStore();
    await store.put(record({ id: "settled-1", phase: "settled", resolvedTxid: "beef" }));
    await store.put(record({ id: "refunded-1", phase: "refunded" }));

    // What history needs, and precisely what the port cannot answer.
    expect(await store.listPending()).toHaveLength(0);
    expect((await listArkadeIntentsSwaps()).map((s) => s.id).sort()).toEqual([
      "refunded-1",
      "settled-1",
    ]);
  });

  it("marks a funded send refundable only once its locktime has matured", async () => {
    const store = scopedStore();
    await store.put(
      record({ id: "ripe", quote: { ...record().quote, refund_locktime: now() - 60 } }),
    );
    await store.put(
      record({ id: "green", quote: { ...record().quote, refund_locktime: now() + HOUR } }),
    );

    const byId = Object.fromEntries((await listArkadeIntentsSwaps()).map((s) => [s.id, s]));
    expect(byId.ripe?.stuck).toBe("refund");
    expect(byId.green?.stuck).toBe("wait");
  });

  it("offers recovery, not a refund, when the lockup's batch was swept", async () => {
    await scopedStore().put(record({ id: "swept", phase: "needs_recovery" }));
    expect((await listArkadeIntentsSwaps())[0]?.stuck).toBe("recover");
  });

  it("treats arkd's VTXO_RECOVERABLE refusal as recovery, not a refund retry", async () => {
    // The indexer did not flag the VTXO before the push, so arkd itself
    // refused the submitted refund and the manager kept the raw error as a
    // plain `failed` reason. The remediation is the same as needs_recovery.
    await scopedStore().put(
      record({
        id: "refused",
        phase: "failed",
        failureReason:
          "VTXO_RECOVERABLE (8): 0e3ae3453930f3f8487ea8ddbb5c9007e7ee10a5fde6b0266d09e15b0ff2c78e:0 is recoverable",
        quote: { ...record().quote, refund_locktime: now() - 60 },
      }),
    );
    const [swap] = await listArkadeIntentsSwaps();
    expect(swap?.stuck).toBe("recover");
  });

  it("keeps a failed send refundable: the manager gave up, the lockup did not", async () => {
    // 0.6.0's `failed` phase means an action kept failing until its window
    // closed. On a send that action is the refund, and the money is still in
    // the lockup, so the swap must not drop out of the refund section the way
    // a settled or refunded one does.
    const store = scopedStore();
    await store.put(
      record({
        id: "gave-up",
        phase: "failed",
        quote: { ...record().quote, refund_locktime: now() - 60 },
      }),
    );

    const [swap] = await listArkadeIntentsSwaps();
    expect(swap?.stuck).toBe("refund");
  });

  it("leaves receives and terminal swaps alone", async () => {
    const store = scopedStore();
    // On a receive the payer's hold invoice is never captured unless we claim,
    // so a failure strands nothing of the user's — there is nothing to refund.
    await store.put(record({ id: "recv", route: "lightning:BTC->arkade:BTC" }));
    await store.put(record({ id: "done", phase: "settled" }));

    const byId = Object.fromEntries((await listArkadeIntentsSwaps()).map((s) => [s.id, s]));
    expect(byId.recv?.stuck).toBeUndefined();
    expect(byId.done?.stuck).toBeUndefined();
  });

  it("survives a corrupt record instead of emptying the list", async () => {
    await scopedStore().put(record());
    await chrome.storage.local.set({ [scopedPrefix + "broken"]: "{not json" });

    expect(await listArkadeIntentsSwaps()).toHaveLength(1);
  });
});

describe("arkade intents refund outcome", () => {
  const ready = async () => true;
  const ripe = (over: Partial<ArkadeSwapRecord> = {}) =>
    record({ quote: { ...record().quote, refund_locktime: now() - 60 }, ...over });

  beforeEach(async () => {
    initialized.value = true;
    await chrome.storage.local.clear();
    initEnginePlatform();
    refundSend.mockReset();
  });

  it("does not push before the locktime and says when it can", async () => {
    await scopedStore().put(record());
    const { outcome } = await refundArkadeIntentsSwap("rfq-1", ready);
    expect(outcome.kind).toBe("not_yet");
    expect(refundSend).not.toHaveBeenCalled();
  });

  it("reports a push that left the lockup funded instead of claiming success", async () => {
    // The venue swallows the push error (the manager polls with allSettled),
    // which is how beta.3 showed "Swap is now funded" in a success toast.
    await scopedStore().put(ripe());
    refundSend.mockResolvedValue(undefined);
    const { outcome } = await refundArkadeIntentsSwap("rfq-1", ready);
    expect(refundSend).toHaveBeenCalledWith("rfq-1");
    expect(outcome.kind).toBe("pending");
  });

  it("returns the refund txid once the record is refunded", async () => {
    const store = scopedStore();
    await store.put(ripe());
    refundSend.mockImplementation(async () => {
      await store.put(ripe({ phase: "refunded", resolvedTxid: "cafe" }));
    });
    const { outcome } = await refundArkadeIntentsSwap("rfq-1", ready);
    expect(outcome).toEqual({ kind: "refunded", txid: "cafe" });
  });

  it("surfaces the manager's failure reason", async () => {
    await scopedStore().put(
      ripe({ phase: "failed", failureReason: "contracts.getContractsWithVtxos is not a function" }),
    );
    refundSend.mockResolvedValue(undefined);
    const { outcome, swap } = await refundArkadeIntentsSwap("rfq-1", ready);
    expect(outcome).toEqual({
      kind: "failed",
      reason: "contracts.getContractsWithVtxos is not a function",
    });
    expect(swap.failureReason).toBe("contracts.getContractsWithVtxos is not a function");
  });

  it("answers VTXO_RECOVERABLE with recover, without re-pushing the refund", async () => {
    // arkd refused the lockup VTXO's offchain spend; pushing again cannot
    // succeed until the wallet's VTXO recovery has confirmed, so the press
    // must not reach the venue at all.
    await scopedStore().put(
      ripe({
        phase: "failed",
        failureReason: "VTXO_RECOVERABLE (8): 0e3ae345:0 is recoverable",
      }),
    );
    refundSend.mockResolvedValue(undefined);
    const { outcome } = await refundArkadeIntentsSwap("rfq-1", ready);
    expect(outcome).toEqual({ kind: "recover" });
    expect(refundSend).not.toHaveBeenCalled();
  });

  it("fails loudly when the venue cannot start", async () => {
    await scopedStore().put(ripe());
    await expect(refundArkadeIntentsSwap("rfq-1", async () => false)).rejects.toThrow(
      /not available/,
    );
    expect(refundSend).not.toHaveBeenCalled();
  });
});

describe("the outcome of a corridor send that paid a reverse swap", () => {
  const hash = "ab".repeat(32);
  const paying = (over: Partial<ArkadeSwapRecord>) =>
    record({ ...over, quote: { ...record().quote, profile: { payment_hash: hash } } });

  beforeEach(async () => {
    initialized.value = true;
    await chrome.storage.local.clear();
    initEnginePlatform();
  });

  it("is failed when nothing was ever sent for the hash", async () => {
    await scopedStore().put(record({ id: "other" }));
    expect(await arkadeIntentsSendOutcome(hash)).toBe("failed");
  });

  it("is pending while a funded send is open, whatever else was tried", async () => {
    const store = scopedStore();
    await store.put(paying({ id: "quoted", phase: "prepared" }));
    await store.put(paying({ id: "funded", phase: "funded" }));
    expect(await arkadeIntentsSendOutcome(hash.toUpperCase())).toBe("pending");
  });

  it("is succeeded once one settled, failed once every funded one was refunded", async () => {
    const store = scopedStore();
    await store.put(paying({ id: "refunded", phase: "refunded" }));
    expect(await arkadeIntentsSendOutcome(hash)).toBe("failed");
    await store.put(paying({ id: "settled", phase: "settled" }));
    expect(await arkadeIntentsSendOutcome(hash)).toBe("succeeded");
  });
});

describe("Arkade scoped history isolation", () => {
  beforeEach(async () => {
    initialized.value = true;
    await chrome.storage.local.clear();
    initEnginePlatform();
  });
  it("reads only the active wallet and network, including terminal records", async () => {
    await scopedStore().put(record({ id: "own", phase: "settled" }));
    await ArkadeIntentsStore.fromPlatform({ ...scope, walletId: "22".repeat(32) }).put(
      record({ id: "foreign" }),
    );
    await ArkadeIntentsStore.fromPlatform({ ...scope, network: "mainnet" }).put(
      record({ id: "other-network" }),
    );
    expect((await listArkadeIntentsSwaps()).map((s) => s.id)).toEqual(["own"]);
  });
  it("does not expose records or declare payments failed when locked", async () => {
    await scopedStore().put(record());
    initialized.value = false;
    expect(await listArkadeIntentsSwaps()).toEqual([]);
    await expect(arkadeIntentsSendOutcome("ab".repeat(32))).rejects.toThrow("Unlock");
  });
  it("adopts only legacy records owned by this wallet", async () => {
    await ArkadeIntentsStore.fromPlatform().put(
      record({
        id: "legacy-own",
        scriptOptions: { senderHex: scope.walletId },
      } as Partial<ArkadeSwapRecord>),
    );
    await ArkadeIntentsStore.fromPlatform().put(
      record({
        id: "legacy-foreign",
        scriptOptions: { senderHex: "22".repeat(32) },
      } as Partial<ArkadeSwapRecord>),
    );
    expect((await listArkadeIntentsSwaps()).map((s) => s.id)).toEqual(["legacy-own"]);
  });
});
