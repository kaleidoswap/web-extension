import { useEffect, useRef } from "react";
import { decodeBip21, isBip21Uri } from "@/lib/transfers/bip21";
import { isLnurl, decodeLnurlBech32 } from "@/lib/transfers/lnurl";
import { consumePendingUri } from "@/lib/transfers/pending-uri";
import { log } from "@/lib/log";

function isBolt11Invoice(input: string): boolean {
  const lower = input.trim().toLowerCase();
  return (
    lower.startsWith("lnbc") ||
    lower.startsWith("lntb") ||
    lower.startsWith("lnsb") ||
    lower.startsWith("lnbcrt")
  );
}

function parseIntentHash(hash: string): string | null {
  if (!hash.startsWith("#intent?uri=")) return null;
  return decodeURIComponent(hash.slice("#intent?uri=".length));
}

/**
 * Peek at a bech32 LNURL to determine if it encodes an auth (login) or
 * withdraw request — without fetching the endpoint. Auth URLs embed `tag=login`
 * directly in the query string per LUD-04; withdraw URLs always require a fetch.
 * Returns "auth", "withdraw", or "pay" (default for unknown/pay).
 */
function peekLnurlTag(lnurlValue: string): "auth" | "withdraw" | "pay" {
  try {
    const url = new URL(decodeLnurlBech32(lnurlValue));
    const tag = url.searchParams.get("tag");
    if (tag === "login") return "auth";
    if (tag === "withdrawRequest") return "withdraw";
    return "pay";
  } catch {
    return "pay";
  }
}

export interface UriIntent {
  type: string;
  uri: string;
  payload?: Record<string, unknown>;
}

/**
 * Classify a `bitcoin:`/`lightning:`/`lnurl:` URI into a routable intent.
 * Pure — no storage or DOM access — so both intent sources share one decoder.
 */
export function classifyUriIntent(uri: string): UriIntent {
  let type = "unknown";
  let payload: Record<string, unknown> | undefined;

  const lower = uri.toLowerCase();

  if (isBip21Uri(uri)) {
    const parsed = decodeBip21(uri);
    if (parsed?.lightning) {
      type = "lightning-payment";
      payload = { invoice: parsed.lightning, amount: parsed.amount };
    } else if (parsed?.address) {
      type = "bitcoin-onchain";
      payload = { address: parsed.address, amount: parsed.amount };
    }
  } else if (lower.startsWith("lightning:")) {
    const inner = uri.slice("lightning:".length);
    if (isBolt11Invoice(inner)) {
      type = "lightning-payment";
      payload = { invoice: inner };
    } else if (isLnurl(inner)) {
      const tag = peekLnurlTag(inner);
      type = tag === "auth" ? "lnurl-auth" : tag === "withdraw" ? "lnurl-withdraw" : "lnurl";
      payload = { lnurl: inner };
    }
  } else if (lower.startsWith("web+lightning:")) {
    const inner = uri.slice("web+lightning:".length);
    if (isBolt11Invoice(inner)) {
      type = "lightning-payment";
      payload = { invoice: inner };
    } else if (isLnurl(inner)) {
      const tag = peekLnurlTag(inner);
      type = tag === "auth" ? "lnurl-auth" : tag === "withdraw" ? "lnurl-withdraw" : "lnurl";
      payload = { lnurl: inner };
    }
  } else if (lower.startsWith("lnurl:")) {
    const inner = uri.slice("lnurl:".length);
    if (isLnurl(inner)) {
      const tag = peekLnurlTag(inner);
      type = tag === "auth" ? "lnurl-auth" : tag === "withdraw" ? "lnurl-withdraw" : "lnurl";
      payload = { lnurl: inner };
    }
  } else if (lower.startsWith("lnurlw:")) {
    // lnurlw: is the canonical scheme for LNURL-withdraw QR codes
    const inner = uri.slice("lnurlw:".length);
    type = "lnurl-withdraw";
    payload = { lnurl: inner };
  } else if (lower.startsWith("lnurlp:")) {
    const inner = uri.slice("lnurlp:".length);
    type = "lnurl";
    payload = { lnurl: inner };
  }

  return { type, uri, payload };
}

export function useUriIntent(params: { onIntent: (intent: UriIntent) => void }) {
  // `params` is a fresh object literal on every render, so it can't be a
  // dependency — the effect must run exactly once per mount.
  const onIntentRef = useRef(params.onIntent);
  onIntentRef.current = params.onIntent;

  useEffect(() => {
    let cancelled = false;

    const dispatch = (uri: string) => {
      if (cancelled) return;
      const intent = classifyUriIntent(uri);
      log.info("[useUriIntent] Detected URI intent:", intent.type, uri);
      onIntentRef.current(intent);
    };

    // Source 1: `protocol_handlers` opened the popup at `#intent?uri=...`.
    const hashUri = parseIntentHash(window.location.hash);
    if (hashUri) {
      // Clear the hash so we don't re-process on refresh
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      dispatch(hashUri);
      return;
    }

    // Source 2: the background parked a URI from a page click or a deep link.
    void consumePendingUri().then((uri) => {
      if (uri) dispatch(uri);
    });

    return () => {
      cancelled = true;
    };
  }, []);
}
