// @vitest-environment jsdom
//
// The UI half of the retry gate (ClickUp 86cb62a93).
//
// `transfer-errors.test.ts` proves the decision layer: given an error class and
// observed submission state, a resend is offered only where it is provably safe.
// That says nothing about whether the screen honours the verdict. This file
// drives the real `useWithdrawExecution` hook in a DOM and asserts the two
// things a user can actually reach:
//
//   1. `outcomeUnresolved` is set, which is what disables the submit button, and
//   2. the create-UTXOs modal — whose whole job is to bounce the user straight
//      back into the same send — stays shut.
//
// Rendering the whole Withdraw screen would mean mocking the wallet store, the
// background bridge and a dozen sibling hooks; the guarantee lives in the hook,
// so the hook is what gets rendered.

import { act, createElement, useEffect, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  executeWithdrawPlan: vi.fn(),
  getPaymentStatus: vi.fn(),
}));

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  getPaymentStatus: harness.getPaymentStatus,
}));

vi.mock("@/lib/transfers/withdraw-execution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transfers/withdraw-execution")>()),
  executeWithdrawPlan: harness.executeWithdrawPlan,
}));

// react-i18next isn't initialized in this test's module graph (no `@/i18n`
// import), so the real `useTranslation` would return the bare key instead of
// interpolated text. Stub it with the same English template `en.ts` uses.
// `useWithdrawExecution` also pulls in `translateCaughtError`, which imports
// `@/i18n` for `normalizeLanguage` — that module calls `i18n.use(initReactI18next)`
// at load time, so the mock must export a no-op `initReactI18next` too or that
// `.use()` call throws.
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const templates: Record<string, string> = {
        "errors.paymentFailedWithMessage": "Payment failed: {{message}}",
      };
      let text = templates[key] ?? key;
      for (const [name, value] of Object.entries(options ?? {})) {
        text = text.replaceAll(`{{${name}}}`, String(value));
      }
      return text;
    },
    i18n: { language: "en" },
  }),
}));

import { useWithdrawExecution } from "@/hooks/use-withdraw-execution";

let root: Root | null = null;

interface Observed {
  outcomeUnresolved: boolean;
  showCreateUtxosModal: boolean;
  paymentStatus: string | null;
  fundedSwapId: string | null;
}

const validationErrors: Array<string | null> = [];
const toasts: Array<{ title?: string; description?: string }> = [];

// A single mutable holder rather than reassigned module bindings: writing to
// outer variables during render is impure (React may render twice), so the
// probe mutates this from an effect instead.
const observed: Observed & { confirmSend: (() => Promise<void>) | null } = {
  outcomeUnresolved: false,
  showCreateUtxosModal: false,
  paymentStatus: null,
  fundedSwapId: null,
  confirmSend: null,
};

/**
 * Minimum viable arguments for an RGB-L1 on-chain send. Everything the failure
 * path does not read is a stub — the hook is being exercised for its error
 * handling, not its happy path.
 */
function makeArgs() {
  return {
    addressType: "rgb" as never,
    destination: "utxob:test-recipient",
    resolvedDestination: "utxob:test-recipient",
    setResolvedDestination: () => {},
    decodedLnInvoice: null,
    setDecodedLnInvoice: () => {},
    decodedRgbInvoice: {
      asset_id: "rgb:testasset",
      recipient_id: "utxob:test-recipient",
    } as never,
    lnurlPayData: null,
    setValidationError: (v: string | null) => {
      validationErrors.push(v);
    },
    clearDestination: () => {},
    selectedAssetId: "rgb:testasset",
    setSelectedAssetId: () => {},
    amount: "1",
    setAmount: () => {},
    feeRate: "normal" as const,
    feeRates: { slow: 1, normal: 2, fast: 3 },
    witnessAmountSat: 0,
    donation: false,
    setDonation: () => {},
    selectedRouteSummary: undefined,
    allAssets: [{ asset_id: "rgb:testasset", ticker: "TST", name: "Test", precision: 0 }] as never,
    firstConnectedProtocol: "RGB_L1" as never,
    scheduleBalanceRefresh: () => {},
    toast: ((t: { title?: string; description?: string }) => {
      toasts.push(t);
    }) as never,
  };
}

const Probe: FunctionComponent = () => {
  const state = useWithdrawExecution(makeArgs() as never);
  useEffect(() => {
    observed.outcomeUnresolved = state.outcomeUnresolved;
    observed.showCreateUtxosModal = state.showCreateUtxosModal;
    observed.paymentStatus = state.paymentStatus;
    observed.fundedSwapId = state.fundedSwapId;
    observed.confirmSend = state.handleConfirmSend;
  });
  return createElement("div", null, state.outcomeUnresolved ? "unresolved" : "clear");
};

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(Probe));
    await Promise.resolve();
  });
}

async function send() {
  await act(async () => {
    await observed.confirmSend?.();
  });
}

/**
 * An error shaped like a real BackgroundApiError: the route attaches the
 * verdict to the thrown error's `data`, and the message boundary nests that
 * under the response's own `data` — so the popup reads `err.data.data`.
 */
function relayedFailure(transferError: unknown): Error {
  const err = new Error("send failed");
  (err as Error & { data?: unknown }).data = { data: { transferError } };
  return err;
}

beforeEach(() => {
  validationErrors.length = 0;
  toasts.length = 0;
  observed.outcomeUnresolved = false;
  observed.showCreateUtxosModal = false;
  observed.paymentStatus = null;
  observed.confirmSend = null;
  harness.executeWithdrawPlan.mockReset();
});

afterEach(async () => {
  if (root) {
    const current = root;
    await act(async () => {
      current.unmount();
    });
    root = null;
  }
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("withdraw UI — a transfer that may already be on the wire", () => {
  it("blocks re-submission when the background reports it submitted", async () => {
    harness.executeWithdrawPlan.mockRejectedValue(
      relayedFailure({
        classification: { retryability: "unknown", category: "unknown" },
        assessment: { state: "submitted", requiresCleanup: false },
        decision: {
          action: "inspect",
          allowsResend: false,
          reason: "reported submitted",
        },
      }),
    );

    await mount();
    await send();

    // This flag is what `canSubmit` in Withdraw.tsx reads to disable the button.
    expect(observed.outcomeUnresolved).toBe(true);
    expect(document.body.textContent).toContain("unresolved");
  });

  it("does not open the create-UTXOs prompt for an unresolved outcome", async () => {
    // The prompt's onCreated handler calls handleConfirmSend directly, so
    // opening it at all would re-send a transfer that may be live — even
    // though the error itself is the colorable-UTXO one that is normally safe.
    harness.executeWithdrawPlan.mockRejectedValue(
      relayedFailure({
        classification: {
          retryability: "safe",
          category: "insufficient-allocations",
        },
        assessment: { state: "submitted", requiresCleanup: false },
        decision: { action: "inspect", allowsResend: false, reason: "reported submitted" },
      }),
    );

    await mount();
    await send();

    expect(observed.showCreateUtxosModal).toBe(false);
    expect(observed.outcomeUnresolved).toBe(true);
  });

  it("shows the do-not-retry copy rather than the engine message", async () => {
    harness.executeWithdrawPlan.mockRejectedValue(
      relayedFailure({
        classification: { retryability: "unsafe", category: "broadcast-failed" },
        assessment: null,
        decision: { action: "inspect", allowsResend: false, reason: "broadcast stage" },
      }),
    );

    await mount();
    await send();

    const banner = validationErrors.filter(Boolean).at(-1) ?? "";
    expect(banner).toContain("may already have been sent");
    expect(banner).not.toContain("Failed broadcast");
    expect(banner).not.toContain("{");

    const toast = toasts.at(-1);
    expect(toast?.title).toBe("Transfer status unknown");
  });

  it("hands a funded Intents swap to the swap screen instead of announcing a payment", async () => {
    harness.executeWithdrawPlan.mockResolvedValue({
      status: "swap-funded",
      txResult: { rfqId: "rfq-9" },
      paymentProtocol: "ARKADE",
      swapId: "rfq-9",
      refetchDelayMs: 0,
    });

    await mount();
    await send();

    expect(observed.paymentStatus).toBe("swap-funded");
    expect(observed.fundedSwapId).toBe("rfq-9");
    expect(toasts).toHaveLength(0);
  });

  it("still allows the safe path through, so the gate is not just a blanket block", async () => {
    // A verified pre-broadcast failure with nothing on the wire: the
    // colorable-UTXO prompt is exactly the right response here.
    // The prompt is opened off the raw message, so the rejection has to look
    // like the real thing rather than only carrying the structured verdict.
    harness.executeWithdrawPlan.mockRejectedValue(
      Object.assign(new Error("Insufficient allocations"), {
        data: {
          data: {
            transferError: {
              classification: { retryability: "safe", category: "insufficient-allocations" },
              assessment: { state: "not-submitted", requiresCleanup: false },
              decision: { action: "retry", allowsResend: true, reason: "nothing sent" },
            },
          },
        },
      }),
    );

    await mount();
    await send();

    expect(observed.outcomeUnresolved).toBe(false);
    expect(observed.showCreateUtxosModal).toBe(true);
  });

  it("treats a verdict-less unrecognised failure as a plain failure, not a lockout", async () => {
    // No verdict means the failure either never dispatched (validation, LNURL
    // resolution) or came from a rail without the evidence machinery. Locking
    // the button there punished errors that provably never left the popup, so
    // these keep the pre-verdict behavior: show the reason, allow correcting.
    harness.executeWithdrawPlan.mockRejectedValue(new Error("some unrecognised failure"));

    await mount();
    await send();

    expect(observed.outcomeUnresolved).toBe(false);
    expect(observed.showCreateUtxosModal).toBe(false);
    expect(observed.paymentStatus).toBe("failed");
    const banner = validationErrors.filter(Boolean).at(-1) ?? "";
    expect(banner).toContain("Payment failed: some unrecognised failure");
  });

  it("still locks without a verdict when the message itself proves broadcast was reached", async () => {
    // rgb-lib's "Failed broadcast" is raised at the broadcast stage; even with
    // no background verdict, the local classifier marks it unsafe and the gate
    // must hold.
    harness.executeWithdrawPlan.mockRejectedValue(new Error("Failed broadcast: tx rejected"));

    await mount();
    await send();

    expect(observed.outcomeUnresolved).toBe(true);
    expect(observed.showCreateUtxosModal).toBe(false);
  });
});

describe("withdraw UI — a payment still pending when status polling gives up", () => {
  it("keeps the send blocked and points to Activity instead of inviting a retry", async () => {
    vi.useFakeTimers();
    try {
      // Status lookups never reach a terminal state.
      harness.getPaymentStatus.mockResolvedValue({ status: "pending" });
      harness.executeWithdrawPlan.mockResolvedValue({
        status: "pending",
        paymentHash: "SparkLightningSendRequest:slow",
        paymentProtocol: "SPARK",
        txResult: null,
      });

      await mount();
      await send();
      expect(observed.paymentStatus).toBe("pending");
      expect(observed.outcomeUnresolved).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3 * 60_000 + 10_000);
      });

      expect(observed.outcomeUnresolved).toBe(true);
      expect(validationErrors.at(-1)).toContain("check Activity before paying again");
    } finally {
      vi.useRealTimers();
    }
  });
});
