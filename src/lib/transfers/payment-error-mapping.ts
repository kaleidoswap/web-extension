/**
 * Friendly copy for Lightning / payment failures.
 *
 * Raw engine messages like "FAILURE_NO_ROUTE" or "no_route" must never reach
 * the user. Map known causes to i18n-stable English strings (registered in
 * locales + static keys); unknown causes fall back to a generic failure.
 */

export type PaymentErrorKind =
  "no_route" | "insufficient_balance" | "invoice_expired" | "timeout" | "cancelled" | "unknown";

export interface PaymentErrorCopy {
  kind: PaymentErrorKind;
  /** Short headline — e.g. "No route to destination". */
  headline: string;
  /** One-paragraph explanation. */
  detail: string;
  /** Suggested next steps (what the user can do). */
  suggestions: readonly string[];
  /** Funds-safe reassurance when nothing left the wallet. */
  fundsSafe: boolean;
}

const NO_ROUTE: PaymentErrorCopy = {
  kind: "no_route",
  headline: "No route to destination",
  detail:
    "The Lightning network did not find a path liquid enough for this amount. Funds have not been moved.",
  suggestions: [
    "Try again with a smaller amount",
    "Use another layer — Spark or Arkade may reach the same recipient",
    "Try again later — channel liquidity changes constantly",
  ],
  fundsSafe: true,
};

const INSUFFICIENT: PaymentErrorCopy = {
  kind: "insufficient_balance",
  headline: "Not enough balance",
  detail: "This account cannot cover the amount plus fees. Funds have not been moved.",
  suggestions: ["Receive more to this account", "Try a smaller amount"],
  fundsSafe: true,
};

const EXPIRED: PaymentErrorCopy = {
  kind: "invoice_expired",
  headline: "Invoice expired",
  detail: "This Lightning invoice has expired. Ask for a new one.",
  suggestions: ["Ask the recipient for a fresh invoice"],
  fundsSafe: true,
};

const TIMEOUT: PaymentErrorCopy = {
  kind: "timeout",
  headline: "Payment timed out",
  detail: "The payment did not complete in time. Check Activity before trying again.",
  suggestions: ["Check Activity for the payment status", "Try again if nothing was sent"],
  fundsSafe: false,
};

const CANCELLED: PaymentErrorCopy = {
  kind: "cancelled",
  headline: "Payment cancelled",
  detail: "The payment was cancelled before anything was sent.",
  suggestions: [],
  fundsSafe: true,
};

const UNKNOWN: PaymentErrorCopy = {
  kind: "unknown",
  headline: "Payment failed",
  detail: "The payment did not go through. Funds may still be safe — check Activity.",
  suggestions: ["Check Activity", "Try again later"],
  fundsSafe: false,
};

const NO_ROUTE_PATTERNS = [
  /no[_ ]?route/i,
  /FAILURE_NO_ROUTE/i,
  /unable to find (a )?path/i,
  /no path found/i,
  /temporary_channel_failure/i,
  /TemporaryChannelFailure/i,
  /insufficient.?liquidity/i,
  /route not found/i,
];

/**
 * Classify a thrown payment error into friendly copy.
 * Accepts Error, string, or any value with a `.message` / `.code`.
 */
export function mapPaymentError(error: unknown): PaymentErrorCopy {
  const text = extractText(error);
  const code = extractCode(error);

  if (
    code === "FAILURE_NO_ROUTE" ||
    code === "NO_ROUTE" ||
    NO_ROUTE_PATTERNS.some((re) => re.test(text) || re.test(code))
  ) {
    return NO_ROUTE;
  }
  if (/insufficient.?balance|not enough|insufficient.?funds/i.test(text)) {
    return INSUFFICIENT;
  }
  if (/expir/i.test(text) || code === "INVOICE_EXPIRED") {
    return EXPIRED;
  }
  if (/timeout|timed out|deadline/i.test(text)) {
    return TIMEOUT;
  }
  if (/cancel/i.test(text)) {
    return CANCELLED;
  }
  return UNKNOWN;
}

function extractText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error ?? "");
}

function extractCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    return String((error as { code: unknown }).code ?? "");
  }
  return "";
}

/** Every user-facing string this module can emit (for i18n registration). */
export const PAYMENT_ERROR_STRINGS: readonly string[] = [
  ...new Set([
    NO_ROUTE.headline,
    NO_ROUTE.detail,
    ...NO_ROUTE.suggestions,
    INSUFFICIENT.headline,
    INSUFFICIENT.detail,
    ...INSUFFICIENT.suggestions,
    EXPIRED.headline,
    EXPIRED.detail,
    ...EXPIRED.suggestions,
    TIMEOUT.headline,
    TIMEOUT.detail,
    ...TIMEOUT.suggestions,
    CANCELLED.headline,
    CANCELLED.detail,
    UNKNOWN.headline,
    UNKNOWN.detail,
    ...UNKNOWN.suggestions,
    "Funds are safe — no sat left the wallet",
  ]),
];
