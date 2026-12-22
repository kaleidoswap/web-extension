import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolType } from "@/protocols/types/base";
import { ConnectionError } from "@/protocols/types/base";

/**
 * Shared dependencies for route/asset message handler middleware.
 * Constructed once in the service worker and passed to both handlers.
 */
export interface MiddlewareDeps {
  protocolManager: ProtocolManager;
  ensureAdapterConnected: (protocol: ProtocolType | null | undefined) => Promise<void>;
}

/**
 * Resolve an adapter for an explicit protocol, ensuring it is connected.
 *
 * Use when the message payload contains a `protocol` field that specifies
 * exactly which adapter to use (Pattern A).
 */
export async function withProtocolAdapter(
  deps: MiddlewareDeps,
  protocol: ProtocolType,
): Promise<IProtocolAdapter> {
  await deps.ensureAdapterConnected(protocol);
  const adapter = deps.protocolManager.getAdapter(protocol);
  if (!adapter.isConnected()) {
    throw new ConnectionError("Not connected", protocol);
  }
  return adapter;
}

/**
 * Return the currently-active adapter, asserting it is connected.
 *
 * Use when the operation always targets whichever protocol the user
 * has selected (Pattern B).
 */
export function withActiveAdapter(deps: MiddlewareDeps): IProtocolAdapter {
  const adapter = deps.protocolManager.getActiveAdapter();
  if (!adapter.isConnected()) {
    throw new ConnectionError("Not connected", adapter.protocolName);
  }
  return adapter;
}

/**
 * Resolve the RGB adapter for on-chain / RGB-asset operations (UTXOs, blinded
 * receive, unspents, fee estimation, detailed balance). Prefers node-less RGB-L1
 * when connected, else node-backed RGB_LN. (Lightning-only ops use RGB_LN.)
 */
export async function withRgbAdapter(deps: MiddlewareDeps): Promise<IProtocolAdapter> {
  const l1 = (() => {
    try {
      return deps.protocolManager.getAdapter("RGB_L1");
    } catch {
      return null;
    }
  })();
  if (l1?.isConnected()) return l1;
  return withProtocolAdapter(deps, "RGB_LN");
}

/**
 * Resolve an adapter from an explicit protocol or fall back to the active one,
 * ensuring it is connected.
 *
 * Use when the message payload *may* contain a `protocol` field but also
 * has a sensible default (Pattern C).
 */
export async function withResolvedAdapter(
  deps: MiddlewareDeps,
  protocol: ProtocolType | null | undefined,
): Promise<IProtocolAdapter> {
  let targetProtocol = protocol || deps.protocolManager.getActiveProtocol();
  if (!targetProtocol) {
    throw new ConnectionError("No active protocol", "RGB_LN");
  }
  // "RGB" is addressed as RGB_LN; when LN isn't connected but node-less L1 is,
  // fall back to L1 so on-chain RGB/BTC works (LN, when up, still handles all).
  if (targetProtocol === "RGB_LN") {
    const lnConnected = (() => {
      try {
        return deps.protocolManager.getAdapter("RGB_LN").isConnected();
      } catch {
        return false;
      }
    })();
    if (!lnConnected) {
      const l1Connected = (() => {
        try {
          return deps.protocolManager.getAdapter("RGB_L1").isConnected();
        } catch {
          return false;
        }
      })();
      if (l1Connected) targetProtocol = "RGB_L1";
    }
  }
  await deps.ensureAdapterConnected(targetProtocol);
  const adapter = deps.protocolManager.getAdapter(targetProtocol);
  if (!adapter.isConnected()) {
    throw new ConnectionError("Not connected", targetProtocol);
  }
  return adapter;
}
