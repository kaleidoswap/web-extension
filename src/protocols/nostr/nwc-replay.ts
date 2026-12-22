import type { Event } from "nostr-tools/core";

// Retain claims for the entire accepted request lifetime. Never evict a live
// claim to make room: a full/unwritable ledger must fail closed.
const KEY = "nwcRequestClaims";
export const NWC_REQUEST_MAX_AGE_SECONDS = 10 * 60;
const PREVIOUS_REQUEST_MAX_AGE_SECONDS = 24 * 60 * 60;
const MAX_CLAIMS_PER_CONNECTION = 2048;
const MAX_CLAIMS = 8192;
let queue: Promise<unknown> = Promise.resolve();

export class NwcReplayQuotaError extends Error {
  constructor(options?: ErrorOptions) {
    super("This NWC connection has reached its request limit. Try again later.", options);
  }
}

export function claimNwcRequest(event: Event, servicePubkey: string): Promise<boolean> {
  const operation = queue.then(async () => {
    const now = Math.floor(Date.now() / 1000);
    if (
      !Number.isSafeInteger(event.created_at) ||
      event.created_at > now + 60 ||
      event.created_at < now - NWC_REQUEST_MAX_AGE_SECONDS
    )
      return false;
    const expiration = event.tags.find((tag) => tag[0] === "expiration")?.[1];
    if (expiration !== undefined && (!/^\d+$/.test(expiration) || Number(expiration) <= now))
      return false;
    const stored = (await chrome.storage.local.get(KEY))[KEY];
    if (stored !== undefined && (!stored || typeof stored !== "object" || Array.isArray(stored))) {
      throw new Error("Invalid NWC replay ledger");
    }
    // Each service key belongs to one authorized client. The existing key
    // format already separates these scopes and preserves claims across upgrades.
    const scope = `${servicePubkey}:`;
    const claims: Record<string, { until: number }> = {};
    let activeInScope = 0;
    let active = 0;
    for (const [key, claim] of Object.entries(stored ?? {})) {
      // Older numeric entries encode the event time plus the previous window.
      const until =
        typeof claim === "number"
          ? claim - PREVIOUS_REQUEST_MAX_AGE_SECONDS + NWC_REQUEST_MAX_AGE_SECONDS
          : (claim as { until?: unknown } | null)?.until;
      if (typeof until !== "number" || !Number.isFinite(until))
        throw new Error("Invalid NWC replay claim");
      if (until < now) continue;
      claims[key] = { until };
      active += 1;
      if (key.startsWith(scope)) activeInScope += 1;
    }
    const id = `${scope}${event.id}`;
    if (Object.hasOwn(claims, id)) return false;
    if (activeInScope >= MAX_CLAIMS_PER_CONNECTION || active >= MAX_CLAIMS) {
      throw new NwcReplayQuotaError();
    }
    claims[id] = {
      until: Math.min(
        event.created_at + NWC_REQUEST_MAX_AGE_SECONDS,
        Number(expiration ?? Infinity),
      ),
    };
    // Commit before any side effect. A crash after this write may leave an
    // unanswered request, but must never cause a payment to execute twice.
    try {
      await chrome.storage.local.set({ [KEY]: claims });
    } catch (cause) {
      throw new NwcReplayQuotaError({ cause });
    }
    return true;
  });
  queue = operation.catch(() => undefined);
  return operation;
}
