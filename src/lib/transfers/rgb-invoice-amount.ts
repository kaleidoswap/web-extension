/**
 * Resolving the amount an RGB invoice actually moves.
 *
 * The site-initiated send path (`PAY_RGB_INVOICE`) has to show the user a
 * figure and then send that same figure. Those were derived two different ways:
 * the confirmation read `invoiceDetails.amount` alone, while the send resolved
 * `amount ?? assignment.value` and passed `assignment` through untouched. An
 * invoice carrying its value in `assignment` therefore displayed 0 and sent the
 * real number.
 *
 * rgb-lib's own assignment shapes make that easy to hit — `blindReceive` takes
 * `{ "Fungible": 100 }`, `"NonFungible"`, or `"Any"` — so the value may arrive
 * as `assignment.Fungible` rather than a flat `amount`, and `"Any"` carries no
 * amount at all.
 *
 * This module is the single derivation both sides use. The Lightning path
 * already fails closed on an unstatable amount (see `REQUEST_PAYMENT`), for the
 * same reason: a dialog that says 0 while the engine attaches whatever the
 * adapter defaults to is worse than a refusal.
 */

/** The assignment shapes seen from rgb-lib and the extension's normalizers. */
export type RgbAssignment =
  | { type?: string; value?: number }
  | { Fungible?: number }
  | "Any"
  | "NonFungible"
  | string
  | null
  | undefined;

export interface RgbInvoiceAmountInput {
  amount?: unknown;
  assignment?: RgbAssignment;
}

/**
 * The number of units this invoice will move, or `null` when the invoice does
 * not state one.
 *
 * `null` means "any-amount" — a valid invoice, but not one a website may send
 * against unattended, because nothing in the request fixes what leaves the
 * wallet.
 */
export function resolveRgbInvoiceAmount(input: RgbInvoiceAmountInput): number | null {
  const candidates: unknown[] = [input.amount];

  const assignment = input.assignment;
  if (assignment && typeof assignment === "object") {
    // `value` is the extension's normalized form; `Fungible` is rgb-lib's raw
    // one. Both appear depending on which adapter decoded the invoice.
    candidates.push((assignment as { value?: unknown }).value);
    candidates.push((assignment as { Fungible?: unknown }).Fungible);
  }

  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === "") continue;
    const numeric = Number(candidate);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
  }

  return null;
}

/**
 * Thrown when a site asks the wallet to pay an invoice whose amount cannot be
 * stated. Distinct from a decode failure so callers can tell them apart.
 */
export class UnstatableRgbAmountError extends Error {
  constructor() {
    super(
      "Any-amount RGB invoices are not supported for site-initiated sends — provide an invoice with an explicit amount, or send with { assetId, amount, recipientId }",
    );
    this.name = "UnstatableRgbAmountError";
  }
}

/**
 * Resolve the amount, or refuse.
 *
 * Use this at the boundary rather than `resolveRgbInvoiceAmount` directly: the
 * point is that display and send cannot diverge, and that only happens if both
 * take the number from here and neither tolerates a missing one.
 */
export function requireRgbInvoiceAmount(input: RgbInvoiceAmountInput): number {
  const amount = resolveRgbInvoiceAmount(input);
  if (amount === null) throw new UnstatableRgbAmountError();
  return amount;
}

/**
 * A decoded assignment in the extension's `{ type, value }` form, with a
 * fungible `0` read as any-amount.
 *
 * rgb-lib writes an unconstrained invoice two ways: `Assignment::Any` (no
 * assignment segment) and `Assignment::Fungible(0)`. Both mean "send what you
 * like"; only the first says so. Left as `Fungible(0)`, the send path forwards
 * a zero assignment next to the amount the user entered and the payload check
 * refuses it.
 */
export function normalizeRgbAssignment(
  assignment: RgbAssignment,
): { type: string; value: number } | undefined {
  if (!assignment) return undefined;
  if (typeof assignment === "string") return { type: assignment, value: 0 };
  const raw = assignment as { type?: unknown; value?: unknown; Fungible?: unknown };
  const isFungible = raw.type === "Fungible" || (raw.type === undefined && "Fungible" in raw);
  const value = Number(raw.value ?? raw.Fungible ?? 0);
  if (isFungible) {
    return Number.isFinite(value) && value > 0
      ? { type: "Fungible", value }
      : { type: "Any", value: 0 };
  }
  return { type: String(raw.type ?? "Any"), value: Number.isFinite(value) ? value : 0 };
}
