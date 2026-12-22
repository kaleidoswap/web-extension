// Dependency-free so the page-context injected script can import it.

/** Allow up to a minute to review transaction details and confirm. Neither
 * asynchronous popup setup, a background restart, nor focus extends it. */
export const CONFIRMATION_TIMEOUT_MS = 60_000;

/** The popup denies slightly early to leave time for message delivery. */
export const CONFIRMATION_POPUP_AUTO_DENY_MS = CONFIRMATION_TIMEOUT_MS - 2_000;

export function isConfirmationExpired(createdAt: number, now = Date.now()): boolean {
  return (
    !Number.isFinite(createdAt) || createdAt > now || now - createdAt >= CONFIRMATION_TIMEOUT_MS
  );
}

/**
 * Page-side timeout for one provider request. One request can chain two
 * prompts (connect or unlock, then the action), so it outlasts both plus slack.
 */
export const DAPP_REQUEST_TIMEOUT_MS = 2 * CONFIRMATION_TIMEOUT_MS + 15_000;
