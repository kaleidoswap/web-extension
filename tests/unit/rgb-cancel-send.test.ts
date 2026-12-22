import { describe, expect, it, vi } from "vitest";
import { cancelPendingRgbSend } from "@/background/rgb-cancel-send";

const send = (status: string, batchTransferIdx = 7, kind = "Send") => ({
  idx: 70,
  batchTransferIdx,
  kind,
  status,
  assetId: "rgb:usdt",
});

/** An adapter whose transfer list changes once the fail call ran. */
function adapter(before: unknown[], after: unknown[]) {
  let failed = false;
  const failRgbTransfers = vi.fn(async () => {
    failed = true;
    return { changed: true };
  });
  return {
    failRgbTransfers,
    listTransfers: vi.fn(async () => (failed ? after : before)),
  };
}

describe("cancel a pending RGB send", () => {
  it("fails the send's own batch while it waits for the recipient", async () => {
    const a = adapter([send("WaitingCounterparty")], [send("Failed")]);
    await expect(cancelPendingRgbSend(a, 7)).resolves.toEqual({ outcome: "cancelled" });
    expect(a.failRgbTransfers).toHaveBeenCalledWith({ batchTransferIdx: 7, noAssetOnly: false });
  });

  it("reports a send the recipient accepted during the cancel as gone ahead", async () => {
    const a = adapter([send("WaitingCounterparty")], [send("WaitingConfirmations")]);
    await expect(cancelPendingRgbSend(a, 7)).resolves.toEqual({ outcome: "accepted" });
  });

  it.each(["WaitingConfirmations", "Settled", "Failed"])(
    "leaves a send in %s alone",
    async (status) => {
      const a = adapter([send(status)], []);
      await expect(cancelPendingRgbSend(a, 7)).resolves.toEqual({
        outcome: "not-cancellable",
        status,
      });
      expect(a.failRgbTransfers).not.toHaveBeenCalled();
    },
  );

  it("never fails a receive, or another batch", async () => {
    const receive = adapter([send("WaitingCounterparty", 7, "ReceiveBlind")], []);
    await expect(cancelPendingRgbSend(receive, 7)).resolves.toMatchObject({
      outcome: "not-cancellable",
    });
    const other = adapter([send("WaitingCounterparty", 8)], []);
    await expect(cancelPendingRgbSend(other, 7)).resolves.toMatchObject({
      outcome: "not-cancellable",
    });
    expect(receive.failRgbTransfers).not.toHaveBeenCalled();
    expect(other.failRgbTransfers).not.toHaveBeenCalled();
  });
});
