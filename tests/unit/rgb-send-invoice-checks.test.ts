import { afterEach, describe, expect, it, vi } from "vitest";
import {
  rgbInvoiceExpiryIssue,
  validateWithdrawReview,
  RGB_INVOICE_EXPIRY_MARGIN_SECS,
} from "@/lib/transfers/withdraw-execution";
import { mapWasmInvoiceData } from "@/protocols/rgb-l1/wasm-loader";
import { findRgbSendToRecipient } from "@/lib/transfers/rgb-transfer-phase";
import { classifyTransferError } from "@/lib/transfers/transfer-errors";
import { decideRecovery } from "@/lib/transfers/submission-state";
import { transferErrorCopy } from "@/lib/transfers/transfer-error-copy";
import {
  RGB_PENDING_SENDS_ALARM,
  countPendingRgbSends,
  handleRgbPendingSendsAlarm,
} from "@/background/rgb-pending-sends";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";

vi.mock("@utexo/rgb-lib-wasm", () => ({ default: vi.fn(), init: vi.fn() }));

const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;

describe("RGB invoice expiry", () => {
  it("keeps the expiry when decoding with rgb-lib-wasm", () => {
    expect(
      mapWasmInvoiceData({ recipientId: "bc:utxob:x", expirationTimestamp: BigInt(NOW + 60) })
        .expiration_timestamp,
    ).toBe(NOW + 60);
    expect(mapWasmInvoiceData({ recipientId: "bc:utxob:x" }).expiration_timestamp).toBeUndefined();
  });

  it("keeps the network when decoding with rgb-lib-wasm", () => {
    expect(mapWasmInvoiceData({ recipientId: "bc:utxob:x", network: "Signet" }).network).toBe(
      "Signet",
    );
    expect(mapWasmInvoiceData({ recipientId: "bc:utxob:x" }).network).toBeUndefined();
  });

  it("rejects expired invoices and those inside the send margin", () => {
    expect(rgbInvoiceExpiryIssue(NOW - 1, NOW_MS)).toBe("expired");
    expect(rgbInvoiceExpiryIssue(NOW + RGB_INVOICE_EXPIRY_MARGIN_SECS, NOW_MS)).toBe(
      "expires-too-soon",
    );
    expect(rgbInvoiceExpiryIssue(NOW + RGB_INVOICE_EXPIRY_MARGIN_SECS + 1, NOW_MS)).toBeNull();
    expect(rgbInvoiceExpiryIssue(undefined, NOW_MS)).toBeNull();
  });

  it("blocks the review of an expired RGB invoice", () => {
    const issue = validateWithdrawReview({
      addressType: "rgb",
      enteredAssetAmountRaw: 1,
      assetBalance: 10,
      maxRgbLightningCapacityMsat: 0,
      rgbInvoiceExpiresAt: Math.floor(Date.now() / 1000) - 5,
      formatAvailableBalance: String,
      t: (key) => key,
    });
    expect(issue?.description).toBe("errors.rgbInvoiceExpired");
  });
});

describe("already-paid RGB invoice", () => {
  it("finds this wallet's own live send to the recipient", () => {
    const rows = [
      { recipient_id: "r1", kind: "Send", status: "Failed" },
      { recipient_id: "r1", kind: "ReceiveBlind", status: "Settled" },
      { recipient_id: "r2", kind: "Send", status: "WaitingCounterparty" },
    ];
    expect(findRgbSendToRecipient(rows, "r1")).toBeNull();
    expect(findRgbSendToRecipient(rows, "r2")).toBe(rows[2]);
    expect(
      findRgbSendToRecipient(
        [{ recipient_id: "r3", kind: { Send: {} }, status: { Settled: {} } }],
        "r3",
      ),
    ).not.toBeNull();
  });

  it("maps a used recipient id to a clear error, not an unresolved outcome", () => {
    const c = classifyTransferError(new Error("Recipient ID already used"));
    expect(c).toMatchObject({ category: "invoice-already-paid", retryability: "safe" });
    // The earlier send of this invoice is submitted evidence; it must not block the asset.
    const d = decideRecovery(c, { state: "submitted", requiresCleanup: false });
    expect(d.action).toBe("edit-input");
    expect(transferErrorCopy(c.category, d).detail).toMatch(/already been paid/);
  });

  it("maps the engine's expiry refusal the same way", () => {
    const c = classifyTransferError(new Error("The RGB invoice expires too soon to pay"));
    expect(c.category).toBe("invoice-expired");
    expect(decideRecovery(c, { state: "submitted", requiresCleanup: false }).action).toBe(
      "edit-input",
    );
  });
});

describe("pending RGB send refresh alarm", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubAlarms() {
    const clear = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("chrome", { ...chrome, alarms: { clear, get: vi.fn(), create: vi.fn() } });
    return clear;
  }

  it("counts only outgoing transfers that are not settled or failed", () => {
    expect(
      countPendingRgbSends([
        { kind: "Send", status: "WaitingCounterparty" },
        { kind: "Send", status: "WaitingConfirmations" },
        { kind: "Send", status: "Settled" },
        { kind: "ReceiveBlind", status: "WaitingCounterparty" },
      ]),
    ).toBe(2);
  });

  it("refreshes while a send waits and stops once it settles", async () => {
    const clear = stubAlarms();
    const listTransfers = vi
      .fn()
      .mockResolvedValueOnce([{ kind: "Send", status: "WaitingCounterparty" }])
      .mockResolvedValueOnce([{ kind: "Send", status: "Settled" }]);
    const adapter = {
      isConnected: () => true,
      listAssets: vi.fn().mockResolvedValue([{ id: "BTC" }, { id: "rgb:a" }]),
      listTransfers,
    };
    const protocolManager = { getAdapter: () => adapter } as unknown as ProtocolManager;
    const refresh = vi.fn().mockResolvedValue(undefined);

    expect(await handleRgbPendingSendsAlarm({ protocolManager, refresh })).toBe(1);
    expect(refresh).toHaveBeenCalledWith("RGB_L1");
    expect(listTransfers).toHaveBeenCalledWith({ asset_id: "rgb:a" });
    expect(clear).not.toHaveBeenCalled();

    expect(await handleRgbPendingSendsAlarm({ protocolManager, refresh })).toBe(0);
    expect(clear).toHaveBeenCalledWith(RGB_PENDING_SENDS_ALARM);
  });

  it("keeps the alarm when a listing fails, and stops when no RGB wallet is connected", async () => {
    const clear = stubAlarms();
    const adapter = {
      isConnected: () => true,
      listAssets: vi.fn().mockResolvedValue([{ id: "rgb:a" }]),
      listTransfers: vi.fn().mockRejectedValue(new Error("offline")),
    };
    const refresh = vi.fn().mockResolvedValue(undefined);
    await handleRgbPendingSendsAlarm({
      protocolManager: { getAdapter: () => adapter } as unknown as ProtocolManager,
      refresh,
    });
    expect(clear).not.toHaveBeenCalled();

    await handleRgbPendingSendsAlarm({
      protocolManager: {
        getAdapter: () => ({ isConnected: () => false }),
      } as unknown as ProtocolManager,
      refresh,
    });
    expect(clear).toHaveBeenCalledWith(RGB_PENDING_SENDS_ALARM);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
