import { log } from "@/lib/log";
import { resolveRgbL1BfaOptions } from "@/background/rgb-l1-evm-chains";
import { translateNotificationText } from "./notification-i18n";
import { toEngineProtocol } from "@/lib/wallet/routing";
import { arkadeClientManager } from "@/protocols/arkade/client-manager";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";
import {
  getArkadeLifecycleSettings,
  sanitizeArkadeWalletMode,
} from "@/protocols/arkade/lifecycle-settings";
import {
  BARK_ESPLORA_URLS,
  BARK_SERVER_URLS,
  DEFAULT_ARKADE_SERVER_URL,
  DEFAULT_RGB_L1_NETWORK,
  DEFAULT_LIQUID_NETWORK,
  getDefaultRgbL1Indexer,
  resolveRgbL1TransportEndpoints,
  resolveLiquidSync,
  resolveArkadeConnectTarget,
} from "@/lib/config";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";
import { configureRgbL1VssBackup } from "@/background/vss";
import {
  connectRgbLnHttp,
  resetRgbClientForReconnect,
  withRlnPrivilegedOps,
} from "@/background/rgb-ln-http-connect";
import { isRgbPersistenceError, keepUnreadableRgbL1Store } from "@/background/rgb-l1-reset";
import { connectLiquidAfterUnlock } from "@/background/liquid-unlock";
import { enqueueRgbLifecycleOperation } from "@/background/rgb-lifecycle-queue";
import { migrateLegacyRgbCredentialsOnUnlock } from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { loadDecryptedJwtForNode, loadDecryptedNwcUri } from "@/lib/wallet/credential-store";
import type { WalletStatePayload } from "@/lib/wallet/state";
import { isOptionalAccountEnabled, sanitizeStoredProtocolConfigs } from "@/lib/wallet/networks";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolConfig } from "@/protocols/base/IProtocolAdapter";
import type { ProtocolType } from "@/protocols/types/base";
import type { RgbConfig } from "@/protocols/types/rgb";
import type { SparkConfig } from "@/protocols/types/spark";
import type { ArkadeConfig } from "@/protocols/types/arkade";
import { getExternalLightningNodeState } from "@/background/external-lightning-node";
import { guardIncomingVtxos } from "./arkade-vtxo-lifecycle";

/**
 * Connect-in-progress registry for protocols whose connect isn't gated by
 * `ensureAdapterConnected` (currently just LIQUID — see below). A message
 * handler resolving the adapter (withResolvedAdapter/withProtocolAdapter in
 * middleware.ts) can arrive while auto-connect-on-unlock (below) or an
 * explicit user-triggered connect (protocol-storage.ts's
 * connectProtocolWithStorage) is still in flight; without this, it just
 * checks `isConnected()` immediately, sees false, and fails — instead of
 * waiting for the connect that's already happening to finish.
 */
const protocolConnectInFlight = new Map<ProtocolType, Promise<void>>();

/** Track `promise` as the in-flight connect for `protocol`; auto-clears once it settles. */
export function trackConnectInFlight(
  protocol: ProtocolType,
  promise: Promise<void>,
): Promise<void> {
  protocolConnectInFlight.set(protocol, promise);
  const clearIfCurrent = () => {
    if (protocolConnectInFlight.get(protocol) === promise) {
      protocolConnectInFlight.delete(protocol);
    }
  };
  // Use both settlement handlers instead of a dangling `finally()` chain.
  // The promise returned by `finally()` mirrors a rejection; leaving it
  // unobserved makes an expected connection failure surface as an unhandled
  // rejection even when the original promise is consumed by allSettled().
  void promise.then(clearIfCurrent, clearIfCurrent);
  return promise;
}

interface StoredProtocolConfig {
  activeProtocol?: ProtocolType;
  protocols: {
    rgb?: RgbConfig & { connected: boolean };
    rgbL1?: {
      network?: string;
      indexerUrl?: string;
      transportEndpoints?: string[];
      connected: boolean;
      // VSS cloud backup (on by default). `vssStoreId` is a stable, non-secret
      // namespace; the signing key is never persisted (re-derived from the seed
      // at connect time).
      vssEnabled?: boolean;
      vssServerUrl?: string;
      vssStoreId?: string;
    };
    spark?: { network?: string; connected: boolean };
    arkade?: { network?: string; arkServerUrl?: string; connected: boolean };
    bark?: { network?: string; arkServerUrl?: string; esploraUrl?: string; connected: boolean };
    liquid?: {
      network?: string;
      esploraUrl?: string;
      waterfalls?: boolean;
      allowDefaultEsploraFallback?: boolean;
      connected: boolean;
    };
  };
}

/** Migrate legacy secrets, then reconnect exactly one RGB backing after unlock. */
export function connectRgbFamilyAfterUnlock(params: {
  protocolManager: ProtocolManager;
  mnemonic: string;
  /** Internal switch transaction only: selection is intentionally cleared until connect succeeds. */
  allowStagedRlnSelection?: boolean;
}): Promise<void> {
  const { protocolManager, mnemonic, allowStagedRlnSelection = false } = params;
  return enqueueRgbLifecycleOperation(async () => {
    // This must precede sanitization and every adapter connect. A failed
    // migration rejects the queued operation, preserving raw recovery data.
    await migrateLegacyRgbCredentialsOnUnlock(mnemonic);
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.PROTOCOLS,
      STORAGE_KEYS.SAVED_NODE_URL,
      STORAGE_KEYS.SAVED_MAKER_URL,
      STORAGE_KEYS.SAVED_RGB_TRANSPORT,
      STORAGE_KEYS.RGB_MODE,
    ]);
    const protocols = sanitizeStoredProtocolConfigs(
      stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
    );
    const mode = (stored[STORAGE_KEYS.RGB_MODE] as string | undefined) ?? "l1";

    if (mode === "rln") {
      const externalLightning = await getExternalLightningNodeState();
      if (
        !allowStagedRlnSelection &&
        (externalLightning.selectedNode !== "rln" || externalLightning.selectionIssue)
      )
        return;
      const rgb = protocols.rgb as unknown as RgbConfig & { connected: boolean };
      const savedMakerUrl = stored[STORAGE_KEYS.SAVED_MAKER_URL] as string | undefined;
      const makerUrlExplicit = Boolean(savedMakerUrl || rgb.makerUrlExplicit === true);
      const makerUrl = makerUrlExplicit ? savedMakerUrl || rgb.makerUrl || "" : "";
      const transport = stored[STORAGE_KEYS.SAVED_RGB_TRANSPORT] === "nwc" ? "nwc" : "http";
      await Promise.resolve(protocolManager.disconnect?.("RGB_L1")).catch(() => {});

      if (transport === "nwc") {
        const nwcUri = await loadDecryptedNwcUri(mnemonic);
        if (!nwcUri) throw new Error("RGB NWC connection string unavailable");
        resetRgbClientForReconnect();
        await protocolManager.connect(
          "RGB_LN",
          withRlnPrivilegedOps({
            ...rgb,
            protocol: "RGB_LN",
            mnemonic,
            transport: "nwc",
            nwcUri,
            nodeUrl: undefined,
            makerUrl,
            makerUrlExplicit,
          } satisfies RgbConfig),
        );
        return;
      }

      const nodeUrl = (stored[STORAGE_KEYS.SAVED_NODE_URL] as string | undefined) || rgb.nodeUrl;
      if (!nodeUrl) throw new Error("RGB node URL not configured");
      if (!(await hasOriginPermission(nodeUrl))) {
        throw new Error(`Missing host permission for stored RGB node ${nodeUrl}`);
      }
      const jwt = (await loadDecryptedJwtForNode(mnemonic, nodeUrl)) || undefined;
      await connectRgbLnHttp(
        protocolManager,
        {
          ...rgb,
          protocol: "RGB_LN",
          mnemonic,
          transport: "http",
          nodeUrl,
          jwt,
          makerUrl,
          makerUrlExplicit,
        } satisfies RgbConfig,
        { compatibilityAlreadyChecked: !makerUrlExplicit },
      );
      return;
    }

    const l1 = protocols.rgbL1;
    const network = String(l1.network ?? DEFAULT_RGB_L1_NETWORK) as
      "mainnet" | "signet" | "regtest" | "testnet";
    const indexerUrl = String(l1.indexerUrl ?? getDefaultRgbL1Indexer(network));
    if (/^https?:\/\//i.test(indexerUrl) && !(await hasOriginPermission(indexerUrl))) {
      throw new Error(`Missing host permission for stored RGB-L1 indexer ${indexerUrl}`);
    }
    const connectConfig = {
      protocol: "RGB_L1",
      mnemonic,
      network,
      indexerUrl,
      transportEndpoints: resolveRgbL1TransportEndpoints(l1.transportEndpoints, network),
      ...(await resolveRgbL1BfaOptions(network)),
    } as unknown as ProtocolConfig;
    await Promise.resolve(protocolManager.disconnect?.("RGB_LN")).catch(() => {});
    resetRgbClientForReconnect();
    try {
      await protocolManager.connect("RGB_L1", connectConfig);
    } catch (error) {
      if (!isRgbPersistenceError(error)) throw error;
      await Promise.resolve(protocolManager.disconnect?.("RGB_L1")).catch(() => {});
      await keepUnreadableRgbL1Store(network);
      await protocolManager.connect("RGB_L1", connectConfig);
    }
    const adapter = protocolManager.getAdapter("RGB_L1");
    if (adapter.isConnected()) await adapter.refreshBalances();
    await configureRgbL1VssBackup({
      protocolManager,
      mnemonic,
      network,
      vssEnabled: l1.vssEnabled as boolean | undefined,
      vssServerUrl: l1.vssServerUrl as string | undefined,
    });
  });
}

export async function initializeProtocolsFromStorage(params: {
  protocolManager: ProtocolManager;
  onRgbConfiguredChange?: (configured: boolean) => void;
  walletMnemonic?: string | null;
  onArkadeConnected?: () => void;
  onBarkConnected?: () => void;
  /** Called as each protocol's connect settles (success or failure) so the
   * caller can broadcast readiness progressively instead of after all. */
  onProtocolSettled?: (protocol: string) => void;
}): Promise<void> {
  const {
    protocolManager,
    onRgbConfiguredChange,
    walletMnemonic,
    onArkadeConnected,
    onBarkConnected,
    onProtocolSettled,
  } = params;
  const result = await chrome.storage.local.get([
    STORAGE_KEYS.FIRST_TIME_SETUP,
    "activeProtocol",
    "protocols",
    STORAGE_KEYS.SAVED_NODE_URL,
    STORAGE_KEYS.SAVED_MAKER_URL,
    STORAGE_KEYS.SAVED_RGB_TRANSPORT,
    STORAGE_KEYS.RGB_MODE,
    STORAGE_KEYS.ARKADE_SERVER_URL,
    STORAGE_KEYS.ARKADE_DELEGATOR_URL,
    STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
    STORAGE_KEYS.ARKADE_VTXO_THRESHOLD,
  ]);

  // RGB counts as "configured" when an HTTP node URL is saved OR an NWC
  // transport is selected (the NWC URI is stored encrypted, decrypted below).
  const rgbTransport = result[STORAGE_KEYS.SAVED_RGB_TRANSPORT] as string | undefined;
  onRgbConfiguredChange?.(!!result[STORAGE_KEYS.SAVED_NODE_URL] || rgbTransport === "nwc");

  if (!result[STORAGE_KEYS.FIRST_TIME_SETUP]) {
    log.info("[Background] First-time setup incomplete — skipping protocol restore");
    return;
  }

  if (!result.protocols) return;

  const protocols = sanitizeStoredProtocolConfigs(
    result.protocols as Record<string, Record<string, unknown>> | undefined,
  ) as unknown as StoredProtocolConfig["protocols"];
  const knownProtocols: ProtocolType[] = [
    "RGB_LN",
    "RGB_L1",
    "SPARK",
    "ARKADE",
    "BARK",
    "BTC",
    "LIQUID",
  ];
  // RGB is one-or-the-other: skip the L1 restore when the wallet is in RLN mode.
  const rgbMode = (result[STORAGE_KEYS.RGB_MODE] as string | undefined) ?? "l1";
  const externalLightning = await getExternalLightningNodeState();

  // Build connect tasks for all stored protocols, then run them in parallel.
  // Each protocol loads its own SDK chunk independently so Spark, Arkade, and
  // RGB don't block each other during the heavy import() + network handshake.
  const connectTasks: Array<{ protocol: string; task: () => Promise<void> }> = [];

  for (const [protocol, config] of Object.entries(protocols)) {
    // The storage key "rgbL1" maps to the engine's "RGB_L1"; everything else
    // upper-cases to its account id (toEngineProtocol bridges "RGB" → "RGB_LN").
    const protocolType =
      protocol === "rgbL1"
        ? ("RGB_L1" as ProtocolType)
        : toEngineProtocol(protocol.toUpperCase() as "RGB" | "SPARK" | "ARKADE");
    if (!knownProtocols.includes(protocolType)) {
      log.warn(`[Background] Unknown protocol in storage: ${protocol}, skipping`);
      continue;
    }

    if (protocolType === "RGB_LN") {
      // RGB is one-or-the-other: skip the RLN node restore unless the wallet is
      // in RLN mode. Mirrors the RGB_L1 gate below; without it a wallet that
      // switched to node-less RGB-L1 would re-connect the RLN node on the next
      // cold start (protocols.rgb.connected stays true), leaving both up.
      if (
        rgbMode !== "rln" ||
        externalLightning.selectedNode !== "rln" ||
        externalLightning.selectionIssue
      )
        continue;
      const rgbConfig = config as RgbConfig & { connected: boolean };
      // SAVED_RGB_TRANSPORT is the single source of truth (the protocols.rgb
      // blob's `transport` echo can go stale when switching transports).
      const transport = rgbTransport === "nwc" ? "nwc" : "http";
      if (transport === "nwc") {
        // The NWC URI is encrypted with the master mnemonic, so restoring an
        // NWC node needs an unlocked wallet (like SPARK/ARKADE). Relays are WSS,
        // so there is no HTTP origin to gate with host permissions.
        if (!walletMnemonic) {
          log.info("[Background] RGB NWC restore needs an unlocked wallet — skipping auto-connect");
          continue;
        }
      } else {
        if (!rgbConfig.nodeUrl) {
          log.info("[Background] RGB nodeUrl not configured — skipping auto-connect");
          continue;
        }
        if (!(await hasOriginPermission(rgbConfig.nodeUrl))) {
          log.warn(
            `[Background] Missing host permission for stored RGB node ${rgbConfig.nodeUrl} — skipping auto-connect`,
          );
          continue;
        }
      }
    }

    if (!config.connected) continue;

    if (protocolType === "SPARK") {
      if (!walletMnemonic) {
        log.info("[Background] SPARK mnemonic unavailable — skipping auto-connect");
        continue;
      }
      const sparkConfig = config as StoredProtocolConfig["protocols"]["spark"];
      connectTasks.push({
        protocol,
        task: () =>
          protocolManager.connect(protocolType, {
            ...(sparkConfig ?? {}),
            protocol: "SPARK",
            mnemonic: walletMnemonic,
            network: (sparkConfig?.network ?? "mainnet") as SparkConfig["network"],
          } satisfies SparkConfig),
      });
    } else if (protocolType === "ARKADE") {
      if (!walletMnemonic) {
        log.info("[Background] Arkade mnemonic unavailable — skipping auto-connect");
        continue;
      }
      const arkadeConfig = config as StoredProtocolConfig["protocols"]["arkade"];
      const lifecycleSettings = getArkadeLifecycleSettings({
        stored: result,
        protocolConfig: (arkadeConfig ?? {}) as Record<string, unknown>,
      });
      // The stored server URL is evidence of the network: a legacy signet URL
      // under a defaulted `mainnet` label must not connect to mainnet.
      const { network, arkServerUrl } = resolveArkadeConnectTarget(
        arkadeConfig?.network,
        result[STORAGE_KEYS.ARKADE_SERVER_URL],
        arkadeConfig?.arkServerUrl,
        DEFAULT_ARKADE_SERVER_URL,
      );
      connectTasks.push({
        protocol,
        task: async () => {
          await protocolManager.connect(protocolType, {
            ...(arkadeConfig ?? {}),
            protocol: "ARKADE",
            mnemonic: walletMnemonic,
            network,
            arkServerUrl,
            ...lifecycleSettings,
          } satisfies ArkadeConfig);
          onArkadeConnected?.();
        },
      });
    } else if (protocolType === "BARK") {
      if (!walletMnemonic) {
        log.info("[Background] bark mnemonic unavailable — skipping auto-connect");
        continue;
      }
      const barkConfig = config as StoredProtocolConfig["protocols"]["bark"];
      // Signet-only for now — sanitizeAccountNetwork folds everything else onto
      // it, so a stored mainnet value cannot open a mainnet wallet by accident.
      const network = (barkConfig?.network === "mainnet" ? "mainnet" : "signet") as
        "mainnet" | "signet";
      connectTasks.push({
        protocol,
        task: async () => {
          await protocolManager.connect(protocolType, {
            ...(barkConfig ?? {}),
            protocol: "BARK",
            mnemonic: walletMnemonic,
            network,
            arkServerUrl: barkConfig?.arkServerUrl || BARK_SERVER_URLS[network],
            esploraUrl: barkConfig?.esploraUrl || BARK_ESPLORA_URLS[network],
            // bark derives its keys from the phrase; the database is named per
            // wallet because Wallet.open does not check one against the other.
            dbName: `bark-${network}`,
          } as unknown as ProtocolConfig);
          onBarkConnected?.();
        },
      });
    } else if (protocolType === "RGB_LN") {
      if (!walletMnemonic) {
        log.info("[Background] RGB mnemonic unavailable — skipping auto-connect");
        continue;
      }
      connectTasks.push({
        protocol,
        task: () =>
          enqueueRgbLifecycleOperation(async () => {
            // A popup/webapp lifecycle request may have been ahead of this cold-
            // start restore in the RGB queue. Read only after reaching the front
            // so an old worker snapshot cannot reinstall a stale node or mode.
            await migrateLegacyRgbCredentialsOnUnlock(walletMnemonic);
            const fresh = await chrome.storage.local.get([
              STORAGE_KEYS.PROTOCOLS,
              STORAGE_KEYS.SAVED_NODE_URL,
              STORAGE_KEYS.SAVED_MAKER_URL,
              STORAGE_KEYS.SAVED_RGB_TRANSPORT,
              STORAGE_KEYS.RGB_MODE,
            ]);
            const freshExternalLightning = await getExternalLightningNodeState();
            if (
              ((fresh[STORAGE_KEYS.RGB_MODE] as string | undefined) ?? "l1") !== "rln" ||
              freshExternalLightning.selectedNode !== "rln" ||
              freshExternalLightning.selectionIssue
            ) {
              return;
            }
            const freshProtocols = sanitizeStoredProtocolConfigs(
              fresh[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
            );
            const rgbConfig = freshProtocols.rgb as unknown as RgbConfig & {
              connected: boolean;
            };
            if (!rgbConfig.connected) return;
            const savedMakerUrl = fresh[STORAGE_KEYS.SAVED_MAKER_URL] as string | undefined;
            const makerUrlExplicit = Boolean(savedMakerUrl || rgbConfig.makerUrlExplicit === true);
            const makerUrl = makerUrlExplicit ? savedMakerUrl || rgbConfig.makerUrl || "" : "";
            const transport = fresh[STORAGE_KEYS.SAVED_RGB_TRANSPORT] === "nwc" ? "nwc" : "http";

            if (transport === "nwc") {
              const nwcUri = await loadDecryptedNwcUri(walletMnemonic);
              if (!nwcUri) {
                throw new Error("RGB NWC connection string unavailable (wallet locked)");
              }
              resetRgbClientForReconnect();
              await protocolManager.connect(protocolType, {
                ...rgbConfig,
                protocol: "RGB_LN",
                mnemonic: walletMnemonic,
                transport: "nwc",
                nwcUri,
                nodeUrl: undefined,
                makerUrl,
                makerUrlExplicit,
              } satisfies RgbConfig);
              return;
            }

            const nodeUrl =
              (fresh[STORAGE_KEYS.SAVED_NODE_URL] as string | undefined) || rgbConfig.nodeUrl;
            if (!nodeUrl) return;
            if (!(await hasOriginPermission(nodeUrl))) {
              throw new Error(`Missing host permission for stored RGB node ${nodeUrl}`);
            }
            const savedJwt = (await loadDecryptedJwtForNode(walletMnemonic, nodeUrl)) || undefined;
            await connectRgbLnHttp(
              protocolManager,
              {
                ...rgbConfig,
                protocol: "RGB_LN",
                mnemonic: walletMnemonic,
                transport: "http",
                nodeUrl,
                jwt: savedJwt,
                makerUrl,
                makerUrlExplicit,
              } satisfies RgbConfig,
              { compatibilityAlreadyChecked: !makerUrlExplicit },
            );
          }),
      });
    } else if (protocolType === "RGB_L1") {
      // Node-less RGB-L1 (rgb-lib WASM): keys derive from the mnemonic in-process,
      // so it needs an unlocked wallet; skip when in RLN mode (mutually exclusive).
      if (rgbMode === "rln") continue;
      if (!walletMnemonic) {
        log.info("[Background] RGB-L1 mnemonic unavailable — skipping auto-connect");
        continue;
      }
      connectTasks.push({
        protocol,
        // Tracked like LIQUID, so a message handler resolving the RGB_L1
        // adapter (a swap refund's destination) waits for this connect
        // instead of failing "Not connected" while it is still running.
        task: () =>
          trackConnectInFlight(
            protocolType,
            enqueueRgbLifecycleOperation(async () => {
              await migrateLegacyRgbCredentialsOnUnlock(walletMnemonic);
              const fresh = await chrome.storage.local.get([
                STORAGE_KEYS.PROTOCOLS,
                STORAGE_KEYS.RGB_MODE,
              ]);
              if (((fresh[STORAGE_KEYS.RGB_MODE] as string | undefined) ?? "l1") === "rln") return;
              const freshProtocols = sanitizeStoredProtocolConfigs(
                fresh[STORAGE_KEYS.PROTOCOLS] as
                  Record<string, Record<string, unknown>> | undefined,
              );
              const l1Config = freshProtocols.rgbL1 as StoredProtocolConfig["protocols"]["rgbL1"];
              if (!l1Config?.connected) return;
              const network = (l1Config.network as string) || DEFAULT_RGB_L1_NETWORK;
              const indexerUrl =
                l1Config.indexerUrl ||
                getDefaultRgbL1Indexer(network as "mainnet" | "signet" | "regtest" | "testnet");
              const transportEndpoints = resolveRgbL1TransportEndpoints(
                l1Config.transportEndpoints,
                network as "mainnet" | "signet" | "regtest" | "testnet",
              );
              if (/^https?:\/\//i.test(indexerUrl) && !(await hasOriginPermission(indexerUrl))) {
                throw new Error(`Missing host permission for RGB-L1 indexer ${indexerUrl}`);
              }
              const l1ConnectConfig = {
                protocol: "RGB_L1",
                mnemonic: walletMnemonic,
                indexerUrl,
                transportEndpoints,
                network,
                ...(await resolveRgbL1BfaOptions(
                  network as "mainnet" | "signet" | "regtest" | "testnet",
                )),
              } as unknown as ProtocolConfig;
              try {
                await protocolManager.connect(protocolType, l1ConnectConfig);
              } catch (err) {
                // This build can't read the store: keep it aside and open a new wallet.
                if (isRgbPersistenceError(err)) {
                  await Promise.resolve(protocolManager.disconnect?.("RGB_L1")).catch(() => {});
                  await keepUnreadableRgbL1Store(network);
                  await protocolManager.connect(protocolType, l1ConnectConfig);
                } else {
                  throw err;
                }
              }
              const adapter = protocolManager.getAdapter("RGB_L1");
              if (adapter.isConnected()) {
                await adapter.refreshBalances();
              }
              // Re-arm VSS cloud backup on auto-reconnect (on by default; idempotent).
              // No silent auto-restore: RGB-L1 restore is consent-first (onboarding
              // step / Settings → RGB backup), so an empty wallet is never
              // overwritten from the cloud unattended.
              await configureRgbL1VssBackup({
                protocolManager,
                mnemonic: walletMnemonic,
                network,
                vssEnabled: l1Config?.vssEnabled,
                vssServerUrl: l1Config?.vssServerUrl,
              });
            }),
          ),
      });
    } else if (protocolType === "LIQUID") {
      // Liquid (lwk WASM): a standard descriptor wallet whose keys derive from
      // the mnemonic in-process, so it needs an unlocked wallet. No node.
      if (!walletMnemonic) {
        log.info("[Background] Liquid mnemonic unavailable — skipping auto-connect");
        continue;
      }
      const liquidConfig = config as StoredProtocolConfig["protocols"]["liquid"];
      const network = (liquidConfig?.network as string) || DEFAULT_LIQUID_NETWORK;
      const { esploraUrl, waterfalls } = resolveLiquidSync(network as "mainnet" | "testnet", {
        esploraUrl: liquidConfig?.esploraUrl,
        waterfalls: liquidConfig?.waterfalls,
      });
      const allowDefaultEsploraFallback =
        waterfalls && liquidConfig?.allowDefaultEsploraFallback === true;
      connectTasks.push({
        protocol,
        // Use dev's connectLiquidAfterUnlock (waterfalls→plain-Esplora fallback
        // with lifecycle state), wrapped in trackConnectInFlight so a message
        // handler resolving the LIQUID adapter can await this in-flight connect
        // instead of racing an immediate isConnected() check (see the LIQUID
        // branch in ensureAdapterConnected below).
        task: () =>
          trackConnectInFlight(
            protocolType,
            connectLiquidAfterUnlock({
              protocolManager,
              mnemonic: walletMnemonic,
              network,
              esploraUrl,
              waterfalls,
              allowDefaultEsploraFallback,
              requirePersistedConfiguration: true,
              afterConnect: async () => {
                const adapter = protocolManager.getAdapter("LIQUID");
                if (!adapter.isConnected()) return;
                try {
                  await adapter.refreshBalances();
                } catch (err) {
                  log.warn(
                    "[Background] Liquid initial balance refresh failed:",
                    (err as Error)?.message ?? err,
                  );
                }
              },
            }).then(() => undefined),
          ),
      });
    } else {
      connectTasks.push({
        protocol,
        task: () => protocolManager.connect(protocolType, config as ProtocolConfig),
      });
    }
  }

  // Connect all protocols in parallel — each loads its SDK chunk independently.
  // Each settle notifies the caller so readiness paints progressively.
  const results = await Promise.allSettled(
    connectTasks.map((t) =>
      t.task().finally(() => {
        try {
          onProtocolSettled?.(t.protocol);
        } catch {
          // Progress notification must never fail the connect itself.
        }
      }),
    ),
  );
  for (let i = 0; i < results.length; i++) {
    const { protocol } = connectTasks[i];
    if (results[i].status === "fulfilled") {
      log.info(`[Background] Auto-connected to ${protocol}`);
    } else {
      log.warn(
        `[Background] Failed to auto-connect to ${protocol}:`,
        (results[i] as PromiseRejectedResult).reason,
      );
    }
  }

  if (result.activeProtocol) {
    try {
      await protocolManager.setActiveProtocol(result.activeProtocol);
    } catch {
      // Stored active protocol isn't connected — fall back to first connected
      // Same order as the unlock fallback; Liquid cannot serve sites.
      const fallbackOrder: ProtocolType[] = ["SPARK", "ARKADE", "RGB_LN", "RGB_L1"];
      for (const protocol of fallbackOrder) {
        try {
          const adapter = protocolManager.getAdapter(protocol);
          if (adapter.isConnected()) {
            await protocolManager.setActiveProtocol(protocol);
            log.info(
              `[Background] Active protocol fell back from ${result.activeProtocol} to ${protocol}`,
            );
            break;
          }
        } catch {
          // adapter not available
        }
      }
    }
  }
}

export async function isWalletLocked(): Promise<boolean> {
  try {
    const result = await chrome.storage.local.get([
      STORAGE_KEYS.LAST_ACTIVITY_TIME,
      STORAGE_KEYS.LOCK_TIMEOUT,
      STORAGE_KEYS.FIRST_TIME_SETUP,
    ]);

    if (!result[STORAGE_KEYS.FIRST_TIME_SETUP]) return false;

    const lastActivity = result[STORAGE_KEYS.LAST_ACTIVITY_TIME];
    const lockTimeout = result[STORAGE_KEYS.LOCK_TIMEOUT] || 600_000;

    if (lockTimeout === -1) return false;

    // Fail CLOSED: a wallet that exists but has no recorded activity has no
    // basis to be considered active — treating "unknown" as "active now"
    // would bypass the auto-lock deadline.
    if (typeof lastActivity !== "number") return true;

    return Date.now() - lastActivity >= lockTimeout;
  } catch (error) {
    // Fail CLOSED on storage errors — never report unlocked on unknown state.
    log.error("[Background] Failed to check lock status:", error);
    return true;
  }
}

export function startArkadeIncomingFundsListener(): void {
  arkadeClientManager.startIncomingFundsListener(async (notification) => {
    const items = notification.type === "vtxo" ? notification.newVtxos : notification.coins;
    const count = items.length;
    const sats = items.reduce((sum, v) => sum + v.value, 0);

    log.info(`[Background] Arkade incoming funds: ${count} item(s), ~${sats} sats`);

    try {
      await chrome.notifications.create({
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon128.png"),
        title: await translateNotificationText("Arkade Payment Received"),
        message:
          sats > 0
            ? await translateNotificationText("Received {{sats}} sats", {
                sats: sats.toLocaleString(),
              })
            : await translateNotificationText("Received {{count}} new VTXO(s)", { count }),
      });
    } catch (e) {
      log.warn("[Background] Notification failed (may not be permitted):", (e as Error).message);
    }

    void chrome.runtime
      .sendMessage({ action: "ARKADE_BALANCE_CHANGED", data: { count, sats } })
      .catch(() => {}); // popup may be closed

    // Schedule a settlement recheck so the confirmed (spendable) balance
    // updates once the preconfirmed VTXOs are included in the next ASP round.
    // Deduplication by name means rapid back-to-back payments only create one alarm.
    chrome.alarms.create("arkadeSettlementCheck", { delayInMinutes: 1 });

    if (notification.type === "vtxo") void guardIncomingVtxos();
  });
}

export async function ensureSparkConnected(params: {
  protocolManager: ProtocolManager;
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
}): Promise<void> {
  const { protocolManager, walletMnemonic, getSessionMnemonic } = params;
  const sparkAdapter = protocolManager.getAdapter("SPARK");
  if (sparkAdapter.isConnected()) return;

  const mnemonic = walletMnemonic ?? (await getSessionMnemonic());
  if (!mnemonic) throw new Error("Spark wallet not configured — wallet is locked");

  const storedLocal = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
  const storedProtos = sanitizeStoredProtocolConfigs(
    storedLocal[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
  );
  if (!isOptionalAccountEnabled(storedProtos.spark)) {
    throw new Error("Spark is turned off. Turn it on in Settings to use it.");
  }
  const network = storedProtos.spark.network ?? "mainnet";

  log.info("[Background] Spark not connected — auto-reconnecting...");
  await protocolManager.connect("SPARK", {
    protocol: "SPARK",
    network,
    mnemonic,
  } satisfies SparkConfig);
  log.info("[Background] Spark auto-reconnect complete");
}

export async function ensureArkadeConnected(params: {
  protocolManager: ProtocolManager;
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
  onConnected?: () => void;
}): Promise<void> {
  const { protocolManager, walletMnemonic, getSessionMnemonic, onConnected } = params;
  const arkadeAdapter = protocolManager.getAdapter("ARKADE");
  if (arkadeAdapter.isConnected()) return;

  const mnemonic = walletMnemonic ?? (await getSessionMnemonic());
  if (!mnemonic) throw new Error("Arkade wallet not configured — wallet is locked");

  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.ARKADE_SERVER_URL,
    STORAGE_KEYS.PROTOCOLS,
    STORAGE_KEYS.ARKADE_DELEGATOR_URL,
    STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
    STORAGE_KEYS.ARKADE_VTXO_THRESHOLD,
  ]);

  const storedProtos = sanitizeStoredProtocolConfigs(
    stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
  );
  if (!isOptionalAccountEnabled(storedProtos.arkade)) {
    throw new Error("Arkade is turned off. Turn it on in Settings to use it.");
  }
  const { network, arkServerUrl } = resolveArkadeConnectTarget(
    storedProtos.arkade.network,
    stored[STORAGE_KEYS.ARKADE_SERVER_URL],
    storedProtos.arkade.arkServerUrl,
    DEFAULT_ARKADE_SERVER_URL,
  );
  const lifecycleSettings = getArkadeLifecycleSettings({
    stored,
    protocolConfig: storedProtos.arkade,
  });

  log.info("[Background] Arkade not connected — auto-reconnecting...");
  await protocolManager.connect("ARKADE", {
    protocol: "ARKADE",
    mnemonic,
    arkServerUrl,
    network,
    walletMode: sanitizeArkadeWalletMode(storedProtos.arkade.walletMode),
    ...lifecycleSettings,
  } satisfies ArkadeConfig);
  onConnected?.();
  log.info("[Background] Arkade auto-reconnect complete");
}

/**
 * Reconnect the node-backed RGB Lightning (RGB_LN) adapter from stored config
 * if it isn't currently connected. Mirrors the RGB branch of the unlock flow.
 *
 * This is the RGB analogue of ensureSparkConnected/ensureArkadeConnected — and
 * it matters more than it looks: the KaleidoClient (RLN node + maker) lives in
 * service-worker memory, so an MV3 SW eviction silently drops it. Without this,
 * the maker routes (GET_TRADING_PAIRS / GET_NODE_PUBKEY / swap init) throw
 * "KaleidoClient not initialized" after a wake, the swap screen swallows it, and
 * the KaleidoSwap venue disappears leaving only Flashnet/Spark.
 *
 * Only the node-backed RLN account owns the maker client. Node-less RGB-L1 is a
 * separate WASM adapter with no getClient()/maker path, so we no-op unless the
 * stored RGB_MODE is "rln".
 */
async function ensureRgbConnectedInternal(params: {
  protocolManager: ProtocolManager;
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
}): Promise<void> {
  const { protocolManager, walletMnemonic, getSessionMnemonic } = params;
  const rgbAdapter = protocolManager.getAdapter("RGB_LN");
  const alreadyConnected = rgbAdapter.isConnected();
  const makerClientReady = kaleidoClientManager.isInitialized();

  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.PROTOCOLS,
    STORAGE_KEYS.SAVED_RGB_TRANSPORT,
    STORAGE_KEYS.SAVED_NODE_URL,
    STORAGE_KEYS.SAVED_MAKER_URL,
    STORAGE_KEYS.RGB_MODE,
  ]);

  // RGB is one-or-the-other: node-less L1 (default) OR the RLN node. Only "rln"
  // has a maker client to reconnect; L1 is handled by its own adapter path.
  const rgbMode = (stored[STORAGE_KEYS.RGB_MODE] as string | undefined) || "l1";
  if (rgbMode !== "rln") return;
  const externalLightning = await getExternalLightningNodeState();
  if (externalLightning.selectedNode !== "rln" || externalLightning.selectionIssue) {
    throw new Error("The RGB Lightning node is not the selected external Lightning node");
  }

  const storedProtos = sanitizeStoredProtocolConfigs(
    stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
  );
  const savedMakerUrl = stored[STORAGE_KEYS.SAVED_MAKER_URL] as string | undefined;
  const makerUrlExplicit = Boolean(savedMakerUrl || storedProtos.rgb.makerUrlExplicit === true);
  if (alreadyConnected && (!makerUrlExplicit || makerClientReady)) return;

  const mnemonic = walletMnemonic ?? (await getSessionMnemonic());
  if (!mnemonic) throw new Error("RGB wallet not configured — wallet is locked");

  const transport: "http" | "nwc" =
    (stored[STORAGE_KEYS.SAVED_RGB_TRANSPORT] as string | undefined) === "nwc" ? "nwc" : "http";
  const makerUrl = makerUrlExplicit
    ? savedMakerUrl || (storedProtos.rgb.makerUrl as string | undefined) || ""
    : "";

  log.info(`[Background] RGB_LN not connected — auto-reconnecting (transport=${transport})...`);

  if (transport === "nwc") {
    const nwcUri = await loadDecryptedNwcUri(mnemonic);
    if (!nwcUri) throw new Error("RGB NWC connection string unavailable");
    resetRgbClientForReconnect();
    await protocolManager.connect("RGB_LN", {
      protocol: "RGB_LN",
      network: storedProtos.rgb.network,
      mnemonic,
      makerUrl,
      transport: "nwc",
      nwcUri,
    } as RgbConfig);
  } else {
    const nodeUrl =
      (stored[STORAGE_KEYS.SAVED_NODE_URL] as string | undefined) ||
      (storedProtos.rgb.nodeUrl as string | undefined);
    if (!nodeUrl) throw new Error("RGB node URL not configured");
    const hasPermission = await hasOriginPermission(nodeUrl);
    if (!hasPermission) throw new Error(`Missing host permission for RGB node ${nodeUrl}`);
    const jwt = await loadDecryptedJwtForNode(mnemonic, nodeUrl);
    const legacyApiKey = storedProtos.rgb.apiKey as string | undefined;
    await connectRgbLnHttp(
      protocolManager,
      {
        protocol: "RGB_LN",
        network: storedProtos.rgb.network,
        mnemonic,
        makerUrl,
        makerUrlExplicit,
        transport: "http",
        nodeUrl,
        apiKey: jwt || legacyApiKey,
        jwt: jwt || undefined,
      } as RgbConfig,
      { compatibilityAlreadyChecked: !makerUrlExplicit },
    );
  }
  log.info("[Background] RGB_LN auto-reconnect complete");
}

export function ensureRgbConnected(params: {
  protocolManager: ProtocolManager;
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
}): Promise<void> {
  return enqueueRgbLifecycleOperation(() => ensureRgbConnectedInternal(params));
}

export async function ensureAdapterConnected(params: {
  protocolManager: ProtocolManager;
  protocol: ProtocolType | null | undefined;
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
  onArkadeConnected?: () => void;
}): Promise<void> {
  const { protocolManager, protocol, walletMnemonic, getSessionMnemonic, onArkadeConnected } =
    params;
  if (protocol === "SPARK") {
    await ensureSparkConnected({ protocolManager, walletMnemonic, getSessionMnemonic });
  }
  if (protocol === "ARKADE") {
    await ensureArkadeConnected({
      protocolManager,
      walletMnemonic,
      getSessionMnemonic,
      onConnected: onArkadeConnected,
    });
  }
  if (protocol === "RGB_LN") {
    await ensureRgbConnected({ protocolManager, walletMnemonic, getSessionMnemonic });
  }
  if (protocol === "RGB_L1") {
    // Node-less RGB-L1 connects on unlock (rgb-lib WASM load and a sync can
    // take a while). Wait for that connect instead of racing it; whether it
    // ended connected is checked by the caller.
    const inFlight = protocolConnectInFlight.get("RGB_L1");
    if (inFlight) await inFlight.catch(() => undefined);
  }
  if (protocol === "LIQUID") {
    // LIQUID has no dedicated ensureXConnected helper (no node, no persistent
    // reconnect loop) — but a message handler can still arrive while
    // auto-connect-on-unlock or an explicit user-triggered connect
    // (protocol-storage.ts) is already in flight. Wait for that instead of
    // immediately falling through to an isConnected() check that would race
    // it and fail spuriously.
    const inFlight = protocolConnectInFlight.get("LIQUID");
    if (inFlight) {
      await inFlight.catch(() => {
        // Swallow — withResolvedAdapter/withProtocolAdapter check
        // isConnected() right after this returns and raise their own
        // ConnectionError if the connect ultimately failed.
      });
    }
  }
}

const RETRY_DELAYS = [3_000, 10_000, 30_000];

export function scheduleProtocolRetry(params: {
  protocolManager: ProtocolManager;
  protocol: ProtocolType;
  config: ProtocolConfig;
  walletMnemonic: string | null;
  buildWalletStatePayload: () => WalletStatePayload;
  broadcastWalletStateChanged: (state: WalletStatePayload) => void;
  onArkadeConnected?: () => void;
  isCurrent?: () => boolean;
  trackInFlight?: (promise: Promise<void>) => void;
  attempt?: number;
}): void {
  const {
    protocolManager,
    protocol,
    config,
    walletMnemonic,
    buildWalletStatePayload,
    broadcastWalletStateChanged,
    onArkadeConnected,
    isCurrent = () => true,
    trackInFlight,
    attempt = 0,
  } = params;

  if (!isCurrent()) return;
  if (attempt >= RETRY_DELAYS.length) {
    log.warn(`[Background] ${protocol} reconnect exhausted after ${RETRY_DELAYS.length} attempts`);
    return;
  }

  const delay = RETRY_DELAYS[attempt];
  log.info(
    `[Background] Scheduling ${protocol} reconnect in ${delay / 1000}s (attempt ${attempt + 1}/${RETRY_DELAYS.length})`,
  );

  setTimeout(() => {
    const retryJob = (async () => {
      if (!isCurrent()) return;
      if (!walletMnemonic) {
        log.info(`[Background] ${protocol} retry skipped — wallet is locked`);
        return;
      }
      if (protocol === "SPARK" || protocol === "ARKADE") {
        const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
        const configs = stored[STORAGE_KEYS.PROTOCOLS] as
          Record<string, { enabled?: boolean } | undefined> | undefined;
        if (!isOptionalAccountEnabled(configs?.[protocol === "SPARK" ? "spark" : "arkade"])) {
          log.info(`[Background] ${protocol} retry skipped — account is turned off`);
          return;
        }
      }

      const adapter = (() => {
        try {
          return protocolManager.getAdapter(protocol);
        } catch {
          return null;
        }
      })();
      if (adapter?.isConnected()) {
        log.info(`[Background] ${protocol} retry skipped — already connected`);
        return;
      }

      try {
        await protocolManager.connect(protocol, config);
        if (!isCurrent()) return;
        log.info(`[Background] ${protocol} reconnected successfully on attempt ${attempt + 1}`);
        if (protocol === "ARKADE") onArkadeConnected?.();
        broadcastWalletStateChanged(buildWalletStatePayload());
      } catch (err) {
        if (!isCurrent()) return;
        log.warn(`[Background] ${protocol} reconnect attempt ${attempt + 1} failed:`, err);
        scheduleProtocolRetry({
          protocolManager,
          protocol,
          config,
          walletMnemonic,
          buildWalletStatePayload,
          broadcastWalletStateChanged,
          onArkadeConnected,
          isCurrent,
          trackInFlight,
          attempt: attempt + 1,
        });
      }
    })();
    trackInFlight?.(retryJob);
    // Retry jobs handle connection failures internally. Still attach an
    // observer so an unexpected throw never becomes an unhandled rejection.
    void retryJob.catch((err) => {
      if (isCurrent()) {
        log.error(`[Background] ${protocol} reconnect job failed:`, err);
      }
    });
  }, delay);
}
