import { log } from "@/lib/log";
import { CONFIRMATION_TIMEOUT_MS, CONFIRMATION_EXPIRY_MS } from "@/lib/config";
import { isConfirmationExpired } from "@/lib/confirmation-timing";
import { withDappConfirmationLimit } from "./dapp-confirmation-limit";
import { popupClosedError } from "./provider-errors";
import { assertDappAuthorityCurrent, type DappAuthority } from "./dapp-authority";
import {
  persistConfirmation,
  removePersistedConfirmation,
  takePersistedConfirmation,
  listPersistedConfirmations,
  prunePersistedConfirmations,
} from "./confirmation-store";

export interface ConfirmationRequest {
  type: string;
  domain: string;
  params: Record<string, unknown>;
}

interface PendingConfirmation extends ConfirmationRequest {
  requestId: string;
  resolve: (
    approved: boolean,
    data?: Record<string, unknown>,
    timedOut?: boolean,
    closed?: boolean,
  ) => void;
  timestamp: number;
  origin?: string;
  dappAction: boolean;
}

const pendingConfirmations = new Map<string, PendingConfirmation>();
const popupWindows = new Map<string, number>();
let confirmationLifecycleRegistered = false;

/**
 * Optional hook invoked on the confirmation slow path, when the popup responds
 * but the in-memory resolver is gone because the service worker was evicted.
 * NIP-46 uses this to finish publishing a relay reply that would otherwise be
 * lost. Registered from the background entrypoint to avoid an import cycle.
 */
type ConfirmationSlowPathCompleter = (requestId: string, approved: boolean) => Promise<void>;
let confirmationSlowPathCompleter: ConfirmationSlowPathCompleter | null = null;

export function setConfirmationSlowPathCompleter(fn: ConfirmationSlowPathCompleter | null): void {
  confirmationSlowPathCompleter = fn;
}

export async function showUserConfirmation(
  confirmationData: ConfirmationRequest,
): Promise<boolean> {
  const { approved } = await showUserConfirmationDetailed(confirmationData);
  return approved;
}

/**
 * Like `showUserConfirmation`, for requests that come from a web page: a window
 * closed without an answer throws `POPUP_CLOSED` instead of reading as a denial,
 * so the page can tell "no" from "asked again later".
 */
export async function showDappConfirmation(
  confirmationData: ConfirmationRequest,
  origin: string,
  authority?: DappAuthority,
): Promise<boolean> {
  const { approved, closed } = await showDappConfirmationDetailed(
    confirmationData,
    origin,
    authority,
  );
  if (closed) throw popupClosedError();
  return approved;
}

export async function showDappConfirmationDetailed(
  data: ConfirmationRequest,
  origin: string,
  authority?: DappAuthority,
) {
  assertDappAuthorityCurrent(authority);
  const result = await withDappConfirmationLimit(origin, () =>
    showUserConfirmationDetailed(data, undefined, origin, authority),
  );
  assertDappAuthorityCurrent(authority);
  return result;
}

/** True while any approval popup is waiting on an answer. */
export function hasPendingConfirmations(): boolean {
  return pendingConfirmations.size > 0;
}

/**
 * Invoked on the slow path when a connect prompt was approved after the
 * service worker restarted. The page's request died with the old worker, so the
 * approval is recorded here and the page's retry goes straight through.
 */
type ConnectSlowPathApprover = (
  origin: string,
  responseData?: Record<string, unknown>,
) => Promise<void>;
let connectSlowPathApprover: ConnectSlowPathApprover | null = null;

export function setConnectSlowPathApprover(fn: ConnectSlowPathApprover | null): void {
  connectSlowPathApprover = fn;
}

/**
 * The browser window to center the confirmation popup over. Best-effort: a
 * tiling window manager (Hyprland, i3, sway, …) may still place/resize the
 * new window itself — `chrome.windows.create` has no "float me" flag, and
 * Chrome extensions can't set WM hints directly — but an explicit centered
 * position is a strictly better default than leaving `left`/`top` unset
 * (which otherwise falls to whatever corner the OS/WM picks first), and it's
 * what most tiling WMs' floating-window rules key their placement off of.
 */
async function getReferenceWindowBounds(): Promise<{
  left: number;
  top: number;
  width: number;
  height: number;
} | null> {
  try {
    const win = await chrome.windows.getLastFocused();
    if (
      typeof win.left !== "number" ||
      typeof win.top !== "number" ||
      typeof win.width !== "number" ||
      typeof win.height !== "number"
    ) {
      return null;
    }
    return { left: win.left, top: win.top, width: win.width, height: win.height };
  } catch {
    return null;
  }
}

/** Center a `width`x`height` window over `reference` (or the origin if unknown). */
export function centeredPopupBounds(
  width: number,
  height: number,
  reference: { left: number; top: number; width: number; height: number } | null,
): { width: number; height: number; left?: number; top?: number } {
  if (!reference) return { width, height };
  return {
    width,
    height,
    left: Math.round(reference.left + (reference.width - width) / 2),
    top: Math.round(reference.top + (reference.height - height) / 2),
  };
}

/** Shift a popup opened behind another one to its left, clear of its buttons. */
export function besidePopupBounds<B extends { width: number; left?: number }>(
  bounds: B,
  behind: boolean,
): B {
  if (!behind || bounds.left === undefined) return bounds;
  return { ...bounds, left: bounds.left - bounds.width - 24 };
}

function connectOrigin({ type, params }: ConfirmationRequest): string | undefined {
  return type === "CONNECT_WEBAPP" && typeof params?.origin === "string"
    ? params.origin
    : undefined;
}

/**
 * A focused window would blur, and so end, a site's pending payment or
 * signature popup. Anything opened next to one opens behind it instead.
 */
function hasOtherDappActionPending(requestId: string): boolean {
  for (const entry of pendingConfirmations.values()) {
    if (entry.dappAction && entry.requestId !== requestId) return true;
  }
  return false;
}

async function closePromptWindows(requestIds: string[]): Promise<void> {
  if (requestIds.length === 0) return;
  const urls = new Set(
    requestIds.map((id) =>
      chrome.runtime.getURL(`confirmation-popup.html?requestId=${encodeURIComponent(id)}`),
    ),
  );
  const windows = await chrome.windows.getAll({ populate: true }).catch(() => []);
  for (const win of windows) {
    const shows = win.tabs?.some((tab) => urls.has(tab.url ?? tab.pendingUrl ?? ""));
    if (shows && win.id !== undefined) chrome.windows.remove(win.id).catch(() => {});
  }
}

/**
 * Ends every prompt a site has open, for when its access is revoked or blocked.
 * Actions read as denied; a connect prompt reads as closed so no connect
 * cooldown is recorded against a request the user never answered.
 */
export async function cancelConfirmationsForOrigin(origin: string): Promise<void> {
  if (!origin) return;
  const ended: string[] = [];
  for (const entry of [...pendingConfirmations.values()]) {
    if (entry.origin !== origin) continue;
    ended.push(entry.requestId);
    const windowId = popupWindows.get(entry.requestId);
    if (entry.type === "CONNECT_WEBAPP") entry.resolve(false, undefined, false, true);
    else entry.resolve(false);
    if (windowId !== undefined) chrome.windows.remove(windowId).catch(() => {});
  }
  const orphans = (await listPersistedConfirmations()).filter(
    (entry) =>
      !ended.includes(entry.requestId) &&
      !pendingConfirmations.has(entry.requestId) &&
      (entry.origin ?? connectOrigin(entry)) === origin,
  );
  for (const orphan of orphans) {
    await removePersistedConfirmation(orphan.requestId).catch(() => {});
  }
  await closePromptWindows(orphans.map((orphan) => orphan.requestId));
}

/**
 * Ends every pending confirmation across all origins, for when the wallet
 * locks or resets so an open popup cannot approve an action after lock.
 */
export async function cancelAllPendingConfirmations(): Promise<void> {
  const ended: string[] = [];
  for (const entry of [...pendingConfirmations.values()]) {
    ended.push(entry.requestId);
    const windowId = popupWindows.get(entry.requestId);
    if (entry.type === "CONNECT_WEBAPP" || entry.type === "UNLOCK_WALLET") {
      entry.resolve(false, undefined, false, true);
    } else {
      entry.resolve(false);
    }
    if (windowId !== undefined) chrome.windows.remove(windowId).catch(() => {});
  }
  const orphans = (await listPersistedConfirmations()).filter(
    (entry) => !ended.includes(entry.requestId) && !pendingConfirmations.has(entry.requestId),
  );
  for (const orphan of orphans) {
    await removePersistedConfirmation(orphan.requestId).catch(() => {});
  }
  await closePromptWindows(orphans.map((orphan) => orphan.requestId));
}

/**
 * Close prompts left open by a service worker that has since restarted, for the
 * origin and prompt type about to be asked again. Their resolver died with the
 * old worker, so answering them cannot resume anything; leaving them next to the
 * fresh prompt would show the user two windows for one question.
 */
async function dismissOrphanedPrompts(
  type: string,
  origin: unknown,
  dappAction: boolean,
): Promise<void> {
  if (!dappAction && typeof origin !== "string") return;
  const orphans = (await listPersistedConfirmations()).filter(
    (entry) =>
      !pendingConfirmations.has(entry.requestId) &&
      ((dappAction && entry.dappAction) ||
        (typeof origin === "string" && entry.type === type && entry.params?.origin === origin)),
  );
  for (const orphan of orphans) {
    await removePersistedConfirmation(orphan.requestId).catch(() => {});
  }
  await closePromptWindows(orphans.map((orphan) => orphan.requestId));
}

/**
 * Like `showUserConfirmation`, but also returns any structured data the popup
 * sent back with its response (e.g. the per-method allowlist the user picked
 * on the connect screen). `data` is undefined unless the popup provided it.
 */
export async function showUserConfirmationDetailed(
  confirmationData: ConfirmationRequest,
  /**
   * Called with the generated requestId after the durable confirmation record is
   * written and before the popup opens. Lets callers persist correlated state
   * keyed by the same requestId.
   */
  onCreated?: (requestId: string) => void | Promise<void>,
  /** Set for a site's payment/signature action, which counts against the one-prompt limit. */
  dappOrigin?: string,
  authority?: DappAuthority,
): Promise<{
  approved: boolean;
  data?: Record<string, unknown>;
  timedOut?: boolean;
  closed?: boolean;
}> {
  assertDappAuthorityCurrent(authority);
  return new Promise((resolve) => {
    void (async () => {
      const requestId = `confirmation_${crypto.randomUUID()}`;
      const dappAction = dappOrigin !== undefined;
      const origin = dappOrigin ?? connectOrigin(confirmationData);
      const timestamp = Date.now();
      let settled = false;
      let windowId: number | undefined;
      // Resolve the original enable()/sign promise exactly once and tear down both
      // copies of the request — the in-memory fast path and the durable record.
      const settle = (
        approved: boolean,
        data?: Record<string, unknown>,
        timedOut = false,
        closed = false,
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        authority?.forEach((signal) => signal.removeEventListener("abort", cancel));
        pendingConfirmations.delete(requestId);
        popupWindows.delete(requestId);
        removePersistedConfirmation(requestId).catch(() => {});
        if (timedOut && windowId !== undefined) chrome.windows.remove(windowId).catch(() => {});
        resolve({
          approved,
          data,
          ...(timedOut ? { timedOut } : {}),
          ...(closed ? { closed } : {}),
        });
      };
      const timeout = setTimeout(() => settle(false, undefined, true), CONFIRMATION_TIMEOUT_MS);
      function cancel() {
        settle(false);
        if (windowId !== undefined) chrome.windows.remove(windowId).catch(() => {});
      }
      authority?.forEach((signal) => signal.addEventListener("abort", cancel, { once: true }));
      function expired(): boolean {
        if (isConfirmationExpired(timestamp)) settle(false, undefined, true);
        return settled;
      }
      try {
        await dismissOrphanedPrompts(
          confirmationData.type,
          confirmationData.params?.origin,
          dappAction,
        );
        if (expired()) return;

        pendingConfirmations.set(requestId, {
          ...confirmationData,
          requestId,
          resolve: settle,
          timestamp,
          origin,
          dappAction,
        });

        // Source of truth: persist the full queue keyed by requestId in
        // session storage so the popup can render after a SW cold start and
        // concurrent prompts from two tabs don't clobber each other. The
        // un-serialisable resolver stays in the in-memory Map only.
        await persistConfirmation({
          ...confirmationData,
          requestId,
          timestamp,
          ...(origin ? { origin } : {}),
          ...(dappAction ? { dappAction: true as const } : {}),
        });
        if (expired()) return;

        if (onCreated) await onCreated(requestId);
        if (expired()) return;

        // The requestId rides on the popup URL so each window renders ITS OWN
        // pending entry — with two concurrent requests, "newest in the queue"
        // would show the wrong one in the first-opened popup.
        const focused = !hasOtherDappActionPending(requestId);
        // Opened behind another approval: it arms only once focused (see the
        // popup), and sits beside that popup so a click meant for the one in
        // front cannot land on it when the front one closes.
        const url = chrome.runtime.getURL(
          `confirmation-popup.html?requestId=${encodeURIComponent(requestId)}${focused ? "" : "&behind=1"}`,
        );
        const bounds = besidePopupBounds(
          centeredPopupBounds(400, 560, await getReferenceWindowBounds()),
          !focused,
        );
        if (expired()) return;
        let popup: chrome.windows.Window | undefined;
        try {
          popup = await chrome.windows.create({ url, type: "popup", ...bounds, focused });
        } catch (error) {
          // Chrome refuses a position that is not mostly on a visible screen
          // (a reference window dragged half off-screen, a second monitor, a
          // tiling manager). Without a popup the request would read as denied,
          // so let the browser place the window instead.
          if (bounds.left === undefined) throw error;
          if (expired()) return;
          log.warn("[Confirmation] Explicit popup bounds refused, using default placement:", error);
          popup = await chrome.windows.create({
            url,
            type: "popup",
            width: bounds.width,
            height: bounds.height,
            focused,
          });
        }

        if (popup?.id === undefined) {
          throw new Error("Failed to create confirmation popup window");
        }

        // Chrome may finish opening the window after the request has expired.
        if (expired()) {
          chrome.windows.remove(popup.id).catch(() => {});
          return;
        }
        windowId = popup.id;
        popupWindows.set(requestId, windowId);
      } catch (error) {
        log.error("[Background] Error creating confirmation popup:", error);
        // No window ever opened: the user was never asked, so this is not a denial.
        settle(false, undefined, false, true);
      }
    })();
  });
}

export function ensureConfirmationLifecycleRegistered(): void {
  if (confirmationLifecycleRegistered) return;
  confirmationLifecycleRegistered = true;

  // On (re)registration — which includes a SW cold start — drop any persisted
  // confirmations that outlived their expiry. A request abandoned across an SW
  // eviction (the live resolver died with the old worker) would otherwise
  // linger in storage and surface a stale popup.
  prunePersistedConfirmations(CONFIRMATION_EXPIRY_MS).catch(() => {});

  setInterval(() => {
    const now = Date.now();

    for (const [, confirmation] of pendingConfirmations.entries()) {
      if (isConfirmationExpired(confirmation.timestamp, now)) {
        confirmation.resolve(false, undefined, true);
      }
    }
    prunePersistedConfirmations(CONFIRMATION_EXPIRY_MS).catch(() => {});
  }, CONFIRMATION_TIMEOUT_MS);

  chrome.windows.onRemoved.addListener((windowId) => {
    for (const [requestId, entry] of popupWindows.entries()) {
      if (entry === windowId) {
        const confirmation = pendingConfirmations.get(requestId);
        if (confirmation) {
          // settle() handles Map/popupWindows/storage teardown. The window went
          // away without an answer: report that, not a denial.
          confirmation.resolve(false, undefined, false, true);
        } else {
          // SW was evicted and rehydrated since the popup opened: no live
          // resolver, but still purge the durable record so it can't reopen.
          popupWindows.delete(requestId);
          removePersistedConfirmation(requestId).catch(() => {});
        }
        break;
      }
    }
  });
}

export async function handleConfirmationResponse(data: {
  approved: boolean;
  requestId: string;
  responseData?: Record<string, unknown>;
}): Promise<{ success: boolean; error?: string }> {
  const { approved, requestId, responseData } = data;

  // Fast path: the original enable()/sign promise is still live in this SW.
  // settle() (the stored resolver) clears the Map, popupWindows and storage.
  const confirmation = pendingConfirmations.get(requestId);
  if (confirmation) {
    if (isConfirmationExpired(confirmation.timestamp)) {
      confirmation.resolve(false, undefined, true);
      return { success: false, error: "Confirmation request expired" };
    }
    if (responseData?.timedOut === true) {
      confirmation.resolve(false, undefined, true);
    } else if (responseData?.closed === true) {
      confirmation.resolve(false, undefined, false, true);
    } else {
      confirmation.resolve(approved, responseData);
    }
    return { success: true };
  }

  // Slow path: the SW was evicted while the popup was open, so the live
  // resolver is gone. Storage is the source of truth — if the request is
  // still persisted it was genuine, so acknowledge it and clean up. The
  // page-side enable() promise can no longer be resolved by this worker (its
  // message channel died with the old SW), but acknowledging here lets the
  // popup close cleanly and stops a stale record from re-prompting.
  const persisted = await takePersistedConfirmation(requestId);
  if (persisted) {
    const expired = isConfirmationExpired(persisted.timestamp);
    const accepted =
      approved && !expired && responseData?.timedOut !== true && responseData?.closed !== true;
    const origin = persisted.params?.origin;
    if (
      accepted &&
      persisted.type === "CONNECT_WEBAPP" &&
      !persisted.params?.nostr &&
      !persisted.params?.phoneClient &&
      typeof origin === "string" &&
      connectSlowPathApprover
    ) {
      await connectSlowPathApprover(origin, responseData).catch((err) =>
        log.warn("[Confirmation] slow-path connect approval failed:", err),
      );
    }
    if (confirmationSlowPathCompleter) {
      await confirmationSlowPathCompleter(requestId, accepted).catch((err) =>
        log.warn("[Confirmation] slow-path completer failed:", err),
      );
    }
    return expired ? { success: false, error: "Confirmation request expired" } : { success: true };
  }

  return { success: false, error: "Unknown confirmation request" };
}
