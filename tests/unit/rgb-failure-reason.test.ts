import { describe, expect, it } from "vitest";
import { rgbFailureReason } from "@/lib/transfers/rgb-failure-reason";

describe("rgbFailureReason", () => {
  const failedSend = { kind: "Send", status: "Failed", expiration: 1_000, updated_at: 500 };

  it("only explains failed transfers", () => {
    expect(rgbFailureReason({ ...failedSend, status: "Settled" })).toBeNull();
  });

  it("says when the user cancelled the send", () => {
    expect(rgbFailureReason({ ...failedSend, cancelled_by_user: true })).toBe("cancelledByYou");
  });

  it("tells an expired send from one the recipient didn't take", () => {
    expect(rgbFailureReason({ ...failedSend, updated_at: 1_200 })).toBe("sendExpired");
    expect(rgbFailureReason(failedSend)).toBe("sendNotDelivered");
    expect(rgbFailureReason({ kind: "Send", status: "Failed" })).toBe("sendNotDelivered");
  });

  it("explains failed receives", () => {
    expect(
      rgbFailureReason({
        kind: "ReceiveBlind",
        status: "Failed",
        expiration: 1_000,
        updated_at: 1_000,
      }),
    ).toBe("receiveExpired");
    expect(rgbFailureReason({ kind: "ReceiveWitness", status: "Failed" })).toBe("receiveCancelled");
  });
});
