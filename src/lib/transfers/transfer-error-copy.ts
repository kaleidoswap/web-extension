/**
 * User-facing copy for a failed transfer.
 *
 * The rule this module enforces is that no engine text reaches the user. The
 * previous surface rendered `err.message` plus a `JSON.stringify` of the
 * diagnostics object into both an inline banner and a toast, which meant a
 * wallet user read "Insufficient total assignments for asset: rgb:2/..." and
 * had no idea what to do next.
 *
 * Every string here is registered in `src/i18n/static/keys.ts`, so the DOM
 * localizer can translate it. Raw engine text stays available in the log ring
 * (the background logs it before throwing) and therefore in the diagnostics
 * export — it is evidence for support, not a message for the user.
 */

import type { RecoveryDecision } from "@/lib/transfers/submission-state";
import { getErrorMessage } from "@/lib/error";
import type { TransferErrorCategory } from "@/lib/transfers/transfer-errors";

export interface TransferErrorCopy {
  title: string;
  detail: string;
}

/**
 * Shown whenever a re-send is refused because the transfer might be on the
 * network. Deliberately blunt about not trying again: the whole cost of getting
 * this wrong is a user who taps Retry and pays twice.
 */
const UNKNOWN_OUTCOME: TransferErrorCopy = {
  title: "Transfer status unknown",
  detail:
    "This transfer may already have been sent. Don't try again — check Activity first, and export diagnostics if you need support.",
};

const FAILED_TITLE = "Transfer failed";

const GENERIC_DETAIL =
  "The transfer didn't go through. Copy the details or export diagnostics if it continues.";

// Typed against the closed category union so that adding a category without
// deciding its copy is a compile error, not a silent generic fallback.
const DETAIL_BY_CATEGORY: Record<TransferErrorCategory, string> = {
  "insufficient-allocations":
    "Your wallet needs a small Bitcoin transaction before it can send this asset. Review the transfer again to prepare it.",
  "insufficient-assignments":
    "Not enough of this asset is available to spend yet. Wait for pending transfers to settle, then try again.",
  "insufficient-balance": "Not enough bitcoin to cover this amount and the network fee.",
  "invalid-recipient": "That recipient can't receive this asset. Check the address or invoice.",
  "invoice-already-paid": "This invoice has already been paid. Ask the recipient for a new one.",
  "invoice-expired": "This invoice has expired. Ask the recipient for a new one.",
  "invalid-amount": "Enter an amount greater than zero.",
  connection: "Couldn't reach the node. Check your connection, then try again.",
  unsupported: "This account doesn't support that kind of transfer.",
  // broadcast-failed always resolves to inspect; entry exists for exhaustiveness.
  "broadcast-failed": GENERIC_DETAIL,
  unknown: GENERIC_DETAIL,
};

/**
 * Resolve the copy for a failure.
 *
 * The decision outranks the category: a transfer whose outcome is unresolved
 * gets the unknown-outcome copy no matter which error produced it, because the
 * user's next step is the same in every one of those cases.
 */
export function transferErrorCopy(
  category: string,
  decision: Pick<RecoveryDecision, "allowsResend" | "action">,
): TransferErrorCopy {
  if (!decision.allowsResend && decision.action === "inspect") {
    return UNKNOWN_OUTCOME;
  }

  return {
    title: FAILED_TITLE,
    detail: DETAIL_BY_CATEGORY[category as TransferErrorCategory] ?? DETAIL_BY_CATEGORY.unknown,
  };
}

/**
 * rgb-lib's refusals of an RGB invoice by the recipient proxy, by their exact
 * Display text or variant name. Display copy only: they are deliberately kept
 * out of `classifyTransferError`, whose "not sent" verdict drives re-send and
 * spend-allowance refunds on every rail, where free text like "Invoice
 * expired" could come from a payment that did go out.
 */
const RGB_INVOICE_REFUSALS: ReadonlyArray<{
  readonly texts: readonly string[];
  readonly category: TransferErrorCategory;
}> = [
  { texts: ["Invoice quota exceeded", "InvoiceQuotaExceeded"], category: "invoice-already-paid" },
  { texts: ["Invoice expired", "InvoiceExpired"], category: "invoice-expired" },
  { texts: ["Invoice not reserved", "InvoiceNotReserved"], category: "invalid-recipient" },
];

/**
 * The copy for an RGB invoice the recipient proxy refuses (already paid,
 * expired, not reserved), or null. Use it only for RGB sends: on the review's
 * dry run, and to word a send failure that has no recovery decision.
 */
export function rgbInvoiceRefusalCopy(err: unknown): string | null {
  const message = getErrorMessage(err, "");
  for (const { texts, category } of RGB_INVOICE_REFUSALS) {
    if (texts.some((text) => message.includes(text))) return DETAIL_BY_CATEGORY[category];
  }
  return null;
}

/** Every string this module can render, for the i18n registration test. */
export const TRANSFER_ERROR_STRINGS: readonly string[] = [
  ...new Set([
    UNKNOWN_OUTCOME.title,
    UNKNOWN_OUTCOME.detail,
    FAILED_TITLE,
    ...Object.values(DETAIL_BY_CATEGORY),
  ]),
];
