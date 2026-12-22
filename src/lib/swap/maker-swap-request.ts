/**
 * Hand-off for "open this maker swap" across a view change (another screen →
 * Activity, which shows the swap's details on the network it was made on).
 * Popup-scoped on purpose, like the Intents hand-off: a navigation intent,
 * not state worth persisting.
 */
export interface MakerSwapDetailRequest {
  readonly id: string;
  /** Open on the refund review rather than the swap's progress. */
  readonly review: boolean;
}

let requested: MakerSwapDetailRequest | null = null;

export function requestMakerSwapDetail(
  id: string | null,
  options: { review?: boolean } = {},
): void {
  requested = id ? { id, review: options.review === true } : null;
}

export function takeRequestedMakerSwapDetail(): MakerSwapDetailRequest | null {
  const request = requested;
  requested = null;
  return request;
}
