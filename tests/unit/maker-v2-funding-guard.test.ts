/**
 * Funding a maker-v2 submarine swap is a one-shot, irreversible send. These
 * guard the two things a caller can get wrong around it:
 *
 * - funding a swap that pays an invoice other than the one it quoted;
 * - reading a reserved-but-unmarked attempt as "nothing sent yet".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@getalby/lightning-tools", () => ({
  // Synthetic invoice with a payment hash and optional metadata fields.
  decodeInvoice: (invoice: string) => {
    if (!invoice.startsWith("lntbs1hash:")) throw new Error("not an invoice");
    return { satoshi: 50_000, paymentHash: invoice.split(":")[1] };
  },
}));

vi.mock("kaleidoswap", () => ({
  init: vi.fn(async () => undefined),
  SwapClient: class {},
  SwapMasterKey: {},
  SwapScript: {},
}));

import {
  assertMakerV2SwapPaysInvoice,
  getMakerV2SwapRecord,
  listMakerV2Swaps,
  reserveMakerV2Funding,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { useSnapshotStorage } from "./helpers/snapshot-storage";
import { clearStorage } from "./setup";

useSnapshotStorage();

const HASH_A = "aa".repeat(32);
const HASH_B = "bb".repeat(32);

function record(id: string, over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id,
    pairId: "L-BTC/BTC",
    address: "tlq1qlockup",
    expectedAmount: 50_500,
    refundKeyIndex: 0,
    network: "signet",
    invoice: `lntbs1hash:${HASH_A}`,
    invoiceAmount: 50_000,
    createdAt: 1,
    ...over,
  };
}

describe("assertMakerV2SwapPaysInvoice", () => {
  it("accepts the hash of the swap's own invoice, whatever its case", () => {
    expect(() => assertMakerV2SwapPaysInvoice(record("one"), HASH_A)).not.toThrow();
    expect(() => assertMakerV2SwapPaysInvoice(record("one"), HASH_A.toUpperCase())).not.toThrow();
  });

  it("refuses a swap that pays a different invoice than the one quoted", () => {
    expect(() => assertMakerV2SwapPaysInvoice(record("one"), HASH_B)).toThrow(/different invoice/);
  });

  it("refuses a reverse swap, whose exposed hash is the maker's preimage hash", () => {
    const reverse = record("rev", {
      kind: "reverse",
      preimageHash: HASH_B,
      invoice: `lntbs1hash:${HASH_B}`,
    } as never);
    expect(() => assertMakerV2SwapPaysInvoice(reverse, HASH_B)).toThrow(/reverse swap/);
  });

  it("pins a chain swap to the claim hash this wallet made, not to an invoice", () => {
    const chain = record("ch", { kind: "chain", preimageHash: HASH_B, invoice: "" } as never);
    expect(() => assertMakerV2SwapPaysInvoice(chain, HASH_B)).not.toThrow();
    expect(() => assertMakerV2SwapPaysInvoice(chain, HASH_B.toUpperCase())).not.toThrow();
    expect(() => assertMakerV2SwapPaysInvoice(chain, HASH_A)).toThrow(/different preimage/);
  });

  it("refuses a chain swap with no claim hash on record", () => {
    const chain = record("ch", { kind: "chain", invoice: "" } as never);
    expect(() => assertMakerV2SwapPaysInvoice(chain, HASH_B)).toThrow(/different preimage/);
  });

  it("refuses when the stored invoice does not decode, rather than funding blind", () => {
    expect(() =>
      assertMakerV2SwapPaysInvoice(record("one", { invoice: "garbage" }), HASH_A),
    ).toThrow(/different invoice/);
  });
});

describe("funding state in the popup's view of a swap", () => {
  beforeEach(async () => {
    clearStorage();
    await seed({
      fresh: record("fresh"),
      reserved: record("reserved", { fundingStartedAt: 2 }),
      funded: record("funded", { fundingStartedAt: 2, fundedTxid: "cd".repeat(32) }),
    });
  });

  it("exposes the invoice's payment hash so a caller can pin what it funds", async () => {
    const swaps = await listMakerV2Swaps();
    expect(swaps.find((swap) => swap.id === "fresh")?.paymentHash).toBe(HASH_A);
  });

  it("marks a reserved attempt without a txid as funded but unresolved", async () => {
    const byId = Object.fromEntries((await listMakerV2Swaps()).map((swap) => [swap.id, swap]));
    expect(byId.fresh).toMatchObject({ funded: false, fundingUnresolved: false });
    // The lockup may be out: not fundable again, and not "pending" either.
    expect(byId.reserved).toMatchObject({ funded: true, fundingUnresolved: true });
    expect(byId.funded).toMatchObject({ funded: true, fundingUnresolved: false });
  });
});

describe("funding reservation payment identity", () => {
  beforeEach(clearStorage);

  it.each([
    { funding: { fundingStartedAt: 2 }, metadata: "expiry=7200" },
    { funding: { fundedTxid: "cd".repeat(32) }, metadata: "description=order" },
  ])(
    "keeps the existing reservation when invoice metadata changes ($metadata)",
    async ({ funding, metadata }) => {
      await seed({
        prior: record("prior", funding),
        replacement: record("replacement", {
          invoice: `lntbs1hash:${HASH_A.toUpperCase()}:${metadata}`,
        }),
      });

      await expect(reserveMakerV2Funding("replacement")).rejects.toThrow(
        "already has a funding attempt",
      );
      expect((await getMakerV2SwapRecord("replacement"))?.fundingStartedAt).toBeUndefined();
    },
  );

  it("allows a different payment and a chain swap with no invoice", async () => {
    await seed({
      prior: record("prior", { fundingStartedAt: 2 }),
      next: record("next", { invoice: `lntbs1hash:${HASH_B}` }),
      chain: record("chain", { kind: "chain", invoice: "" }),
    });

    await expect(reserveMakerV2Funding("next")).resolves.toBeUndefined();
    await expect(reserveMakerV2Funding("chain")).resolves.toBeUndefined();
  });
});

async function seed(swaps: Record<string, MakerV2SwapRecord>): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_SWAPS]: swaps });
}
