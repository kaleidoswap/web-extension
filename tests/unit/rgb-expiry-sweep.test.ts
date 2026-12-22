import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RGB_L1_EXPIRY_SWEEP_INTERVAL_MS,
  resetRgbExpirySweepForTests,
  sweepExpiredRgbL1Transfers,
} from "@/background/rgb-expiry-sweep";

beforeEach(() => resetRgbExpirySweepForTests());

describe("sweepExpiredRgbL1Transfers", () => {
  it("asks rgb-lib to fail expired transfers, with no batch index", async () => {
    const failRgbTransfers = vi.fn(async () => ({ changed: true }));
    await expect(sweepExpiredRgbL1Transfers({ failRgbTransfers }, 1_000)).resolves.toBe(true);
    expect(failRgbTransfers).toHaveBeenCalledWith({ noAssetOnly: false });
  });

  it("runs at most once per interval", async () => {
    const failRgbTransfers = vi.fn(async () => ({ changed: false }));
    await sweepExpiredRgbL1Transfers({ failRgbTransfers }, 1_000);
    await sweepExpiredRgbL1Transfers(
      { failRgbTransfers },
      1_000 + RGB_L1_EXPIRY_SWEEP_INTERVAL_MS - 1,
    );
    expect(failRgbTransfers).toHaveBeenCalledOnce();
    await sweepExpiredRgbL1Transfers({ failRgbTransfers }, 1_000 + RGB_L1_EXPIRY_SWEEP_INTERVAL_MS);
    expect(failRgbTransfers).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight sweep between concurrent callers", async () => {
    let finish!: (v: { changed: boolean }) => void;
    const failRgbTransfers = vi.fn(() => new Promise<{ changed: boolean }>((r) => (finish = r)));
    const a = sweepExpiredRgbL1Transfers({ failRgbTransfers }, 1_000);
    const b = sweepExpiredRgbL1Transfers({ failRgbTransfers }, 1_001);
    finish({ changed: true });
    await expect(Promise.all([a, b])).resolves.toEqual([true, true]);
    expect(failRgbTransfers).toHaveBeenCalledOnce();
  });

  it("never throws: a failed cleanup does not fail the refresh", async () => {
    const failRgbTransfers = vi.fn(async () => {
      throw new Error("indexer down");
    });
    await expect(sweepExpiredRgbL1Transfers({ failRgbTransfers }, 1_000)).resolves.toBe(false);
  });

  it("does nothing without failRgbTransfers", async () => {
    await expect(sweepExpiredRgbL1Transfers({}, 1_000)).resolves.toBe(false);
  });
});
