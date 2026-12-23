import { type MiddlewareDeps, withProtocolAdapter } from "@/background/middleware";
import { scheduleRgbL1VssBackup } from "@/background/vss";
import {
  fetchTestFaucetInfo,
  isAlreadyFundedError,
  postTestFaucetDrip,
  testFaucetDripSent,
  type TestFaucetDripRequest,
  type TestFaucetDripResult,
} from "@/lib/test-faucet";
import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { BTC_ASSET_ID } from "@/types/wallet";
import { enqueueRgbLifecycleOperation } from "./rgb-lifecycle-queue";
import { createTrackedRgbInvoice } from "./rgb-requests";

/** Long enough for the faucet, whose transfer must expire 10 min before the invoice does. */
const INVOICE_SECONDS = 3600;

/**
 * Funds the wallet from the test faucet in one call: a witness invoice per on-chain asset and a
 * BTC address on Mutinynet (RGB-L1), and a Liquid testnet address. Signed with the active Nostr key.
 */
export async function runTestFaucetDrip(args: {
  deps: MiddlewareDeps;
  rgb: boolean;
  liquid: boolean;
  nostrSecretKeyHex: string;
  fetchImpl?: typeof fetch;
}): Promise<TestFaucetDripResult> {
  const { deps, nostrSecretKeyHex, fetchImpl = fetch } = args;
  const info = await fetchTestFaucetInfo(fetchImpl);
  if (!info.drip) throw new Error("The test faucet doesn't offer one-click funding right now");

  const request: TestFaucetDripRequest = { rgb: [] };
  if (args.rgb) {
    const adapter = await withProtocolAdapter(deps, "RGB_L1");
    const assets = info.assets.filter((a) => a.rail === "onchain");
    if (assets.length > 0) {
      // Any-asset invoices: the wallet can't name an asset it has never held.
      const invoices = await enqueueRgbLifecycleOperation(async () => {
        const out: string[] = [];
        for (let i = 0; i < assets.length; i++) {
          const r = await createTrackedRgbInvoice(adapter, {
            witness: true,
            durationSeconds: INVOICE_SECONDS,
            minConfirmations: 1,
          });
          out.push(String(r.invoice));
        }
        return out;
      }).finally(() => scheduleRgbL1VssBackup(deps.protocolManager));
      request.rgb = assets.map((a, i) => ({ invoice: invoices[i], asset_id: a.asset_id }));
    }
    if (info.drip.btc_sat > 0) {
      request.btc_address = (await adapter.getReceiveAddress(BTC_ASSET_ID)).address;
    }
  }
  if (args.liquid && info.drip.liquid) {
    const adapter = await withProtocolAdapter(deps, "LIQUID");
    request.liquid_address = (await adapter.getReceiveAddress()).address;
  }
  if (request.rgb.length === 0 && !request.btc_address && !request.liquid_address) {
    throw new Error("Nothing to fund: switch RGB to Mutinynet or Liquid to Testnet");
  }
  // Recorded here, not in the popup, so it holds when the popup closes mid-request.
  const result = await postTestFaucetDrip(request, nostrSecretKeyHex, fetchImpl).catch(
    async (err: unknown) => {
      // A restored wallet may have claimed before this install.
      if (isAlreadyFundedError(err)) await recordClaim();
      throw err;
    },
  );
  if (testFaucetDripSent(result)) await recordClaim();
  return result;
}

async function recordClaim(): Promise<void> {
  await chrome.storage.local
    .set({ [STORAGE_KEYS.TEST_FUNDS_LAST_DRIP]: Date.now() })
    .catch((err: unknown) => log.warn("[TestFaucet] Recording the drip failed:", err));
}
