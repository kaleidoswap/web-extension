import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MAX_ALLOCATIONS_PER_UTXO,
  isFreeRgbReceiveSlot,
  rgbUtxoFreeSlots,
  rgbUtxoUsedSlots,
  waitForRgbReceiveSlot,
} from "@/lib/transfers/rgb-receive-preparation";

const free = { utxo: { colorable: true }, rgb_allocations: [], pending_blinded: 0 };

describe("blinded receive preparation", () => {
  it("counts up to 5 slots per colorable UTXO like rgb-lib and excludes full or vanilla outputs", () => {
    expect(DEFAULT_MAX_ALLOCATIONS_PER_UTXO).toBe(5);
    expect(isFreeRgbReceiveSlot(free)).toBe(true);
    expect(rgbUtxoFreeSlots(free)).toBe(5);

    // Issue #332: a UTXO with 2 of 5 slots used still has 3 free slots.
    const partiallyUsed = {
      utxo: { colorable: true },
      rgb_allocations: [{}],
      pending_blinded: 1,
    };
    expect(rgbUtxoUsedSlots(partiallyUsed)).toBe(2);
    expect(rgbUtxoFreeSlots(partiallyUsed)).toBe(3);
    expect(isFreeRgbReceiveSlot(partiallyUsed)).toBe(true);

    // Full at 5 of 5 slots used.
    const full = {
      utxo: { colorable: true },
      rgb_allocations: [{}, {}, {}],
      pending_blinded: 2,
    };
    expect(rgbUtxoUsedSlots(full)).toBe(5);
    expect(rgbUtxoFreeSlots(full)).toBe(0);
    expect(isFreeRgbReceiveSlot(full)).toBe(false);

    // Vanilla (non-colorable) outputs never provide RGB receive slots.
    expect(isFreeRgbReceiveSlot({ utxo: { colorable: false } })).toBe(false);
    expect(rgbUtxoFreeSlots({ utxo: { colorable: false } })).toBe(0);
  });

  it("waits for a usable output before returning", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ unspents: [] })
      .mockResolvedValue({ unspents: [free] });
    const wait = vi.fn().mockResolvedValue(undefined);
    expect(await waitForRgbReceiveSlot(list, wait)).toBe(5);
    expect(list).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it("bounds the wait and offers retry without another transaction", async () => {
    const list = vi.fn().mockResolvedValue({ unspents: [] });
    await expect(waitForRgbReceiveSlot(list, async () => {})).rejects.toThrow(
      "without creating another transaction",
    );
    expect(list).toHaveBeenCalledTimes(15);
  });
});
