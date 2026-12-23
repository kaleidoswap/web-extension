import { describe, expect, it } from "vitest";

import {
  canRetryWithoutCheck,
  classifyTransferError,
  type TransferErrorClassification,
} from "@/lib/transfers/transfer-errors";
import {
  assessTransferSubmission,
  decideRecovery,
  extractTransferList,
} from "@/lib/transfers/submission-state";
import { TRANSFER_ERROR_STRINGS, transferErrorCopy } from "@/lib/transfers/transfer-error-copy";
import { STATIC_KEYS } from "@/i18n/static/keys";

/**
 * The safety property this whole module exists for: an error we have not
 * traced to a point in the send sequence must never read as safe to re-send.
 * If a future change makes the default "safe", this file is what catches it.
 */
describe("classifyTransferError — the default", () => {
  it("treats an unrecognised error as unknown, not safe", () => {
    const c = classifyTransferError(new Error("something nobody has seen before"));
    expect(c.category).toBe("unknown");
    expect(c.retryability).toBe("unknown");
    expect(canRetryWithoutCheck(c)).toBe(false);
  });

  it("treats a missing error as unknown", () => {
    expect(classifyTransferError(undefined).retryability).toBe("unknown");
    expect(classifyTransferError(null).retryability).toBe("unknown");
  });

  it("keeps the raw engine text for diagnostics without promising to render it", () => {
    const c = classifyTransferError(new Error("Insufficient allocations"));
    expect(c.rawMessage).toBe("Insufficient allocations");
  });
});

/**
 * These three strings are the ones the shipped code already auto-retries on.
 * Each is raised in rgb-lib's begin phase, which runs under dry_run and so
 * writes nothing and broadcasts nothing. Verified against rgb-lib's
 * `send_end_impl`: the broadcast branch is reached only via
 * `finalize_transfer_end`, which begin never calls.
 */
describe("classifyTransferError — verified pre-broadcast failures", () => {
  const preBroadcast: ReadonlyArray<[string, string]> = [
    ["Insufficient allocations", "insufficient-allocations"],
    ["InsufficientAllocationSlots", "insufficient-allocations"],
    ["No uncolored UTXOs are available (hint: call createutxos)", "insufficient-allocations"],
    ["Insufficient total assignments for asset: rgb:abc", "insufficient-assignments"],
    ["Not enough assets", "insufficient-assignments"],
    ["Insufficient bitcoin funds: needed 3600, available 3200", "insufficient-balance"],
  ];

  for (const [message, category] of preBroadcast) {
    it(`classifies "${message.slice(0, 42)}" as safe/${category}`, () => {
      const c = classifyTransferError(new Error(message));
      expect(c.category).toBe(category);
      expect(c.retryability).toBe("safe");
      expect(canRetryWithoutCheck(c)).toBe(true);
    });
  }

  it("marks the allocation and assignment cases as user-actionable", () => {
    expect(classifyTransferError(new Error("Insufficient allocations")).userActionable).toBe(true);
    expect(classifyTransferError(new Error("Insufficient total assignments")).userActionable).toBe(
      true,
    );
  });
});

describe("classifyTransferError — failures that reached broadcast", () => {
  it("marks Failed broadcast as unsafe, never retryable", () => {
    const c = classifyTransferError(new Error("Failed broadcast: connection reset"));
    expect(c.category).toBe("broadcast-failed");
    expect(c.retryability).toBe("unsafe");
    expect(canRetryWithoutCheck(c)).toBe(false);
  });

  it("does not let a connection error masquerade as safe", () => {
    // A node that stops answering mid-send may have done everything asked of
    // it. Actionable for the user, but never auto-retryable.
    const c = classifyTransferError(new Error("Wallet is offline. Hint: call go_online"));
    expect(c.category).toBe("connection");
    expect(c.retryability).toBe("unknown");
    expect(c.userActionable).toBe(true);
    expect(canRetryWithoutCheck(c)).toBe(false);
  });
});

describe("extractTransferList", () => {
  it("accepts the bare array the wasm binding returns", () => {
    expect(extractTransferList([{ status: "Settled" }])).toHaveLength(1);
  });

  it("accepts the wrapped shape the RLN client returns", () => {
    expect(extractTransferList({ transfers: [{ status: "Settled" }] })).toHaveLength(1);
  });

  it("does not read anything else as an empty list", () => {
    for (const raw of [null, "nope", {}, { transfers: "nope" }]) {
      expect(extractTransferList(raw)).toBeNull();
      expect(assessTransferSubmission(raw).state).toBe("unknown");
    }
    expect(assessTransferSubmission([]).state).toBe("not-submitted");
  });
});

describe("assessTransferSubmission", () => {
  it("reads WaitingCounterparty as submitted", () => {
    // The critical case. Nothing is broadcast yet, but the next refresh
    // broadcasts it as soon as recipients ACK — so it must never read as safe.
    const a = assessTransferSubmission([{ status: "WaitingCounterparty", txid: "aa" }]);
    expect(a.state).toBe("submitted");
    expect(a.requiresCleanup).toBe(false);
  });

  it("reads WaitingConfirmations and WaitingSafeHeight as submitted", () => {
    for (const status of ["WaitingConfirmations", "WaitingSafeHeight"]) {
      expect(assessTransferSubmission([{ status, txid: "aa" }]).state).toBe("submitted");
    }
  });

  it("reads a Settled row as submitted only when the txid ties it to this send", () => {
    // With a matching txid, a settled row is proof this exact send confirmed.
    expect(assessTransferSubmission([{ status: "Settled", txid: "aa" }], "aa").state).toBe(
      "submitted",
    );
    // Without one it is history: a send that failed seconds ago cannot already
    // be settled, and every funded wallet has settled receives for its assets.
    expect(assessTransferSubmission([{ status: "Settled", txid: "aa" }]).state).toBe(
      "not-submitted",
    );
  });

  it("ignores receive and issuance rows — they are not this send", () => {
    const history = [
      { status: "WaitingCounterparty", kind: "ReceiveBlind" },
      { status: "WaitingConfirmations", kind: "Issuance" },
    ];
    expect(assessTransferSubmission(history).state).toBe("not-submitted");
    // The same statuses on a send row still count.
    expect(assessTransferSubmission([{ status: "WaitingCounterparty", kind: "Send" }]).state).toBe(
      "submitted",
    );
  });

  it("treats a transport that cannot answer as unknown, not as an empty wallet", () => {
    // The NWC client marks a swallowed unsupported-method error; a synthesized
    // empty list must not read as proof that nothing was sent.
    const a = assessTransferSubmission({ transfers: [], unsupported: true });
    expect(a.state).toBe("unknown");
  });

  it("reads Initiated as not submitted but needing cleanup first", () => {
    const a = assessTransferSubmission([{ status: "Initiated", txid: "aa" }]);
    expect(a.state).toBe("not-submitted");
    expect(a.requiresCleanup).toBe(true);
  });

  it("reads Failed as not submitted, inputs released", () => {
    const a = assessTransferSubmission([{ status: "Failed", txid: "aa" }]);
    expect(a.state).toBe("not-submitted");
    expect(a.requiresCleanup).toBe(false);
  });

  it("reads no transfers at all as not submitted", () => {
    expect(assessTransferSubmission([]).state).toBe("not-submitted");
  });

  it("treats an unrecognised status as unknown rather than safe", () => {
    const a = assessTransferSubmission([{ status: "SomeFutureState", txid: "aa" }]);
    expect(a.state).toBe("unknown");
  });

  it("treats a txid the wallet has no record of as unknown, not safe", () => {
    const a = assessTransferSubmission([{ status: "Settled", txid: "bb" }], "aa");
    expect(a.state).toBe("unknown");
  });

  it("answers for the whole wallet when any transfer is submitted", () => {
    const a = assessTransferSubmission([{ status: "Failed" }, { status: "WaitingCounterparty" }]);
    expect(a.state).toBe("submitted");
  });

  it("is case-insensitive about status casing", () => {
    // rgb-lib casing has drifted between releases; helpers.ts already accepts
    // both, and a casing change must not turn a submitted transfer into a
    // silent "unknown" that later reads as retryable.
    expect(assessTransferSubmission([{ status: "waitingcounterparty" }]).state).toBe("submitted");
    expect(assessTransferSubmission([{ status: "SETTLED", txid: "aa" }], "aa").state).toBe(
      "submitted",
    );
  });
});

describe("decideRecovery", () => {
  const safe: TransferErrorClassification = {
    category: "insufficient-allocations",
    retryability: "safe",
    userActionable: true,
    rawMessage: "Insufficient allocations",
  };
  const unknown: TransferErrorClassification = {
    category: "unknown",
    retryability: "unknown",
    userActionable: false,
    rawMessage: "???",
  };
  const unsafe: TransferErrorClassification = {
    category: "broadcast-failed",
    retryability: "unsafe",
    userActionable: false,
    rawMessage: "Failed broadcast: x",
  };

  it("offers a direct retry for a verified pre-broadcast failure", () => {
    const d = decideRecovery(safe, { state: "not-submitted", requiresCleanup: false });
    expect(d.action).toBe("retry");
    expect(d.allowsResend).toBe(true);
  });

  it("requires cleanup first when a stuck transfer holds the inputs", () => {
    const d = decideRecovery(safe, { state: "not-submitted", requiresCleanup: true });
    expect(d.action).toBe("retry-after-cleanup");
    expect(d.allowsResend).toBe(true);
  });

  it("lets observed evidence override a safe-looking error", () => {
    // The whole point of asking: the string said safe, the wallet says sent.
    const d = decideRecovery(safe, { state: "submitted", requiresCleanup: false });
    expect(d.action).toBe("inspect");
    expect(d.allowsResend).toBe(false);
  });

  it("never offers a resend for a broadcast-stage failure", () => {
    for (const assessment of [
      null,
      { state: "not-submitted" as const, requiresCleanup: false },
      { state: "unknown" as const, requiresCleanup: false },
    ]) {
      expect(decideRecovery(unsafe, assessment).allowsResend).toBe(false);
    }
  });

  it("refuses to resend on an unknown error when the status check gave nothing", () => {
    expect(decideRecovery(unknown, null).allowsResend).toBe(false);
    expect(decideRecovery(unknown, { state: "unknown", requiresCleanup: false }).allowsResend).toBe(
      false,
    );
  });

  it("allows a resend on an unknown error only once status proves nothing was sent", () => {
    const d = decideRecovery(unknown, { state: "not-submitted", requiresCleanup: false });
    expect(d.action).toBe("retry");
    expect(d.allowsResend).toBe(true);
  });

  it("sends the user back to the form when the input itself is wrong", () => {
    const d = decideRecovery(
      { category: "invalid-recipient", retryability: "safe" },
      { state: "not-submitted", requiresCleanup: false },
    );
    expect(d.action).toBe("edit-input");
    expect(d.allowsResend).toBe(false);
  });

  it("routes an unsupported operation to input editing, not a pointless retry", () => {
    const d = decideRecovery({ category: "unsupported", retryability: "safe" }, null);
    expect(d.action).toBe("edit-input");
    expect(d.allowsResend).toBe(false);
  });
});

/**
 * A table-driven sweep asserting the safety property directly. A resend may be
 * offered only when one of two things is true:
 *
 *   a) the error itself is verified pre-broadcast, which is proof on its own
 *      and needs no status check — this is the existing fast path; or
 *   b) the status check positively reported nothing was sent.
 *
 * And never when evidence says the transfer is submitted, or the error reached
 * the broadcast stage. This is the regression net for W3's gating.
 */
describe("no combination offers an unsafe resend", () => {
  type AssessmentLike = null | {
    state: "submitted" | "not-submitted" | "unknown";
    requiresCleanup: boolean;
  };

  const classes: TransferErrorClassification[] = [
    {
      category: "insufficient-allocations",
      retryability: "safe",
      userActionable: true,
      rawMessage: "",
    },
    { category: "connection", retryability: "unknown", userActionable: true, rawMessage: "" },
    { category: "unknown", retryability: "unknown", userActionable: false, rawMessage: "" },
    { category: "broadcast-failed", retryability: "unsafe", userActionable: false, rawMessage: "" },
  ];

  const states: AssessmentLike[] = [
    null,
    { state: "submitted", requiresCleanup: false },
    { state: "not-submitted", requiresCleanup: false },
    { state: "not-submitted", requiresCleanup: true },
    { state: "unknown", requiresCleanup: false },
  ];

  for (const c of classes) {
    for (const s of states) {
      const label = `${c.retryability} error / ${s ? s.state : "no evidence"}`;
      it(`holds for ${label}`, () => {
        const d = decideRecovery(c, s);
        if (d.allowsResend) {
          expect(c.retryability).not.toBe("unsafe");
          expect(s?.state).not.toBe("submitted");
          expect(c.retryability === "safe" || s?.state === "not-submitted").toBe(true);
        }
      });
    }
  }

  it("offers no resend for any unsafe error, whatever the evidence", () => {
    const unsafeClass = classes[3];
    for (const s of states) {
      expect(decideRecovery(unsafeClass, s).allowsResend).toBe(false);
    }
  });

  it("offers no resend whenever the wallet reports the transfer submitted", () => {
    const submitted: AssessmentLike = { state: "submitted", requiresCleanup: false };
    for (const c of classes) {
      expect(decideRecovery(c, submitted).allowsResend).toBe(false);
    }
  });
});

/**
 * Every string the failure surface can render must be reachable by the DOM
 * localizer, or it ships as English in all eight locales. The i18n ratchet only
 * scans `.tsx` JSX and a few `.ts` key names, so copy added to a new category
 * here could slip past it — this closes that gap directly.
 */
describe("transfer error copy is translatable", () => {
  it("registers every renderable string with the localizer", () => {
    const missing = TRANSFER_ERROR_STRINGS.filter(
      (s) => !(STATIC_KEYS as readonly string[]).includes(s),
    );
    expect(missing, `add these to src/i18n/static/keys.ts and the eight locales`).toEqual([]);
  });

  it("routes an unresolved outcome to the do-not-retry copy, whatever the category", () => {
    const inspect = { allowsResend: false, action: "inspect" as const };
    for (const category of ["unknown", "connection", "broadcast-failed", "insufficient-balance"]) {
      const copy = transferErrorCopy(category, inspect);
      expect(copy.title).toBe("Transfer status unknown");
      expect(copy.detail).toContain("Don't try again");
    }
  });

  it("never renders raw engine text", () => {
    // The old surface concatenated err.message and a JSON diagnostics blob.
    const copy = transferErrorCopy("insufficient-assignments", {
      allowsResend: true,
      action: "retry",
    });
    expect(copy.detail).not.toContain("Insufficient total assignments");
    expect(copy.detail).not.toContain("{");
  });

  it("falls back to the unknown detail for a category with no copy", () => {
    const copy = transferErrorCopy("a-category-nobody-wrote-copy-for", {
      allowsResend: true,
      action: "retry",
    });
    expect(copy.detail).toBe(
      "The transfer didn't go through. Copy the details or export diagnostics if it continues.",
    );
  });
});
