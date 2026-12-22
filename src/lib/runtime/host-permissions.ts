import { isChromeExtension } from "@/lib/runtime/chrome-storage";

function parseOrigin(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    // Chrome match patterns use HTTP(S) schemes for the corresponding
    // WebSocket transports. Requesting a literal ws:// or wss:// origin is not
    // a valid optional host permission and leaves relay sockets blocked.
    if (url.protocol === "wss:") url.protocol = "https:";
    if (url.protocol === "ws:") url.protocol = "http:";
    return url.origin;
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
}

export function getOriginPermissionPattern(rawUrl: string): string {
  return `${parseOrigin(rawUrl)}/*`;
}

export async function hasOriginPermission(rawUrl: string): Promise<boolean> {
  if (!isChromeExtension() || !chrome.permissions?.contains) {
    return true;
  }

  try {
    return await chrome.permissions.contains({
      origins: [getOriginPermissionPattern(rawUrl)],
    });
  } catch {
    return false;
  }
}

export async function ensureOriginPermission(rawUrl: string): Promise<void> {
  return ensureOriginsPermission([rawUrl]);
}

/**
 * Request host permissions for multiple URLs in one chrome.permissions.request()
 * call. Batching is required: sequential calls each await a user-gesture check
 * and Chrome's gesture window expires after the first dialog resolves, so the
 * second call is silently blocked. One batched call = one dialog, one gesture.
 */
export async function ensureOriginsPermission(
  rawUrls: string[],
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const urls = rawUrls.map((u) => u.trim()).filter(Boolean);
  if (!urls.length) return;
  if (!isChromeExtension()) return;

  const origins = [...new Set(urls.map(getOriginPermissionPattern))];
  if (!chrome.permissions) return;
  if (!chrome.permissions.request) {
    throw new Error(`Missing host permission for ${origins.join(", ")}`);
  }

  const request = chrome.permissions.request({ origins });
  // Chrome's prompt can open behind a small popup window; don't wait on it forever.
  const granted = options.timeoutMs
    ? await Promise.race([
        request,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`No answer to the permission prompt for ${origins.join(", ")}`)),
            options.timeoutMs,
          ),
        ),
      ])
    : await request;
  if (!granted) {
    const deniedOrigins = [...new Set(urls.map(parseOrigin))];
    throw new Error(`Permission denied for: ${deniedOrigins.join(", ")}`);
  }
}

/**
 * The broad "all sites" optional host permission. Needed by flows that open
 * network connections (e.g. NIP-46 relay WebSockets) to hosts not statically
 * declared in the manifest's host_permissions. In Manifest V3 those sockets are
 * blocked without a granted host permission, which is why an ungranted relay
 * makes a bunker appear "unreachable".
 */
const ALL_SITES_ORIGINS = ["https://*/*", "http://localhost:*/*", "http://127.0.0.1:*/*"];

/**
 * Whether the broad all-sites host permission is already granted. Checking for
 * the https all-hosts origin is sufficient to know the all-sites grant is in
 * effect. Guarded for non-extension environments (returns true so callers don't
 * gate features).
 */
export async function hasAllSitesPermission(): Promise<boolean> {
  if (!isChromeExtension() || !chrome.permissions?.contains) {
    return true;
  }

  try {
    return await chrome.permissions.contains({ origins: ["https://*/*"] });
  } catch {
    return false;
  }
}

/**
 * Request the broad all-sites optional host permission. MUST be called from a
 * user gesture in a UI context (e.g. a click handler in the popup). Returns
 * whether the permission is granted; never throws on denial so the caller can
 * inform the user and continue gracefully.
 */
export async function ensureAllSitesPermission(): Promise<boolean> {
  if (!isChromeExtension()) return true;
  if (!chrome.permissions?.request) return false;

  try {
    return await chrome.permissions.request({ origins: ALL_SITES_ORIGINS });
  } catch {
    return false;
  }
}
