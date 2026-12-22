function getExtensionOrigin(): string {
  try {
    if (typeof chrome?.runtime?.getURL === "function") {
      const base = chrome.runtime.getURL("").replace(/\/+$/, "");
      if (base) return base;
    }
  } catch {
    /* fall back to chrome-extension:// when getURL is unavailable in tests */
  }
  return `chrome-extension://${chrome.runtime.id}`;
}

export function isExtensionInternalSender(sender?: chrome.runtime.MessageSender): boolean {
  // Content scripts share the extension id, so also verify the page origin.
  if (sender?.id !== chrome.runtime.id) return false;

  // Do not use sender.tab: extension confirmation popups also have tabs.
  const extPrefix = getExtensionOrigin();
  return (
    (typeof sender?.url === "string" && sender.url.startsWith(`${extPrefix}/`)) ||
    sender?.origin === extPrefix
  );
}

// Fail closed: new actions remain internal unless added to this public bridge allowlist.
const CONTENT_SCRIPT_ACTIONS = new Set<string>(["WEBAPP_REQUEST", "OPEN_URI_INTENT_FROM_PAGE"]);

export function requiresExtensionInternalSender(action: string): boolean {
  return !CONTENT_SCRIPT_ACTIONS.has(action);
}
