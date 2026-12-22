/**
 * Service-worker-wide WebSocket hygiene.
 *
 * Several bundled clients (explorer address watches, Nostr relays, wasm
 * transports) keep a socket around after the server closed it — MV3 suspends
 * the worker, Cloudflare drops idle connections — and a late `send()` on it
 * makes Chrome log "WebSocket is already in CLOSING or CLOSED state" for every
 * frame. Such a send is a no-op by spec (the bytes are discarded), so dropping
 * it here changes nothing but the noise; reconnects stay with each client
 * (the Arkade explorer watch already retries with 1 s→32 s backoff and falls
 * back to HTTP polling meanwhile).
 *
 * CONNECTING keeps the native behaviour (it throws), so callers that rely on
 * that error still see it.
 */

const GUARD_FLAG = "__kaleidoWsSendGuard";

export interface GuardableWebSocket {
  readyState: number;
  send(data: unknown): void;
}

/** Wraps `proto.send`; returns false when already installed or unavailable. */
export function installWebSocketSendGuard(
  target: { prototype: GuardableWebSocket } | undefined = (
    globalThis as { WebSocket?: { prototype: GuardableWebSocket } }
  ).WebSocket,
  onDropped?: (readyState: number) => void,
): boolean {
  if (!target?.prototype) return false;
  const proto = target.prototype as GuardableWebSocket & { [GUARD_FLAG]?: boolean };
  if (proto[GUARD_FLAG]) return false;
  const nativeSend = proto.send;
  if (typeof nativeSend !== "function") return false;
  // CLOSING = 2, CLOSED = 3 (constants are not on every polyfill).
  proto.send = function guardedSend(this: GuardableWebSocket, data: unknown) {
    if (this.readyState === 2 || this.readyState === 3) {
      onDropped?.(this.readyState);
      return;
    }
    return nativeSend.call(this, data);
  };
  Object.defineProperty(proto, GUARD_FLAG, { value: true });
  return true;
}
