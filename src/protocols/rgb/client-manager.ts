/**
 * KaleidoClient Manager — sourced from @kaleidoswap/wallet-engine.
 *
 * The RGB client lifecycle (HTTP + NWC transports, maker) now lives in the
 * engine's `adapters/rgb` entry. The NWC transport carries a nostr/relay
 * dependency, so the engine injects it: this module registers the extension's
 * `NwcRlnClient` via `setNwcRlnClientFactory()` at import time — running before
 * any RGB connect because every consumer imports `kaleidoClientManager` from here.
 */
import {
  kaleidoClientManager,
  setNwcRlnClientFactory,
  type KaleidoClientConfig,
  type NwcRlnClientLike,
} from "@kaleidoswap/wallet-engine/adapters/rgb";
import { NwcRlnClient } from "@/protocols/rgb/nwc-rln-client";

setNwcRlnClientFactory((nwcUri) => new NwcRlnClient(nwcUri) as unknown as NwcRlnClientLike);

export { kaleidoClientManager, type KaleidoClientConfig };
