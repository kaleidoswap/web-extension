import { checkRlnMakerNetworkCompatibility } from "@/lib/wallet/rln-maker-network";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { RgbConfig } from "@/protocols/types/rgb";

type CompatibilityCheck = typeof checkRlnMakerNetworkCompatibility;

export async function assertRgbLnHttpCompatibility(
  config: RgbConfig,
  compatibilityCheck: CompatibilityCheck = checkRlnMakerNetworkCompatibility,
): Promise<void> {
  const nodeUrl = config.nodeUrl?.trim();
  if (!nodeUrl) throw new Error("RGB node URL not configured");

  const makerUrl = config.makerUrl?.trim();
  if (!makerUrl) return;

  await compatibilityCheck({
    nodeUrl,
    makerUrl,
    nodeJwt: config.jwt || config.apiKey || undefined,
    // Maker credentials are not currently stored separately from the legacy
    // node apiKey field. Probe anonymously rather than leaking a node token.
    makerApiKey: undefined,
  });
}

export function resetRgbClientForReconnect(): void {
  kaleidoClientManager.reset();
}

/**
 * Marks an RGB_LN config as allowed to use the engine's fund-moving RLN
 * escape-hatch operations (wallet-engine >= 1.0.0-beta.61).
 *
 * The swap flow needs `atomicTaker` to whitelist the incoming HTLC; without
 * this flag the engine rejects it with `PRIVILEGED_OP` and every RGB swap
 * fails at the taker step. Every RGB_LN connect must go through here so the
 * capability is uniform across foreground connects, startup restores, unlock
 * reconnects, and rollbacks — see the field docs on `RgbConfig`.
 */
export function withRlnPrivilegedOps<T extends RgbConfig>(config: T): T {
  return { ...config, allowPrivilegedOps: true };
}

/**
 * Single background seam for direct HTTP RGB_LN connections.
 *
 * Every foreground connect, startup restore, unlock reconnect, and lazy
 * reconnect must pass through here so an MV3 worker restart cannot bypass the
 * node/maker network guard. NWC connections intentionally use their existing
 * path because they do not expose a direct node HTTP endpoint to probe.
 */
export async function connectRgbLnHttp(
  protocolManager: ProtocolManager,
  config: RgbConfig,
  options: {
    compatibilityCheck?: CompatibilityCheck;
    compatibilityAlreadyChecked?: boolean;
  } = {},
): Promise<void> {
  if (!options.compatibilityAlreadyChecked) {
    await assertRgbLnHttpCompatibility(config, options.compatibilityCheck);
  }
  resetRgbClientForReconnect();
  const { apiKey: legacyNodeToken, ...adapterConfig } = config;
  await protocolManager.connect(
    "RGB_LN",
    withRlnPrivilegedOps({
      ...adapterConfig,
      jwt: config.jwt || legacyNodeToken,
    } as RgbConfig),
  );
}
