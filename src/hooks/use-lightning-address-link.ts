import { useEffect, useRef } from "react";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";

/**
 * When the Spark account first connects (e.g. right after restoring a wallet),
 * automatically find a kaleidoswap.me Lightning address owned by this wallet's
 * identity or routed to its current Spark payment address. This covers both a
 * normal wallet restore and legacy-to-native derivation migrations.
 *
 * Runs once per Spark connection. Disconnecting resets the attempt so wallet
 * replacement/import revalidates local handle state against the new wallet.
 */
export function useLightningAddressLink() {
  const sparkConnected = useWalletStore((s) => s.accounts.SPARK.connected);
  const attempted = useRef(false);

  useEffect(() => {
    if (!sparkConnected) {
      attempted.current = false;
      return;
    }
    if (attempted.current) return;
    attempted.current = true;
    let cancelled = false;

    void (async () => {
      try {
        // Connection state can become visible well before the background
        // wallet instance is ready — after a wallet import the Spark client
        // can take several seconds to initialize, and lookups until then
        // report "no handle". A bounded backoff (~15s total) outlasts that
        // window without turning handle discovery into ongoing polling.
        const retryDelaysMs = [500, 1000, 2000, 4000, 8000];
        for (let attempt = 0; attempt <= retryDelaysMs.length && !cancelled; attempt += 1) {
          const linked = await backgroundApi.kaleidoswapMeLookupByIdentity();
          if (linked) {
            log.info("[handle] linked existing Lightning address automatically", {
              name: linked.name,
              access: linked.access,
            });
            return;
          }
          if (attempt < retryDelaysMs.length) {
            await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
          }
        }
      } catch (err) {
        log.debug("[handle] auto-link skipped", err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [sparkConnected]);
}
