import { DAPP_REQUEST_TIMEOUT_MS } from "@/lib/confirmation-timing";

export const MAX_WAITING_DAPP_REQUESTS = 8;
/**
 * Waiting slots for message reads that usually need no prompt (a site with
 * standing decrypt consent decrypting an inbox in parallel). They still run
 * one at a time; one that does prompt goes through the background's bounded
 * confirmation queue like any other request.
 */
export const MAX_WAITING_BULK_DAPP_REQUESTS = 128;

/** Which waiting limit a request counts against. */
export type DappQueueLane = "default" | "bulk";

const BULK_DAPP_REQUEST_TYPES: ReadonlySet<string> = new Set([
  "NOSTR_GET_PUBLIC_KEY",
  "NOSTR_GET_RELAYS",
  "NOSTR_NIP04_DECRYPT",
  "NOSTR_NIP44_DECRYPT",
]);

export function dappQueueLane(type: unknown): DappQueueLane {
  return typeof type === "string" && BULK_DAPP_REQUEST_TYPES.has(type) ? "bulk" : "default";
}

export function maxWaitingDappRequests(lane: DappQueueLane): number {
  return lane === "bulk" ? MAX_WAITING_BULK_DAPP_REQUESTS : MAX_WAITING_DAPP_REQUESTS;
}
export const DAPP_QUEUE_WAIT_MS = 60_000;
/** The active request releases the queue after this long, answered or not. */
export const DAPP_ACTIVE_REQUEST_MS = DAPP_REQUEST_TIMEOUT_MS;

/** "queued": expired before it ran. "active": ran past DAPP_ACTIVE_REQUEST_MS. */
export type DappQueueTimeout = "queued" | "active";

/** Identifies one request in the content script of the originating document. */
export interface DappQueueLocation {
  tabId: number;
  documentId?: string;
  origin: string;
  requestId: string;
}

interface WaitingRequest {
  lane: DappQueueLane;
  run: () => Promise<void>;
  timer: ReturnType<typeof setTimeout>;
  expiresAt: number;
  onTimeout: (reason: DappQueueTimeout) => void;
}

/** One content-script queue per document. Only requests that actually wait count. */
export class DappRequestQueue {
  private activeId: string | undefined;
  private readonly waiting = new Map<string, WaitingRequest>();

  enqueue(
    id: string,
    run: () => Promise<void>,
    onTimeout: (reason: DappQueueTimeout) => void,
    lane: DappQueueLane = "default",
  ): "accepted" | "duplicate" | "full" {
    if (id === this.activeId || this.waiting.has(id)) return "duplicate";
    if (!this.activeId) {
      void this.run(id, run, onTimeout);
      return "accepted";
    }
    let inLane = 0;
    for (const queued of this.waiting.values()) if (queued.lane === lane) inLane++;
    if (inLane >= maxWaitingDappRequests(lane)) return "full";

    const timer = setTimeout(() => {
      this.waiting.delete(id);
      onTimeout("queued");
    }, DAPP_QUEUE_WAIT_MS);
    this.waiting.set(id, {
      lane,
      run,
      timer,
      expiresAt: Date.now() + DAPP_QUEUE_WAIT_MS,
      onTimeout,
    });
    return "accepted";
  }

  waitingFor(id: string): number | undefined {
    return id === this.activeId ? this.waiting.size : undefined;
  }

  private async run(
    id: string,
    work: () => Promise<void>,
    onTimeout: (reason: DappQueueTimeout) => void,
  ): Promise<void> {
    this.activeId = id;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    // A background call that never answers must not hold the document's queue
    // until reload. The work keeps running; its late answer is dropped by the page.
    const expired = new Promise<"expired">((resolve) => {
      deadline = setTimeout(() => resolve("expired"), DAPP_ACTIVE_REQUEST_MS);
    });
    try {
      if ((await Promise.race([work(), expired])) === "expired") onTimeout("active");
    } finally {
      clearTimeout(deadline);
      this.activeId = undefined;
      for (const [nextId, queued] of this.waiting) {
        clearTimeout(queued.timer);
        this.waiting.delete(nextId);
        if (queued.expiresAt <= Date.now()) {
          queued.onTimeout("queued");
          continue;
        }
        void this.run(nextId, queued.run, queued.onTimeout);
        break;
      }
    }
  }
}
