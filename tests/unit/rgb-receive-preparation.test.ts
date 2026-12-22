import { describe, expect, it, vi } from "vitest";
import {
  isFreeRgbReceiveSlot,
  waitForRgbReceiveSlot,
} from "@/lib/transfers/rgb-receive-preparation";
const free = { utxo: { colorable: true }, rgb_allocations: [], pending_blinded: 0 };
describe("blinded receive preparation", () => {
  it("excludes allocated, reserved and vanilla outputs", () => {
    expect(isFreeRgbReceiveSlot(free)).toBe(true);
    expect(isFreeRgbReceiveSlot({ ...free, pending_blinded: 1 })).toBe(false);
    expect(isFreeRgbReceiveSlot({ ...free, rgb_allocations: [{}] })).toBe(false);
    expect(isFreeRgbReceiveSlot({ utxo: { colorable: false } })).toBe(false);
  });
  it("waits for a usable output before returning", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ unspents: [] })
      .mockResolvedValue({ unspents: [free] });
    const wait = vi.fn().mockResolvedValue(undefined);
    expect(await waitForRgbReceiveSlot(list, wait)).toBe(1);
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
