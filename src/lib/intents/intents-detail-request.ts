/**
 * Hand-off for "open this Intents swap" across a view change (home banner →
 * Activity). Popup-scoped on purpose: it is a navigation intent, not state
 * worth persisting.
 */
let requested: string | null = null;

export function requestIntentsSwapDetail(id: string | null): void {
  requested = id;
}

export function takeRequestedIntentsSwapDetail(): string | null {
  const id = requested;
  requested = null;
  return id;
}
