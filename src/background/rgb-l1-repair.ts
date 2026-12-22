import { resolveRgbL1BfaOptions } from "@/background/rgb-l1-evm-chains";
import { keepRgbCopy, setRgbCopyContext } from "@/background/rgb-backup-copies";
import { setRgbUploadsHeld } from "@/background/rgb-backup-state";
import { putStateInPlace, readCurrentState, withSpentOutputs } from "@/background/rgb-local-copies";
import { deriveVssSigningKey } from "@/lib/wallet/vss-key";
import { enqueueRgbLifecycleOperation } from "@/background/rgb-lifecycle-queue";
import { DEFAULT_RGB_L1_NETWORK, resolveRgbL1TransportEndpoints } from "@/lib/config";
import { log } from "@/lib/log";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolConfig } from "@/protocols/base/IProtocolAdapter";

type RgbL1Network = "mainnet" | "signet" | "regtest" | "testnet";

export interface RgbL1RepairConfig {
  network?: string;
  indexerUrl: string;
  transportEndpoints?: string[];
  spentOutputs?: string[];
}

/** Config that opens the wallet without the consistency check. Never leave it open with it. */
export async function uncheckedRgbL1Config(params: {
  mnemonic: string;
  network: string;
  indexerUrl: string;
  endpoints: unknown;
}): Promise<ProtocolConfig> {
  const { mnemonic, network, indexerUrl, endpoints } = params;
  return {
    protocol: "RGB_L1",
    mnemonic,
    network,
    indexerUrl,
    transportEndpoints: resolveRgbL1TransportEndpoints(
      endpoints as string[] | undefined,
      network as RgbL1Network,
    ),
    ...(await resolveRgbL1BfaOptions(network as RgbL1Network)),
    skipConsistencyCheck: true,
  } as unknown as ProtocolConfig;
}

/**
 * Bring a store the consistency check refuses back in line with the chain.
 * The user asks for it after seeing the outputs the check names: it opens the
 * wallet with the check skipped, runs a full scan of both keychains and saves,
 * then closes the wallet again. The scan only adds outputs, so the ones the
 * user was shown (`spentOutputs`) are then marked spent in the saved state.
 *
 * It never leaves the wallet online with the check skipped. The caller then
 * connects normally, so the check decides whether the repair worked.
 */
export function repairRgbL1Store(params: {
  protocolManager: ProtocolManager;
  mnemonic: string;
  config: RgbL1RepairConfig;
}): Promise<void> {
  const { protocolManager, mnemonic, config } = params;
  return enqueueRgbLifecycleOperation(async () => {
    const indexerUrl = config.indexerUrl.trim();
    if (!indexerUrl) throw new Error("RGB-L1 indexer URL is required");
    if (/^https?:\/\//i.test(indexerUrl) && !(await hasOriginPermission(indexerUrl))) {
      throw new Error(`Missing host permission for ${indexerUrl}`);
    }
    const network = config.network || DEFAULT_RGB_L1_NETWORK;
    const connectConfig = await uncheckedRgbL1Config({
      mnemonic,
      network,
      indexerUrl,
      endpoints: config.transportEndpoints,
    });

    const disconnect = () =>
      Promise.resolve(protocolManager.disconnect?.("RGB_L1")).catch(() => {});
    await disconnect();
    try {
      await protocolManager.connect("RGB_L1", connectConfig);
      const adapter = protocolManager.getAdapter("RGB_L1") as unknown as {
        rescanAndSaveRgbL1Store?: () => Promise<void>;
      };
      if (typeof adapter.rescanAndSaveRgbL1Store !== "function") {
        throw new Error("This RGB engine cannot rescan its wallet store");
      }
      log.warn("[RGB-L1] Repair: full scan of a store the consistency check refused");
      await adapter.rescanAndSaveRgbL1Store();
    } finally {
      await disconnect();
    }
    if (config.spentOutputs?.length) {
      const state = await readCurrentState(network);
      if (!state) throw new Error("The RGB wallet store was not found");
      await setRgbCopyContext(deriveVssSigningKey(mnemonic).privateKey, network);
      await keepRgbCopy({ assets: null, transfers: null }, "beforeRestore");
      await putStateInPlace(network, withSpentOutputs(state, config.spentOutputs));
      // The cloud may hold a newer state than this one.
      await setRgbUploadsHeld(network, true);
    }
  });
}
