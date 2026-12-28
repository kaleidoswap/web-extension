/**
 * Errors the dApp surface raises with a provider `code` of its own, so the page
 * reads why a call failed instead of a message it has to pattern-match.
 */
import { ValidationError } from "./webapp-validators";
import { UnstatableRgbAmountError } from "@/lib/transfers/rgb-invoice-amount";
import { classifyTransferError } from "@/lib/transfers/transfer-errors";

export type ProviderRequestErrorCode =
  | "USER_REJECTED"
  | "METHOD_NOT_SUPPORTED"
  | "ASSET_NOT_FOUND"
  | "INVALID_PARAMS"
  | "NO_AVAILABLE_UTXOS"
  | "POPUP_CLOSED"
  | "CONFIRMATION_RATE_LIMITED"
  | "UNSAFE_PSBT"
  | "CONNECTION_TIMED_OUT"
  | "CONNECT_BACKOFF"
  | "CONNECTION_CLOSED"
  | "AUTHORITY_CHANGED"
  | "NO_WALLET"
  | "NOSTR_ACCOUNT_REMOVED"
  | "NO_ONCHAIN_ACCOUNT"
  | "OFFER_INVALID"
  | "OFFER_UNAVAILABLE"
  | "SPEND_LIMIT_EXCEEDED"
  | "SWAP_NOT_FOUND"
  | "EARLIER_SEND_UNRESOLVED";

export class ProviderRequestError extends Error {
  constructor(
    message: string,
    public readonly code: ProviderRequestErrorCode,
  ) {
    super(message);
    this.name = "ProviderRequestError";
  }
}

/**
 * The approval window went away without an answer. Not a denial: the page may
 * ask again. The wording avoids "cancel", "denied" and "reject", which the
 * provider treats as a user refusal.
 */
export function popupClosedError(): ProviderRequestError {
  return new ProviderRequestError(
    "The approval window was closed before an answer was given",
    "POPUP_CLOSED",
  );
}

const CONNECT_BACKOFF_CAUSE = {
  denied: "the last connection request was declined",
  timedOut: "the last connection request went unanswered",
  closed: "the last connection window was closed",
} as const;

/**
 * A connect call refused without a prompt because the site asked again too
 * soon. Not a fresh refusal: the wording avoids "cancel", "denied" and
 * "reject", which the provider treats as one.
 */
export function connectBackoffError(
  reason: keyof typeof CONNECT_BACKOFF_CAUSE,
): ProviderRequestError {
  return new ProviderRequestError(
    `Connection paused because ${CONNECT_BACKOFF_CAUSE[reason]}. Click the site's connect button to ask again, or allow it in the wallet under Connected Sites.`,
    "CONNECT_BACKOFF",
  );
}

/** The page-facing code a background error carries, if it has one. */
export function providerRequestErrorCode(error: unknown): ProviderRequestErrorCode | undefined {
  if (error instanceof ProviderRequestError) return error.code;
  // Shared connect handlers also report this outcome on the legacy Error path.
  if (error instanceof Error && error.message === "Website connection request timed out") {
    return "CONNECTION_TIMED_OUT";
  }
  if (error instanceof ValidationError) return "INVALID_PARAMS";
  // An any-amount invoice is refused for site-initiated sends: the invoice is
  // well-formed, but it states nothing to send. Its message says "not
  // supported", which the page would otherwise read as METHOD_NOT_SUPPORTED.
  if (error instanceof UnstatableRgbAmountError) return "INVALID_PARAMS";
  return undefined;
}

/**
 * rgb-lib refuses an asset it has never seen with "Asset with id <id> not
 * found"; wallet-engine raises `NO_ASSET` for the same case, and RLN answers
 * "Unknown RGB contract ID".
 */
export function isUnknownAssetError(error: unknown): boolean {
  if ((error as { code?: unknown } | null)?.code === "NO_ASSET") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /asset with id .* not found|unknown asset|unknown rgb contract id|AssetNotFound/i.test(
    message,
  );
}

/**
 * The wallet has no free colorable UTXO to receive or send against: rgb-lib's
 * InsufficientAllocationSlots, which RLN reports as NoAvailableUtxos ("No
 * uncolored UTXOs are available"). Resolved by createUtxos().
 */
export function isNoAvailableUtxosError(error: unknown): boolean {
  if (classifyTransferError(error).category === "insufficient-allocations") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /NoAvailableUtxos/i.test(message);
}

/**
 * Re-code a no-colorable-UTXO failure as NO_AVAILABLE_UTXOS, keeping any
 * `data` (e.g. the transfer verdict) the original carried. Other errors pass
 * through unchanged.
 */
export function withNoAvailableUtxosCode(error: unknown): unknown {
  if (!isNoAvailableUtxosError(error)) return error;
  const coded = new ProviderRequestError(
    `${error instanceof Error ? error.message : String(error)} — the wallet has no free colorable UTXO; call createUtxos() first`,
    "NO_AVAILABLE_UTXOS",
  );
  const data = (error as { data?: unknown } | null)?.data;
  if (data !== undefined) Object.assign(coded, { data });
  return coded;
}
