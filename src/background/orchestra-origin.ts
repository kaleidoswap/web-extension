/**
 * Origin-header injection for the Flashnet Orchestra API.
 *
 * Orchestra's client keys (`fnp_*`) reject any authenticated request that
 * arrives without an `Origin` header:
 *
 *   GET /v1/orchestration/status?id=… → 403
 *   { "error": { "code": "origin_required",
 *                "message": "Origin header is required for this key" } }
 *
 * Per the Fetch spec, `Origin` is only attached when the method is not
 * GET/HEAD, or when the request is CORS-tainted. An extension fetch to a host
 * covered by `host_permissions` is privileged (CORS is bypassed), so:
 *
 *   POST /quote, POST /submit  → Origin sent  → work
 *   GET  /status, GET /order   → no Origin    → 403 origin_required
 *
 * That asymmetry is exactly the bug it looks like: a bridge/withdraw order is
 * created and settles fine, but every status poll 403s, so the tracker never
 * sees `completed` and the UI sits on "confirming"/"processing" forever.
 *
 * `Origin` is a forbidden header name, so `fetch()` silently drops it — it has
 * to be added by the network stack. declarativeNetRequest's `modifyHeaders` is
 * the one mechanism that can, and `declarativeNetRequestWithHostAccess` keeps
 * it scoped to hosts we already hold permission for.
 *
 * Any origin value satisfies the server's check (it is a presence check, not an
 * allowlist), so we send our own extension origin rather than impersonating a
 * website.
 */
import { log } from "@/lib/log";
import { probeOriginHeader } from "@/protocols/spark/orchestra-client";

/** Host whose requests need the header. Must stay inside `host_permissions`. */
const ORCHESTRA_HOST = "orchestration.flashnet.xyz";

/**
 * Static rule id, in the session ruleset. Session rules die with the browser
 * session, which is what we want: the rule is re-added on every SW start and
 * never accumulates stale copies in the dynamic ruleset.
 */
const ORIGIN_RULE_ID = 1001;

/** True once the rule has been (re)installed in this SW lifetime. */
let installed = false;

/** `chrome-extension://<id>` — a truthful, stable origin for our requests. */
function extensionOrigin(): string {
  // getURL("") → "chrome-extension://<id>/"; strip the trailing slash.
  return chrome.runtime.getURL("").replace(/\/$/, "");
}

/**
 * Install the Origin-injection rule. Best-effort and idempotent: a browser
 * without declarativeNetRequest (or one that refuses to set `Origin`) just
 * leaves status polls failing, which the UI now surfaces as an error instead
 * of an endless spinner.
 */
export async function installOrchestraOriginRule(): Promise<void> {
  if (installed) return;
  const dnr = chrome.declarativeNetRequest;
  if (!dnr?.updateSessionRules) {
    log.warn(
      "[Orchestra] declarativeNetRequest unavailable — status polls will fail " +
        "with origin_required (403).",
    );
    return;
  }
  try {
    await dnr.updateSessionRules({
      removeRuleIds: [ORIGIN_RULE_ID],
      addRules: [
        {
          id: ORIGIN_RULE_ID,
          priority: 1,
          action: {
            type: "modifyHeaders" as chrome.declarativeNetRequest.RuleActionType,
            requestHeaders: [
              {
                header: "Origin",
                operation: "set" as chrome.declarativeNetRequest.HeaderOperation,
                value: extensionOrigin(),
              },
            ],
          },
          condition: {
            requestDomains: [ORCHESTRA_HOST],
            // Only our own requests. Without this, a web page's fetch to the
            // same host would also get its Origin rewritten to ours.
            initiatorDomains: [chrome.runtime.id],
            // Extension fetches surface as xmlhttprequest; `other` covers the
            // SW-initiated variants some Chrome versions report instead.
            resourceTypes: [
              "xmlhttprequest",
              "other",
            ] as chrome.declarativeNetRequest.ResourceType[],
          },
        },
      ],
    });
    installed = true;
    log.info(`[Orchestra] Origin header injection installed for ${ORCHESTRA_HOST}`);
    // Confirm the header actually reaches the API. Browsers may refuse to set
    // `Origin` via declarativeNetRequest; without this probe that shows up much
    // later as a bridge tracker that never advances.
    void probeOriginHeader().then((ok) => {
      if (ok) {
        log.info("[Orchestra] Origin-header probe passed — status polling available");
      } else {
        log.error(
          "[Orchestra] Origin-header probe FAILED (403 origin_required): this " +
            "browser will not set Origin via declarativeNetRequest, so " +
            "cross-chain order status cannot be polled.",
        );
      }
    });
  } catch (err) {
    log.error(
      "[Orchestra] failed to install the Origin-injection rule — cross-chain " +
        "status polls will fail with origin_required:",
      err instanceof Error ? err.message : String(err),
    );
  }
}
