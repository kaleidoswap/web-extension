/**
 * Display-surface helpers.
 *
 * The same `index.html` renders in three surfaces: the MV3 side panel, the
 * popup fallback, and — via `openInTab()` — a full browser tab ("expanded
 * view"). The expanded view carries a `?view=tab` marker so the app can widen
 * its layout (see `html.ks-tab-view` in index.css) and hide the expand button
 * that would otherwise re-open itself.
 */

const VIEW_PARAM = "view";
const TAB_VIEW_VALUE = "tab";
const POPUP_VIEW_VALUE = "popup";

/** The URLs (relative to the extension root) used for explicit surfaces. */
export const TAB_VIEW_URL = `index.html?${VIEW_PARAM}=${TAB_VIEW_VALUE}`;
export const POPUP_VIEW_URL = `index.html?${VIEW_PARAM}=${POPUP_VIEW_VALUE}`;

function isView(value: string): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get(VIEW_PARAM) === value;
}

/** True when this document is rendering as the expanded full-tab view. */
export function isTabView(): boolean {
  return isView(TAB_VIEW_VALUE);
}

/** True when this document is rendering as the browser-action popup fallback. */
export function isPopupView(): boolean {
  return isView(POPUP_VIEW_VALUE);
}

/**
 * Whether an "open in full tab" affordance should be offered: the chrome.tabs
 * API is present (side panel / popup context) and we're not already in a tab.
 */
export function canOpenInTab(): boolean {
  return !isTabView() && typeof chrome !== "undefined" && !!chrome.tabs?.create;
}

/**
 * Open (or focus) the wallet in a full browser tab, then close the originating
 * side panel / popup so the wallet isn't left open twice. If an expanded-view
 * tab is already open it is focused instead of spawning a duplicate.
 */
export async function openInTab(): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.tabs?.create) return;

  const url = chrome.runtime.getURL(TAB_VIEW_URL);

  try {
    const existing = await chrome.tabs.query({ url });
    const open = existing?.[0];
    if (open?.id != null) {
      await chrome.tabs.update(open.id, { active: true });
      if (open.windowId != null) {
        await chrome.windows.update(open.windowId, { focused: true });
      }
    } else {
      await chrome.tabs.create({ url });
    }
  } catch {
    // query can throw without the "tabs" permission for a given URL; fall
    // back to opening a fresh tab.
    await chrome.tabs.create({ url }).catch(() => {});
  }

  // Dismiss the side panel / popup we launched from. Guarded so we never close
  // the expanded tab itself — the button that calls this is hidden there, but
  // this keeps the helper safe if it's ever wired up elsewhere. `window.close()`
  // closes the popup on every Chrome version and the side panel on current
  // ones; it's best-effort, so a surface that refuses simply stays open.
  if (!isTabView()) {
    try {
      window.close();
    } catch {
      /* some surfaces disallow programmatic close */
    }
  }
}
