import { log } from "@/lib/log";
import { DappRequestQueue, dappQueueLane } from "@/lib/runtime/dapp-request-queue";

// Content script — bridges page-context window.webln/webbtc
// (provided by src/injected.ts) and the extension's MV3 service worker.
//
// Trust boundary: the page can postMessage anything. Every inbound message
// is filtered on
//   1. event.source === window  (no cross-frame postMessage)
//   2. event.origin === window.location.origin  (no spoofed origins)
//   3. data.application === "KaleidoSwap"  (no collision with other libraries)
//   4. data.requestId is a non-empty string
// before being forwarded to the background.

const APP = "KaleidoSwap";
const REQ_TYPE = "RGB_LIGHTNING_REQUEST";
const RES_TYPE = "RGB_LIGHTNING_RESPONSE";
const EVT_TYPE = "RGB_LIGHTNING_EVENT";

log.info("[KaleidoSwap Content] Content script loaded");

function isRuntimeValid(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

/**
 * The worker went away before answering. Usually it was waiting on the user (an
 * approval popup left open), but a payment may have gone out just before the
 * restart, so the page should check before repeating one.
 */
class RequestInterruptedError extends Error {
  code = "REQUEST_INTERRUPTED";
  constructor() {
    super(
      "The wallet restarted before answering. Check whether the request went through before trying again.",
    );
  }
}

async function sendMessageWithRetry(message: unknown, maxRetries = 3, delay = 100) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (!isRuntimeValid()) {
        throw new Error("Extension context invalidated. Please reload the page.");
      }

      const response = await chrome.runtime.sendMessage(message);

      if (chrome.runtime.lastError) {
        throw new Error(chrome.runtime.lastError.message);
      }

      return response;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const isContextError =
        errorMessage?.includes("Extension context invalidated") ||
        errorMessage?.includes("message port closed") ||
        errorMessage?.includes("Receiving end does not exist");

      // The channel closed after the request was delivered: the worker went away
      // while it waited on the user. Re-sending would raise a second prompt, so
      // report it and let the page decide.
      if (/message (port|channel) closed|asynchronous response/i.test(errorMessage ?? "")) {
        log.warn("[KaleidoSwap Content] Request interrupted by a worker restart");
        throw new RequestInterruptedError();
      }

      if (isContextError || attempt === maxRetries) {
        log.error(`[KaleidoSwap Content] Failed after ${attempt} attempts:`, errorMessage);
        if (isContextError) {
          throw new Error("Extension was reloaded. Please refresh this page to reconnect.", {
            cause: error,
          });
        }
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, delay));
      delay *= 2;
    }
  }
}

// ---------------------------------------------------------------------------
// Inject the page-context provider script
// ---------------------------------------------------------------------------
const script = document.createElement("script");
script.src = chrome.runtime.getURL("injected.js");
script.onload = function () {
  (this as HTMLScriptElement).remove();
};
script.onerror = function () {
  log.error("[KaleidoSwap Content] Failed to load injected script");
  (this as HTMLScriptElement).remove();
};
(document.head || document.documentElement).appendChild(script);

// ---------------------------------------------------------------------------
// Page → background bridge
// ---------------------------------------------------------------------------
function postToPage(payload: Record<string, unknown>): void {
  window.postMessage({ application: APP, ...payload }, window.location.origin);
}

function classifyProviderErrorCode(message: string, code?: unknown): string {
  if (typeof code === "string" && code) return code;
  if (/cancel|denied|reject/i.test(message)) return "USER_REJECTED";
  if (/not connected|not enabled|call .*enable/i.test(message)) return "NOT_ENABLED";
  if (/not supported/i.test(message)) return "METHOD_NOT_SUPPORTED";
  return "INTERNAL_ERROR";
}

const requestQueue = new DappRequestQueue();

function respondWithError(requestId: string, message: string, code?: string): void {
  postToPage({
    type: RES_TYPE,
    requestId,
    error: { message, code: classifyProviderErrorCode(message, code) },
  });
}

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.origin !== window.location.origin) return;

  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.application !== APP) return;
  if (data.type !== REQ_TYPE) return;
  if (typeof data.requestId !== "string" || !data.requestId || data.requestId.length > 128) return;
  const { requestId, payload } = data;

  const outcome = requestQueue.enqueue(
    requestId,
    () => forwardRequest(requestId, payload),
    (reason) =>
      reason === "queued"
        ? respondWithError(
            requestId,
            "Wallet request timed out while waiting for an earlier request",
            "REQUEST_QUEUE_TIMEOUT",
          )
        : respondWithError(requestId, "Request timed out", "REQUEST_TIMED_OUT"),
    dappQueueLane((payload as { type?: unknown } | null)?.type),
  );
  if (outcome === "full") {
    respondWithError(requestId, "Too many pending wallet requests", "REQUEST_QUEUE_FULL");
  }
});

async function forwardRequest(requestId: string, payload: unknown): Promise<void> {
  try {
    // postMessage delivers a structured clone, but request data remains untrusted.
    // Put the content script's actual active request ID on the forwarded envelope.
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Invalid payload");
    }
    const response = await sendMessageWithRetry({
      action: "WEBAPP_REQUEST",
      data: { ...payload, queueRequestId: requestId },
    });

    if (response && response.error) {
      const message = String(response.error);
      postToPage({
        type: RES_TYPE,
        requestId,
        error: {
          message,
          code: classifyProviderErrorCode(message, (response as Record<string, unknown>).code),
        },
      });
      return;
    }

    postToPage({
      type: RES_TYPE,
      requestId,
      payload: response,
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log.error("[KaleidoSwap Content] Request failed:", errorMessage);

    postToPage({
      type: RES_TYPE,
      requestId,
      error: {
        message: errorMessage,
        code:
          (error as { code?: unknown } | null)?.code === "REQUEST_INTERRUPTED"
            ? "REQUEST_INTERRUPTED"
            : classifyProviderErrorCode(errorMessage),
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Background → page event forwarding
//
// The background can emit `WEBLN_EVENT` runtime messages with
// `{ event, payload }`. We forward them via postMessage so the per-provider
// `on(...)` listeners installed by the page can fire.
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.action === "DAPP_QUEUE_STATUS" && msg.origin === window.location.origin) {
    const waiting = requestQueue.waitingFor(msg.requestId);
    if (waiting !== undefined) respond({ waiting });
    return;
  }
  if (!msg || typeof msg !== "object") return;
  if (msg.action !== "WEBLN_EVENT" || msg.origin !== window.location.origin) return;
  postToPage({
    type: EVT_TYPE,
    event: msg.event,
    payload: msg.payload,
  });
});

// ---------------------------------------------------------------------------
// bitcoin: / lightning: link click interception
//
// `protocol_handlers` in manifest.json is Chrome-only. On Firefox (and as a
// secondary path even on Chrome where the user hasn't registered the
// handler), intercept clicks on bitcoin:/lightning:/web+lightning: anchors
// and forward the URI to the wallet.
// ---------------------------------------------------------------------------
const URI_SCHEMES = /^(lightning:|bitcoin:|web\+lightning:|lnurl:)/i;

function closestAnchor(node: EventTarget | null): HTMLAnchorElement | null {
  let el = node as Node | null;
  while (el) {
    if (el instanceof HTMLAnchorElement && el.href) return el;
    el = el.parentNode;
  }
  return null;
}

document.addEventListener(
  "click",
  (event) => {
    // Script-dispatched clicks (el.click(), dispatchEvent) must not open the
    // wallet; only a real user gesture may.
    if (!event.isTrusted) return;
    if (event.defaultPrevented) return;
    if (event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = closestAnchor(event.target);
    if (!anchor) return;
    const href = anchor.getAttribute("href") || "";
    if (!URI_SCHEMES.test(href)) return;
    event.preventDefault();
    sendMessageWithRetry({
      action: "OPEN_URI_INTENT_FROM_PAGE",
      data: { uri: href },
    }).catch((err) => {
      log.error("[KaleidoSwap Content] URI intent forward failed:", err);
    });
  },
  // Bubble phase: a page that handles the link itself calls preventDefault()
  // first, and the check above then leaves the click alone.
  false,
);
