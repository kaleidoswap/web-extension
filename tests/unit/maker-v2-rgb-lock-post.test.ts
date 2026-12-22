/**
 * USDT-RGB submarine: the lock consignment goes to the maker over its API,
 * once, with the swap's own credential.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("kaleidoswap", () => ({ init: vi.fn(), SwapClient: class {}, SwapMasterKey: {} }));

import {
  assertMakerTakesRgbLockHandOver,
  assertMakerTakesSwapRgbLock,
  getMakerV2SwapRecord,
  postMakerV2RgbLock,
  RGB_LOCK_POST_WARN_ATTEMPTS,
  USDT_RGB_CONTRACTS,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { useSnapshotStorage } from "./helpers/snapshot-storage";
import { clearStorage } from "./setup";

useSnapshotStorage();

const CONTRACT = USDT_RGB_CONTRACTS.signet!;
const FUND_TXID = "4d".repeat(32);

function submarine(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "sub1",
    kind: "submarine",
    pairId: "USDT-RGB/BTC",
    address: "tb1plock",
    expectedAmount: 40_000_000,
    assetId: CONTRACT,
    rgbLock: {
      assetId: CONTRACT,
      amount: 40_000_000,
      recipientId: "tb:wvout:lock",
      blinding: "42",
      htlcSat: 600,
      minConfirmations: 1,
    },
    refundKeyIndex: 1,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 50_000,
    createdAt: 1,
    createResponse: { id: "sub1" },
    swapAuth: "auth1",
    fundedTxid: FUND_TXID,
    rgbLockConsignment: "Y29uc2lnbm1lbnQ=",
    rgbLockVout: 0,
    ...over,
  } as MakerV2SwapRecord;
}

async function seed(record: MakerV2SwapRecord) {
  await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_SWAPS]: { [record.id]: record } });
}

const client = { postSubmarineRgbLock: vi.fn(async () => undefined) };
const asClient = client as unknown as Parameters<typeof postMakerV2RgbLock>[1];

beforeEach(async () => {
  await clearStorage();
  client.postSubmarineRgbLock.mockClear();
});

describe("USDT-RGB lock hand-over", () => {
  it("posts the consignment with the lock outpoint and the swap credential, then marks it", async () => {
    await seed(submarine());
    await postMakerV2RgbLock("sub1", asClient);
    expect(client.postSubmarineRgbLock).toHaveBeenCalledWith(
      "sub1",
      { consignment: "Y29uc2lnbm1lbnQ=", txid: FUND_TXID, vout: 0 },
      "auth1",
    );
    expect((await getMakerV2SwapRecord("sub1"))?.rgbLockPostedAt).toBeTypeOf("number");
  });

  it("posts once", async () => {
    await seed(submarine({ rgbLockPostedAt: 5 }));
    await postMakerV2RgbLock("sub1", asClient);
    expect(client.postSubmarineRgbLock).not.toHaveBeenCalled();
  });

  it("leaves a proxy-era swap alone", async () => {
    await seed(submarine({ rgbLockConsignment: undefined }));
    await postMakerV2RgbLock("sub1", asClient);
    expect(client.postSubmarineRgbLock).not.toHaveBeenCalled();
  });

  it("refuses without the swap credential, once", async () => {
    await seed(submarine({ swapAuth: undefined }));
    await expect(postMakerV2RgbLock("sub1", asClient)).rejects.toThrow(/cannot be handed/);
    await expect(postMakerV2RgbLock("sub1", asClient)).resolves.toBeUndefined();
  });

  it("stays unmarked when the maker refuses, and backs off before the next try", async () => {
    client.postSubmarineRgbLock.mockRejectedValueOnce(new Error("503"));
    await seed(submarine());
    await expect(postMakerV2RgbLock("sub1", asClient, 1_000)).rejects.toThrow("503");
    const record = await getMakerV2SwapRecord("sub1");
    expect(record?.rgbLockPostedAt).toBeUndefined();
    expect(record?.rgbLockPostAttempts).toBe(1);
    expect(record?.rgbLockNextPostAt).toBe(31_000);

    await postMakerV2RgbLock("sub1", asClient, 30_999);
    expect(client.postSubmarineRgbLock).toHaveBeenCalledTimes(1);
    await postMakerV2RgbLock("sub1", asClient, 31_000);
    expect(client.postSubmarineRgbLock).toHaveBeenCalledTimes(2);
    expect((await getMakerV2SwapRecord("sub1"))?.rgbLockPostedAt).toBe(31_000);
  });

  it("keeps offering the lock past the warning, capped at 30 minutes between tries", async () => {
    client.postSubmarineRgbLock.mockRejectedValueOnce(new Error("503"));
    await seed(submarine({ rgbLockPostAttempts: RGB_LOCK_POST_WARN_ATTEMPTS - 1 }));
    await expect(postMakerV2RgbLock("sub1", asClient, 0)).rejects.toThrow("503");
    let record = await getMakerV2SwapRecord("sub1");
    expect(record?.lastError).toMatch(/keeps offering it/);
    expect(record?.rgbLockNextPostAt).toBe(30 * 60_000);

    await postMakerV2RgbLock("sub1", asClient, 30 * 60_000);
    expect(client.postSubmarineRgbLock).toHaveBeenCalledTimes(2);
    record = await getMakerV2SwapRecord("sub1");
    expect(record?.rgbLockPostedAt).toBe(30 * 60_000);
    expect(record?.lastError).toBeUndefined();
  });

  it("waits for the lockup txid before handing over", async () => {
    await seed(submarine({ fundedTxid: undefined }));
    await postMakerV2RgbLock("sub1", asClient);
    expect(client.postSubmarineRgbLock).not.toHaveBeenCalled();
    expect((await getMakerV2SwapRecord("sub1"))?.rgbLockPostAbandoned).toBeUndefined();
  });

  it.each([
    ["refunded", { refundTxid: "ab".repeat(32) }],
    ["refund confirmed", { refundConfirmedAt: 5 }],
    ["claimed on chain", { lockupClaimedAt: 5 }],
    ["settled by the maker", { status: "transaction.claimed" }],
  ])("stops once the swap is %s", async (_name, over) => {
    await seed(submarine(over as Partial<MakerV2SwapRecord>));
    await postMakerV2RgbLock("sub1", asClient);
    expect(client.postSubmarineRgbLock).not.toHaveBeenCalled();
  });

  it("stops once the maker has failed the swap", async () => {
    await seed(submarine({ status: "invoice.failedToPay" }));
    await postMakerV2RgbLock("sub1", asClient);
    expect(client.postSubmarineRgbLock).not.toHaveBeenCalled();
  });
});

describe("maker version gate for USDT-RGB creates", () => {
  const stubVersion = (body: unknown, ok = true) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        expect(url).toBe("https://maker.signet.kaleidoswap.com/v2/version");
        return ok ? Response.json(body) : new Response("nope", { status: 404 });
      }),
    );

  beforeEach(async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    });
  });

  it.each(["0.12.4", "0.12.10", "0.13.0", "1.0.0-rc.1"])("takes maker %s", async (version) => {
    stubVersion({ version });
    await expect(assertMakerTakesRgbLockHandOver()).resolves.toBeUndefined();
  });

  it.each(["0.12.3", "0.11.9", "garbage"])("refuses maker %s", async (version) => {
    stubVersion({ version });
    await expect(assertMakerTakesRgbLockHandOver()).rejects.toThrow(/predates/);
  });

  it("refuses a maker that does not say its version", async () => {
    stubVersion({}, false);
    await expect(assertMakerTakesRgbLockHandOver()).rejects.toThrow(/unknown version/);
  });
});

describe("per-swap hand-over check before funding", () => {
  const probe = (status: number, body?: unknown) => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return body === undefined ? new Response("", { status }) : Response.json(body, { status });
      }),
    );
    return calls;
  };

  beforeEach(async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    });
  });

  it("takes a maker that refuses an empty consignment for this swap", async () => {
    const calls = probe(400, { error: "invalid_rgb_lock" });
    await expect(
      assertMakerTakesSwapRgbLock({ id: "sub1", swapAuth: "auth1" }),
    ).resolves.toBeUndefined();
    expect(calls[0]?.url).toBe(
      "https://maker.signet.kaleidoswap.com/v2/swap/submarine/sub1/rgb-lock",
    );
    expect((calls[0]?.init.headers as Record<string, string>)["X-Swap-Auth"]).toBe("auth1");
    expect(JSON.parse(String(calls[0]?.init.body)).consignment).toBe("");
  });

  it("does not fund while the maker is rate limiting", async () => {
    probe(429, { error: "rate_limited" });
    await expect(assertMakerTakesSwapRgbLock({ id: "sub1", swapAuth: "auth1" })).rejects.toThrow(
      /busy/,
    );
  });

  it.each([
    ["has no such route", 404, undefined],
    ["rejects the credential", 401, { error: "unauthorized" }],
    ["answers 400 for something else", 400, { error: "bad_request" }],
    ["accepts an empty consignment", 202, undefined],
  ])("refuses a maker that %s", async (_name, status, body) => {
    probe(status, body);
    await expect(assertMakerTakesSwapRgbLock({ id: "sub1", swapAuth: "auth1" })).rejects.toThrow(
      /not funding it/,
    );
  });

  it("refuses a swap without its credential, and an unreachable maker", async () => {
    await expect(assertMakerTakesSwapRgbLock({ id: "sub1" })).rejects.toThrow(/not funding it/);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
    );
    await expect(assertMakerTakesSwapRgbLock({ id: "sub1", swapAuth: "auth1" })).rejects.toThrow(
      /could not be reached/,
    );
  });
});
