import { describe, expect, it } from "vitest";
import { rgbTransferPhase } from "@/lib/transfers/rgb-transfer-phase";

describe("rgbTransferPhase", () => {
  it("names each unsettled stage by the side the wallet is on", () => {
    expect(rgbTransferPhase("Initiated", "Send")).toBe("preparing");
    expect(rgbTransferPhase("WaitingCounterparty", "Send")).toBe("awaitingRecipient");
    expect(rgbTransferPhase("WaitingCounterparty", "ReceiveBlind")).toBe("awaitingPayment");
    expect(rgbTransferPhase("WaitingCounterparty", { ReceiveWitness: null })).toBe(
      "awaitingPayment",
    );
    expect(rgbTransferPhase({ WaitingBroadcast: null }, "Send")).toBe("broadcasting");
    expect(rgbTransferPhase("WaitingConfirmations", "Mint")).toBe("confirming");
  });

  it("tells a received mint waiting for its bridge lock from an unpaid receive", () => {
    expect(rgbTransferPhase("WaitingCounterparty", "ReceiveWitness", true)).toBe("checkingBridge");
    expect(rgbTransferPhase("WaitingCounterparty", "Send", true)).toBe("awaitingRecipient");
    expect(rgbTransferPhase("WaitingConfirmations", "ReceiveBlind", true)).toBe("confirming");
  });

  it("has no phase once settled or failed", () => {
    expect(rgbTransferPhase("Settled", "Send")).toBeNull();
    expect(rgbTransferPhase("Failed", "ReceiveBlind")).toBeNull();
    expect(rgbTransferPhase(undefined, "Send")).toBeNull();
  });
});

describe("rgb-lib TransferStatus coverage", () => {
  // Every status rgb-lib can report. A new one must be added here, so it gets a
  // phase or a deliberate "no phase" instead of silently showing a bare Pending.
  const PHASES: Record<string, string | null> = {
    Initiated: "preparing",
    WaitingCounterparty: "awaitingRecipient",
    WaitingSafeHeight: "waitingSafeHeight",
    WaitingBroadcast: "broadcasting",
    WaitingConfirmations: "confirming",
    Settled: null, // terminal
    Failed: null, // terminal
  };

  it.each(Object.entries(PHASES))("%s maps to %s", (status, phase) => {
    expect(rgbTransferPhase(status, "Send")).toBe(phase);
    expect(rgbTransferPhase({ [status]: null }, "ReceiveBlind")).toBe(
      status === "WaitingCounterparty" ? "awaitingPayment" : phase,
    );
  });

  it("only terminal statuses are phase-less", () => {
    const phaseless = Object.entries(PHASES)
      .filter(([, p]) => p === null)
      .map(([s]) => s);
    expect(phaseless.sort()).toEqual(["Failed", "Settled"]);
  });
});
