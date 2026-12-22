import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DAPP_ACTIVE_REQUEST_MS,
  DAPP_QUEUE_WAIT_MS,
  DappRequestQueue,
  dappQueueLane,
  MAX_WAITING_BULK_DAPP_REQUESTS,
  MAX_WAITING_DAPP_REQUESTS,
} from "@/lib/runtime/dapp-request-queue";

describe("dApp document request queue", () => {
  afterEach(() => vi.useRealTimers());

  it("counts actual waiting requests for the active request only", async () => {
    const queue = new DappRequestQueue();
    let finish!: () => void;
    const active = () => new Promise<void>((resolve) => (finish = resolve));
    const next = vi.fn(async () => {
      expect(queue.waitingFor("next")).toBe(0);
    });
    const timeout = vi.fn();

    expect(queue.enqueue("active", active, timeout)).toBe("accepted");
    expect(queue.enqueue("next", next, timeout)).toBe("accepted");
    expect(queue.enqueue("next", next, timeout)).toBe("duplicate");
    expect(queue.waitingFor("active")).toBe(1);
    expect(queue.waitingFor("next")).toBeUndefined();
    expect(next).not.toHaveBeenCalled();

    finish();
    await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
    expect(queue.waitingFor("active")).toBeUndefined();
    expect(timeout).not.toHaveBeenCalled();
  });

  it("bounds the queue and never dispatches an expired request", async () => {
    vi.useFakeTimers();
    const queue = new DappRequestQueue();
    let finish!: () => void;
    const active = () => new Promise<void>((resolve) => (finish = resolve));
    const run = vi.fn(async () => {});
    const timeout = vi.fn();

    queue.enqueue("active", active, timeout);
    for (let i = 0; i < MAX_WAITING_DAPP_REQUESTS; i++) {
      expect(queue.enqueue(String(i), run, timeout)).toBe("accepted");
    }
    expect(queue.enqueue("overflow", run, timeout)).toBe("full");

    await vi.advanceTimersByTimeAsync(DAPP_QUEUE_WAIT_MS);
    expect(timeout).toHaveBeenCalledTimes(MAX_WAITING_DAPP_REQUESTS);
    expect(timeout).toHaveBeenCalledWith("queued");
    expect(queue.waitingFor("active")).toBe(0);
    finish();
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
  });

  it("releases the queue when the active request never answers", async () => {
    vi.useFakeTimers();
    const queue = new DappRequestQueue();
    const stuck = () => new Promise<void>(() => {});
    const next = vi.fn(async () => {});
    const stuckTimeout = vi.fn();
    const nextTimeout = vi.fn();

    queue.enqueue("stuck", stuck, stuckTimeout);
    await vi.advanceTimersByTimeAsync(DAPP_ACTIVE_REQUEST_MS - DAPP_QUEUE_WAIT_MS + 1_000);
    queue.enqueue("next", next, nextTimeout);
    expect(next).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DAPP_QUEUE_WAIT_MS - 1_000);
    expect(stuckTimeout).toHaveBeenCalledExactlyOnceWith("active");
    expect(next).toHaveBeenCalledOnce();
    expect(nextTimeout).not.toHaveBeenCalled();
    expect(queue.waitingFor("stuck")).toBeUndefined();
  });

  it("does not time out an active request that answers in time", async () => {
    vi.useFakeTimers();
    const queue = new DappRequestQueue();
    const timeout = vi.fn();
    queue.enqueue("quick", async () => {}, timeout);
    await vi.advanceTimersByTimeAsync(DAPP_ACTIVE_REQUEST_MS * 2);
    expect(timeout).not.toHaveBeenCalled();
  });

  it("lets message decrypts and key reads wait in their own, larger lane", async () => {
    const queue = new DappRequestQueue();
    let finish!: () => void;
    const active = () => new Promise<void>((resolve) => (finish = resolve));
    const order: string[] = [];
    const timeout = vi.fn();

    queue.enqueue("active", active, timeout);
    for (let i = 0; i < MAX_WAITING_DAPP_REQUESTS; i++) {
      expect(queue.enqueue(`sign${i}`, async () => void order.push(`sign${i}`), timeout)).toBe(
        "accepted",
      );
    }
    expect(queue.enqueue("sign-overflow", async () => {}, timeout)).toBe("full");
    for (let i = 0; i < MAX_WAITING_BULK_DAPP_REQUESTS; i++) {
      expect(queue.enqueue(`dm${i}`, async () => void order.push(`dm${i}`), timeout, "bulk")).toBe(
        "accepted",
      );
    }
    expect(queue.enqueue("dm-overflow", async () => {}, timeout, "bulk")).toBe("full");
    expect(queue.waitingFor("active")).toBe(
      MAX_WAITING_DAPP_REQUESTS + MAX_WAITING_BULK_DAPP_REQUESTS,
    );

    finish();
    await vi.waitFor(() =>
      expect(order).toHaveLength(MAX_WAITING_DAPP_REQUESTS + MAX_WAITING_BULK_DAPP_REQUESTS),
    );
    // Still one at a time, in arrival order.
    expect(order[0]).toBe("sign0");
    expect(order.at(-1)).toBe(`dm${MAX_WAITING_BULK_DAPP_REQUESTS - 1}`);
    expect(timeout).not.toHaveBeenCalled();
  });

  it("puts only Nostr decrypts and key/relay reads in the bulk lane", () => {
    for (const type of [
      "NOSTR_NIP04_DECRYPT",
      "NOSTR_NIP44_DECRYPT",
      "NOSTR_GET_PUBLIC_KEY",
      "NOSTR_GET_RELAYS",
    ]) {
      expect(dappQueueLane(type)).toBe("bulk");
    }
    for (const type of [
      "NOSTR_SIGN_EVENT",
      "NOSTR_SIGN_SCHNORR",
      "NOSTR_NIP44_ENCRYPT",
      "WEBLN_SEND_PAYMENT",
      undefined,
      42,
    ]) {
      expect(dappQueueLane(type)).toBe("default");
    }
  });
});
