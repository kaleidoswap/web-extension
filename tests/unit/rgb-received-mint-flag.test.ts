import { describe, expect, it } from "vitest";
import { flagReceivedMintLocks } from "@/lib/transfers/rgb-lib-transfers";

describe("flagReceivedMintLocks", () => {
  const rows = [
    { recipient_id: "r1", kind: "ReceiveBlind", status: "WaitingCounterparty" },
    { recipient_id: "r2", kind: "ReceiveWitness", status: "WaitingCounterparty" },
    { recipient_id: "r3", kind: "ReceiveBlind", status: "WaitingConfirmations" },
    { recipient_id: "r4", kind: "Send", status: "WaitingCounterparty" },
    { recipient_id: "r5", kind: "ReceiveBlind", status: "WaitingCounterparty" },
  ];

  it("flags only waiting receives that a checked mint pays", async () => {
    const asked: string[] = [];
    const out = await flagReceivedMintLocks(rows, async (id) => {
      asked.push(id);
      if (id === "r5") throw new Error("lookup failed");
      return id === "r1" ? { lockId: "ab" } : null;
    });
    expect(asked.sort()).toEqual(["r1", "r2", "r5"]);
    expect(out.map((t) => t.mint_lock_pending === true)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});
