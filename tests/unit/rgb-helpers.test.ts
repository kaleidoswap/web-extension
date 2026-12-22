import { describe, expect, it } from "vitest";
import {
  formatAmount,
  mapPaymentStatus,
  mapSwapStatus,
  mapTransferStatus,
  mapTransferType,
} from "@/protocols/rgb/helpers";

describe("formatAmount", () => {
  it("scales the raw integer by the asset's precision", () => {
    // 1 BTC = 100_000_000 sats with precision 8
    expect(formatAmount(100_000_000, 8)).toBe("1.00000000");
    // 12 345 with precision 2 → 123.45
    expect(formatAmount(12_345, 2)).toBe("123.45");
  });

  it("emits exactly `precision` fractional digits (no trimming)", () => {
    // toFixed semantics — caller can trim trailing zeros if it wants
    // a tighter rendering. Locked in so a future ".replace(/0+$/, '')"
    // doesn't accidentally land and break alignment-sensitive UIs.
    expect(formatAmount(0, 8)).toBe("0.00000000");
    expect(formatAmount(1, 4)).toBe("0.0001");
  });

  it("handles zero precision (integer asset)", () => {
    expect(formatAmount(42, 0)).toBe("42");
    expect(formatAmount(0, 0)).toBe("0");
  });
});

describe("mapTransferType", () => {
  it("returns 'send' for undefined (defensive default)", () => {
    // The SDK has shipped transfers without a `kind` field in the past;
    // defaulting to "send" is documented in the helper's comment.
    expect(mapTransferType(undefined)).toBe("send");
    expect(mapTransferType("")).toBe("send");
  });

  it("matches the lowercase 'receive' substring", () => {
    expect(mapTransferType("receive")).toBe("receive");
    expect(mapTransferType("receive_asset")).toBe("receive");
  });

  it("matches the PascalCase 'ReceiveAsset' SDK variant", () => {
    // Newer SDK shipped PascalCase enum-style strings — both branches
    // must keep mapping correctly.
    expect(mapTransferType("ReceiveAsset")).toBe("receive");
  });

  it("matches both 'send' lowercase and 'SendAsset' PascalCase variants", () => {
    expect(mapTransferType("send")).toBe("send");
    expect(mapTransferType("send_asset")).toBe("send");
    expect(mapTransferType("SendAsset")).toBe("send");
  });

  it("falls back to 'send' for an unrecognized kind (defensive)", () => {
    expect(mapTransferType("totally-unknown")).toBe("send");
  });
});

describe("mapTransferStatus", () => {
  it("returns 'pending' for undefined / empty", () => {
    expect(mapTransferStatus(undefined)).toBe("pending");
    expect(mapTransferStatus("")).toBe("pending");
  });

  it("maps both casings of 'Settled' to 'confirmed'", () => {
    expect(mapTransferStatus("Settled")).toBe("confirmed");
    expect(mapTransferStatus("settled")).toBe("confirmed");
  });

  it("maps both casings of 'Failed' to 'failed'", () => {
    expect(mapTransferStatus("Failed")).toBe("failed");
    expect(mapTransferStatus("failed")).toBe("failed");
  });

  it("maps RGB-specific 'WaitingCounterparty' to pending (UI keeps spinner)", () => {
    // This is the RGB lightning case where the transfer is in-flight on
    // the receiver side. Mapping to 'pending' (not 'failed') keeps the
    // UI honest — green-checking too early would mislead the user.
    expect(mapTransferStatus("WaitingCounterparty")).toBe("pending");
  });

  it("falls back to 'pending' for unrecognized statuses (defensive)", () => {
    expect(mapTransferStatus("Frozen")).toBe("pending");
    expect(mapTransferStatus("not-a-real-status")).toBe("pending");
  });
});

describe("mapPaymentStatus", () => {
  it("returns 'pending' for undefined / empty", () => {
    expect(mapPaymentStatus(undefined)).toBe("pending");
    expect(mapPaymentStatus("")).toBe("pending");
  });

  it("accepts all three observed success spellings", () => {
    // The SDK has shipped 'succeeded', 'success', 'Succeeded' across
    // versions — accepting all three insulates the wallet from upstream
    // casing/spelling churn.
    expect(mapPaymentStatus("succeeded")).toBe("confirmed");
    expect(mapPaymentStatus("success")).toBe("confirmed");
    expect(mapPaymentStatus("Succeeded")).toBe("confirmed");
  });

  it("maps both casings of 'failed' to 'failed'", () => {
    expect(mapPaymentStatus("failed")).toBe("failed");
    expect(mapPaymentStatus("Failed")).toBe("failed");
  });

  it("falls back to 'pending' for unrecognized statuses", () => {
    expect(mapPaymentStatus("InFlight")).toBe("pending");
    expect(mapPaymentStatus("not-real")).toBe("pending");
  });
});

describe("mapSwapStatus", () => {
  it("returns 'pending' for undefined / empty", () => {
    expect(mapSwapStatus(undefined)).toBe("pending");
    expect(mapSwapStatus("")).toBe("pending");
  });

  it("accepts the three success spellings", () => {
    expect(mapSwapStatus("completed")).toBe("confirmed");
    expect(mapSwapStatus("success")).toBe("confirmed");
    expect(mapSwapStatus("Completed")).toBe("confirmed");
    expect(mapSwapStatus("Succeeded")).toBe("confirmed");
  });

  it("accepts the three failure spellings", () => {
    // Maker / taker sides emit different strings — accepting all three
    // means a refactor on either side doesn't silently flip swaps to
    // pending.
    expect(mapSwapStatus("failed")).toBe("failed");
    expect(mapSwapStatus("error")).toBe("failed");
    expect(mapSwapStatus("Failed")).toBe("failed");
    expect(mapSwapStatus("Expired")).toBe("failed");
  });

  it("falls back to 'pending' for unrecognized statuses", () => {
    expect(mapSwapStatus("Initialized")).toBe("pending");
    expect(mapSwapStatus("not-real")).toBe("pending");
  });
});
