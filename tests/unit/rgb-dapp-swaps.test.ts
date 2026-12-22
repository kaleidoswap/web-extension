import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  dappSwapState,
  handleDappSwapRequest,
  type DappReverseRecord,
  type DappSwapDeps,
} from "@/background/rgb-dapp-swaps";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

const SITE = { origin: "https://app.example", domain: "app.example" };
const OTHER_SITE = { origin: "https://other.example", domain: "other.example" };
const SWAP_ID = "01M9D4NYHNQH45RWY1E22GT6N1";
const MAKER = "https://maker.example/v2";

function deps(over: Partial<DappSwapDeps> = {}, approve = true) {
  const records: Record<string, DappReverseRecord> = {
    [SWAP_ID]: { id: SWAP_ID, kind: "reverse", status: "swap.created" },
  };
  const confirm = vi.fn(async () => approve);
  const createReverse = vi.fn(async (request: Parameters<DappSwapDeps["createReverse"]>[0]) => {
    records[SWAP_ID].dappOrigin = request.dapp.origin;
    return {
      id: SWAP_ID,
      invoice: "lntbs1invoice",
      invoiceAmount: 60000,
      receiveAmount: 28_860_000,
      assetId: "rgb:usdt",
    };
  });
  const d: DappSwapDeps = {
    makerUrl: async () => MAKER,
    createReverse,
    getRecord: async (id) => records[id] ?? null,
    confirm,
    ...over,
  };
  return { d, confirm, createReverse, records };
}

const create = { to: "USDT-RGB", amountSats: 60000, minReceive: 28_000_000 };

beforeEach(() => clearStorage());

describe("createReverseSwap", () => {
  it("asks first, then creates the swap and hands back only what the page needs", async () => {
    const { d, confirm, createReverse } = deps();

    const result = await handleDappSwapRequest("RGB_CREATE_REVERSE_SWAP", create, SITE, d);

    expect(confirm).toHaveBeenCalledWith({
      type: "RGB_CREATE_REVERSE_SWAP",
      domain: "app.example",
      params: expect.objectContaining({
        to: "USDT-RGB",
        amountSats: 60000,
        minReceive: 28_000_000,
        makerUrl: MAKER,
      }),
    });
    expect(createReverse).toHaveBeenCalledWith({
      amountSats: 60000,
      to: "USDT-RGB",
      minReceive: 28_000_000,
      dapp: { origin: SITE.origin, makerUrl: MAKER },
    });
    expect(confirm.mock.invocationCallOrder[0]).toBeLessThan(
      createReverse.mock.invocationCallOrder[0],
    );
    expect(result).toEqual({
      swapId: SWAP_ID,
      invoice: "lntbs1invoice",
      amountSats: 60000,
      receiveAmount: 28_860_000,
      assetId: "rgb:usdt",
      makerUrl: MAKER,
    });
  });

  it("creates nothing when the user declines", async () => {
    const { d, createReverse } = deps({}, false);

    await expect(
      handleDappSwapRequest("RGB_CREATE_REVERSE_SWAP", create, SITE, d),
    ).rejects.toMatchObject({ code: "USER_REJECTED" });
    expect(createReverse).not.toHaveBeenCalled();
  });

  it("requires the amount the user is asked to approve", async () => {
    const { d, confirm } = deps();

    await expect(
      handleDappSwapRequest(
        "RGB_CREATE_REVERSE_SWAP",
        { to: "USDT-RGB", amountSats: 60000 },
        SITE,
        d,
      ),
    ).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, "abc", Number.MAX_SAFE_INTEGER + 2])(
    "refuses an amount of %p sats",
    async (amountSats) => {
      const { d } = deps();
      await expect(
        handleDappSwapRequest("RGB_CREATE_REVERSE_SWAP", { ...create, amountSats }, SITE, d),
      ).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    },
  );

  it.each(["BTC", "L-BTC", "L-USDT", ""])("does not offer a %p payout to pages", async (to) => {
    const { d, confirm } = deps();
    await expect(
      handleDappSwapRequest("RGB_CREATE_REVERSE_SWAP", { ...create, to }, SITE, d),
    ).rejects.toMatchObject({ code: "METHOD_NOT_SUPPORTED" });
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("getReverseSwap", () => {
  it("reads a swap this site created", async () => {
    const { d } = deps();
    await handleDappSwapRequest("RGB_CREATE_REVERSE_SWAP", create, SITE, d);

    const status = await handleDappSwapRequest(
      "RGB_GET_REVERSE_SWAP",
      { swapId: SWAP_ID },
      SITE,
      d,
    );

    expect(status).toEqual({
      swapId: SWAP_ID,
      state: "created",
      status: "swap.created",
      claimTxid: null,
      error: null,
    });
  });

  it("does not show one site another site's swap", async () => {
    const { d } = deps();
    await handleDappSwapRequest("RGB_CREATE_REVERSE_SWAP", create, SITE, d);

    await expect(
      handleDappSwapRequest("RGB_GET_REVERSE_SWAP", { swapId: SWAP_ID }, OTHER_SITE, d),
    ).rejects.toMatchObject({ code: "SWAP_NOT_FOUND" });
  });

  it("recovers a swap written by an older build without overriding a new binding", async () => {
    const { d, records } = deps();
    await chrome.storage.local.set({
      [STORAGE_KEYS.RGB_DAPP_REVERSE_SWAPS]: {
        [SWAP_ID]: { swapId: SWAP_ID, origin: SITE.origin },
      },
    });
    const read = () => handleDappSwapRequest("RGB_GET_REVERSE_SWAP", { swapId: SWAP_ID }, SITE, d);
    await expect(read()).resolves.toMatchObject({ state: "created" });
    records[SWAP_ID].dappOrigin = OTHER_SITE.origin;
    await expect(read()).rejects.toMatchObject({ code: "SWAP_NOT_FOUND" });
  });

  it("only returns a transaction id once the wallet knows the claim is on-chain or in the mempool", async () => {
    const { d, records } = deps();
    const record = records[SWAP_ID];
    record.dappOrigin = SITE.origin;
    record.claimTxid = "queued";
    const read = () => handleDappSwapRequest("RGB_GET_REVERSE_SWAP", { swapId: SWAP_ID }, SITE, d);
    await expect(read()).resolves.toMatchObject({ state: "paid", claimTxid: null });
    record.claimBroadcastAt = 123;
    await expect(read()).resolves.toMatchObject({ state: "claimed", claimTxid: "queued" });
  });

  it("does not show a swap the wallet made from its own popup", async () => {
    const { d } = deps();

    await expect(
      handleDappSwapRequest("RGB_GET_REVERSE_SWAP", { swapId: SWAP_ID }, SITE, d),
    ).rejects.toMatchObject({ code: "SWAP_NOT_FOUND" });
  });
});

describe("dappSwapState", () => {
  const base = { id: SWAP_ID, kind: "reverse" };

  it.each<[Partial<DappReverseRecord>, string]>([
    [{ status: "swap.created" }, "created"],
    [{ status: "transaction.mempool" }, "paid"],
    [{ status: "transaction.confirmed" }, "paid"],
    [{ status: "transaction.confirmed", claimTxid: "aa" }, "paid"],
    [{ status: "swap.expired", claimTxid: "aa" }, "paid"],
    [{ status: "swap.expired", claimTxid: "aa", claimBroadcastAt: 4 }, "claimed"],
    [
      { status: "transaction.refunded", claimTxid: "aa", claimBroadcastAt: 4, lockupLostAt: 6 },
      "failed",
    ],
    [{ status: "transaction.refunded.confirmed" }, "failed"],
    [{ status: "transaction.lockupFailed" }, "failed"],
    [{ status: "invoice.settled", claimTxid: "aa", claimConfirmedAt: 5 }, "settled"],
    [{ status: "swap.expired" }, "failed"],
    [{ status: "transaction.refunded" }, "failed"],
    [{ status: "transaction.confirmed", lockupLostAt: 5 }, "failed"],
  ])("%o reads as %s", (record, state) => {
    expect(dappSwapState({ ...base, ...record })).toBe(state);
  });
});
