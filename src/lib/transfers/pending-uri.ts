/**
 * Handoff for `bitcoin:`/`lightning:` URIs between the background and the popup.
 *
 * Three background paths capture a URI the user acted on — a page-link click
 * forwarded by the content script, a deep-linked tab, and the extension-internal
 * `HANDLE_URI_INTENT` — but none of them can render UI. They park the URI here;
 * the popup's `useUriIntent` consumes it on mount and routes to the send flow.
 *
 * Both sides go through this module so the storage key and its shape are
 * defined once.
 */
import { log } from "@/lib/log";

const PENDING_URI_KEY = "pendingUri";
const PENDING_URI_AT_KEY = "pendingUriAt";

/**
 * How long a parked URI stays actionable.
 *
 * Surfacing the wallet is best-effort — `sidePanel.open()` and
 * `action.openPopup()` are both gesture-gated and can be refused. When that
 * happens the URI stays parked, and without an expiry it would prefill the send
 * form whenever the user next opened the wallet: minutes or hours later, with no
 * memory of the click that produced it. The TTL bounds that window, so a stale
 * or planted URI can't show up detached from the action it came from.
 */
export const PENDING_URI_TTL_MS = 5 * 60 * 1000;

/** Background side: park a URI for the popup to pick up. */
export async function parkPendingUri(uri: string, now: number = Date.now()): Promise<void> {
  await chrome.storage.session.set({
    [PENDING_URI_KEY]: uri,
    [PENDING_URI_AT_KEY]: now,
  });
}

/**
 * Popup side: read and clear the parked URI.
 *
 * Always removes what it read, including when the entry is too old to use —
 * leaving an expired URI in place would just defer the same stale prefill to the
 * next mount. Returns null when there is nothing fresh to act on.
 */
export async function consumePendingUri(now: number = Date.now()): Promise<string | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.session) return null;
  try {
    const stored = await chrome.storage.session.get([PENDING_URI_KEY, PENDING_URI_AT_KEY]);
    const uri = stored[PENDING_URI_KEY];
    if (typeof uri !== "string" || !uri) return null;

    await chrome.storage.session.remove([PENDING_URI_KEY, PENDING_URI_AT_KEY]);

    const parkedAt = stored[PENDING_URI_AT_KEY];
    if (typeof parkedAt !== "number" || now - parkedAt > PENDING_URI_TTL_MS) {
      log.info("[pendingUri] Discarding stale pending URI");
      return null;
    }
    return uri;
  } catch (error) {
    log.warn("[pendingUri] Failed to read pending URI:", error);
    return null;
  }
}
