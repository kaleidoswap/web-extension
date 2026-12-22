import { describe, expect, it, vi } from "vitest";

import { withCleanupAfterPrimarySettlement } from "../integration-e2e/helpers/live-popup";

describe("funded live-popup cleanup orchestration", () => {
  it("does not clean up when the primary leg fails before settlement is marked", async () => {
    const primaryFailure = new Error("primary failed before settlement");
    const cleanup = vi.fn(async () => undefined);

    await expect(
      withCleanupAfterPrimarySettlement(async () => {
        throw primaryFailure;
      }, cleanup),
    ).rejects.toBe(primaryFailure);
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("attempts cleanup once and preserves a later primary assertion failure", async () => {
    const events: string[] = [];
    const primaryFailure = new Error("post-settlement assertion failed");
    const cleanup = vi.fn(async () => {
      events.push("cleanup");
    });

    await expect(
      withCleanupAfterPrimarySettlement(async (markPrimarySettled) => {
        events.push("settled");
        markPrimarySettled();
        events.push("assertion");
        throw primaryFailure;
      }, cleanup),
    ).rejects.toBe(primaryFailure);
    expect(events).toEqual(["settled", "assertion", "cleanup"]);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("surfaces the primary and cleanup failures together in causal order", async () => {
    const primaryFailure = new Error("post-settlement assertion failed");
    const cleanupFailure = new Error("reverse settlement failed");

    const failure = await withCleanupAfterPrimarySettlement(
      async (markPrimarySettled) => {
        markPrimarySettled();
        throw primaryFailure;
      },
      async () => {
        throw cleanupFailure;
      },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([primaryFailure, cleanupFailure]);
  });

  it("surfaces the original cleanup failure when the primary path succeeds", async () => {
    const cleanupFailure = new Error("reverse settlement failed");

    await expect(
      withCleanupAfterPrimarySettlement(
        async (markPrimarySettled) => {
          markPrimarySettled();
        },
        async () => {
          throw cleanupFailure;
        },
      ),
    ).rejects.toBe(cleanupFailure);
  });

  it("does not clean up a successful primary path without settlement proof", async () => {
    const cleanup = vi.fn(async () => undefined);

    await expect(
      withCleanupAfterPrimarySettlement(async () => "unsettled result", cleanup),
    ).resolves.toBe("unsettled result");
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("returns the primary result after one successful cleanup", async () => {
    const cleanup = vi.fn(async () => undefined);

    await expect(
      withCleanupAfterPrimarySettlement(async (markPrimarySettled) => {
        markPrimarySettled();
        return "primary result";
      }, cleanup),
    ).resolves.toBe("primary result");
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
