import { invalidateDappWalletAuthority } from "./dapp-authority";
import { log } from "@/lib/log";
import { resolveRgbL1BfaOptions } from "@/background/rgb-l1-evm-chains";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolConfig } from "@/protocols/base/IProtocolAdapter";
import type { ProtocolType } from "@/protocols/types/base";
import { fromEngineProtocol, isRgbProtocolValue } from "@/lib/wallet/routing";

import type { RgbConfig } from "@/protocols/types/rgb";
import type { SparkConfig } from "@/protocols/types/spark";
import type { ArkadeConfig } from "@/protocols/types/arkade";
import {
  buildArkadeLifecycleStoragePatch,
  getArkadeLifecycleSettings,
  sanitizeArkadeWalletMode,
} from "@/protocols/arkade/lifecycle-settings";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { migrateConnectionHistory } from "@/lib/wallet/connection-history";
import {
  beginLiquidSyncWarningSession,
  invalidateLiquidSyncWarningSession,
} from "@/background/liquid-sync-warning";
import { enqueueLiquidConnectionOperation } from "@/background/liquid-connection-queue";
import { stopBarkLifecycleAlarm } from "@/background/bark-lifecycle";
import { enqueueRgbLifecycleOperation } from "@/background/rgb-lifecycle-queue";
import {
  clearEncryptedJwt,
  clearEncryptedNwcUri,
  loadDecryptedJwt,
  loadDecryptedJwtForNode,
  loadDecryptedNwcUri,
  prepareEncryptedCredential,
  saveEncryptedJwt,
  saveEncryptedNwcUri,
} from "@/lib/wallet/credential-store";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";
import { configureRgbL1VssBackup } from "@/background/vss";
import {
  assertRgbLnHttpCompatibility,
  connectRgbLnHttp,
  resetRgbClientForReconnect,
  withRlnPrivilegedOps,
} from "@/background/rgb-ln-http-connect";
import { isRgbPersistenceError, keepUnreadableRgbL1Store } from "@/background/rgb-l1-reset";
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
  resolveArkadeServerUrl,
} from "@/lib/config";
import {
  sanitizeAccountNetwork,
  sanitizeStoredProtocolConfigs,
  type WalletAccountNetwork,
} from "@/lib/wallet/networks";

type ArkadeConnectConfig = ArkadeConfig & { walletMode?: "static" | "hd" };

const RGB_TRANSACTION_STORAGE_KEYS = [
  STORAGE_KEYS.PROTOCOLS,
  STORAGE_KEYS.RGB_MODE,
  STORAGE_KEYS.SAVED_MAKER_URL,
  STORAGE_KEYS.SAVED_RGB_TRANSPORT,
  STORAGE_KEYS.SAVED_NODE_URL,
  STORAGE_KEYS.SAVED_JWT,
  STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
  STORAGE_KEYS.SAVED_JWT_SALT,
  STORAGE_KEYS.SAVED_JWT_NODE_URL,
  STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED,
  STORAGE_KEYS.SAVED_NWC_URI_SALT,
  STORAGE_KEYS.ACTIVE_PROTOCOL,
  STORAGE_KEYS.ACTIVE_NETWORK,
] as const;

interface RgbTransactionSnapshot {
  storage: Record<string, unknown>;
  priorActiveProtocol: ProtocolType | null;
  priorRgbLnConnected: boolean;
  priorRgbL1Connected: boolean;
}

function isAdapterConnected(protocolManager: ProtocolManager, protocol: ProtocolType): boolean {
  try {
    return protocolManager.getAdapter(protocol).isConnected();
  } catch {
    return false;
  }
}

async function snapshotRgbTransaction(
  protocolManager: ProtocolManager,
): Promise<RgbTransactionSnapshot> {
  const storage = await chrome.storage.local.get([...RGB_TRANSACTION_STORAGE_KEYS]);
  return {
    storage: structuredClone(storage),
    priorActiveProtocol: protocolManager.getActiveProtocol() ?? null,
    priorRgbLnConnected: isAdapterConnected(protocolManager, "RGB_LN"),
    priorRgbL1Connected: isAdapterConnected(protocolManager, "RGB_L1"),
  };
}

async function restoreRgbStorage(snapshot: RgbTransactionSnapshot): Promise<void> {
  const present: Record<string, unknown> = {};
  const absent: string[] = [];
  for (const key of RGB_TRANSACTION_STORAGE_KEYS) {
    const value = snapshot.storage[key];
    if (value === undefined) absent.push(key);
    else present[key] = value;
  }
  if (Object.keys(present).length > 0) await chrome.storage.local.set(present);
  if (absent.length > 0) await chrome.storage.local.remove(absent);
}

async function restorePriorRgbRuntime(params: {
  protocolManager: ProtocolManager;
  snapshot: RgbTransactionSnapshot;
  mnemonic: string;
}): Promise<void> {
  const { protocolManager, snapshot, mnemonic } = params;
  await Promise.resolve(protocolManager.disconnect?.("RGB_LN")).catch(() => {});
  resetRgbClientForReconnect();

  if (snapshot.priorRgbL1Connected) {
    const protocols = sanitizeStoredProtocolConfigs(
      snapshot.storage[STORAGE_KEYS.PROTOCOLS] as
        Record<string, Record<string, unknown>> | undefined,
    );
    const l1 = protocols.rgbL1;
    const network = String(l1.network ?? DEFAULT_RGB_L1_NETWORK) as
      "mainnet" | "signet" | "regtest" | "testnet";
    await protocolManager.connect("RGB_L1", {
      protocol: "RGB_L1",
      mnemonic,
      network,
      indexerUrl: String(l1.indexerUrl ?? getDefaultRgbL1Indexer(network)),
      transportEndpoints: resolveRgbL1TransportEndpoints(l1.transportEndpoints, network),
      ...(await resolveRgbL1BfaOptions(network)),
    } as unknown as ProtocolConfig);
    await configureRgbL1VssBackup({
      protocolManager,
      mnemonic,
      network,
      vssEnabled: l1.vssEnabled as boolean | undefined,
      vssServerUrl: l1.vssServerUrl as string | undefined,
    });
  } else if (snapshot.priorRgbLnConnected) {
    const rawProtocols = snapshot.storage[STORAGE_KEYS.PROTOCOLS] as
      Record<string, Record<string, unknown>> | undefined;
    const rawRgb = getRawRgbConfig(rawProtocols);
    const protocols = sanitizeStoredProtocolConfigs(rawProtocols);
    const transport = snapshot.storage[STORAGE_KEYS.SAVED_RGB_TRANSPORT] === "nwc" ? "nwc" : "http";
    const savedMakerUrl = snapshot.storage[STORAGE_KEYS.SAVED_MAKER_URL] as string | undefined;
    const makerUrlExplicit = Boolean(savedMakerUrl || protocols.rgb.makerUrlExplicit === true);
    const makerUrl = makerUrlExplicit
      ? savedMakerUrl || (protocols.rgb.makerUrl as string | undefined) || ""
      : "";

    if (transport === "nwc") {
      const nwcUri = (await loadDecryptedNwcUri(mnemonic)) || nonEmptyString(rawRgb.nwcUri);
      if (!nwcUri) throw new Error("Previous RGB NWC credential unavailable during rollback");
      await protocolManager.connect(
        "RGB_LN",
        withRlnPrivilegedOps({
          ...protocols.rgb,
          protocol: "RGB_LN",
          mnemonic,
          transport: "nwc",
          nwcUri,
          makerUrl,
          makerUrlExplicit,
        } satisfies RgbConfig),
      );
    } else {
      const nodeUrl =
        (snapshot.storage[STORAGE_KEYS.SAVED_NODE_URL] as string | undefined) ||
        (protocols.rgb.nodeUrl as string | undefined);
      if (!nodeUrl) throw new Error("Previous RGB node URL unavailable during rollback");
      const jwt =
        (await loadDecryptedJwtForNode(mnemonic, nodeUrl)) ||
        nonEmptyString(rawRgb.jwt) ||
        nonEmptyString(rawRgb.apiKey);
      await connectRgbLnHttp(
        protocolManager,
        {
          ...protocols.rgb,
          protocol: "RGB_LN",
          mnemonic,
          transport: "http",
          nodeUrl,
          jwt: jwt || undefined,
          makerUrl,
          makerUrlExplicit,
        } satisfies RgbConfig,
        { compatibilityAlreadyChecked: true },
      );
    }
  }

  if (snapshot.priorActiveProtocol) {
    await protocolManager.setActiveProtocol(snapshot.priorActiveProtocol).catch(() => {});
  }
}

function sanitizeForLog(obj: Record<string, unknown>): Record<string, unknown> {
  const SENSITIVE = new Set([
    "mnemonic",
    "jwt",
    "apiKey",
    "password",
    "privateKey",
    "secret",
    "nwcUri",
  ]);
  return Object.fromEntries(
    Object.entries(obj).map(([k, v]) => [
      k,
      SENSITIVE.has(k) ? "[redacted]" : typeof v === "function" ? "[function]" : v,
    ]),
  );
}

function nonEmptyString(value: unknown): string {
  return typeof value === "string" && value.length > 0 ? value : "";
}

function normalizeNodeUrl(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\/$/, "") : "";
}

function getRawRgbConfig(rawProtocols: unknown): Record<string, unknown> {
  if (!rawProtocols || typeof rawProtocols !== "object") return {};
  const rgb = (rawProtocols as Record<string, unknown>).rgb;
  return rgb && typeof rgb === "object" ? (rgb as Record<string, unknown>) : {};
}

function clearRgbPlaintextCredentials(config: Record<string, unknown>): void {
  delete config.apiKey;
  delete config.jwt;
  delete config.nwcUri;
  delete config.mnemonic;
}

async function saveAndVerifyRgbCredential(params: {
  transport: "http" | "nwc";
  credential: string;
  mnemonic: string;
  nodeUrl?: string;
}): Promise<void> {
  const { transport, credential, mnemonic, nodeUrl } = params;
  if (!credential) return;

  if (transport === "nwc") {
    await saveEncryptedNwcUri(credential, mnemonic);
    if ((await loadDecryptedNwcUri(mnemonic)) !== credential) {
      throw new Error("RGB NWC credential verification failed");
    }
    return;
  }

  await saveEncryptedJwt(credential, mnemonic, nodeUrl);
  const verified = nodeUrl
    ? await loadDecryptedJwtForNode(mnemonic, nodeUrl)
    : await loadDecryptedJwt(mnemonic);
  if (verified !== credential) {
    throw new Error("RGB node credential verification failed");
  }
}

/**
 * Unlock-only migration for legacy plaintext credentials in protocols.rgb.
 * Ciphertext and the sanitized protocol blob become visible together; reconnect
 * callers must await this function and abort on any write/readback failure.
 */
export async function migrateLegacyRgbCredentialsOnUnlock(mnemonic: string): Promise<void> {
  const before = structuredClone(
    await chrome.storage.local.get([...RGB_TRANSACTION_STORAGE_KEYS]),
  ) as Record<string, unknown>;
  const rawProtocols = before[STORAGE_KEYS.PROTOCOLS] as
    Record<string, Record<string, unknown>> | undefined;
  const rawRgb = getRawRgbConfig(rawProtocols);
  const legacyHttpCredential =
    nonEmptyString(rawRgb.jwt) ||
    nonEmptyString(rawRgb.apiKey) ||
    nonEmptyString(before[STORAGE_KEYS.SAVED_JWT]);
  const legacyNwcCredential = nonEmptyString(rawRgb.nwcUri);
  if (!legacyHttpCredential && !legacyNwcCredential) return;

  const nodeUrl = normalizeNodeUrl(rawRgb.nodeUrl ?? before[STORAGE_KEYS.SAVED_NODE_URL]);
  if (legacyHttpCredential && !nodeUrl) {
    throw new Error("Cannot migrate legacy RGB node credential without its node URL");
  }

  // Existing verified ciphertext is authoritative when a stale plaintext copy
  // survived an older partial migration. Otherwise encrypt the raw recovery
  // source now.
  const httpCredential = legacyHttpCredential
    ? (await loadDecryptedJwtForNode(mnemonic, nodeUrl)) || legacyHttpCredential
    : "";
  const nwcCredential = legacyNwcCredential
    ? (await loadDecryptedNwcUri(mnemonic)) || legacyNwcCredential
    : "";

  // Encryption happens before any storage mutation, preserving the raw recovery
  // source automatically if key derivation or AES-GCM preparation fails.
  const preparedHttp = httpCredential
    ? await prepareEncryptedCredential(httpCredential, mnemonic)
    : null;
  const preparedNwc = nwcCredential
    ? await prepareEncryptedCredential(nwcCredential, mnemonic)
    : null;
  const protocols = sanitizeStoredProtocolConfigs(rawProtocols, {
    preserveLegacyRgbCredentials: true,
  });
  clearRgbPlaintextCredentials(protocols.rgb);
  const patch: Record<string, unknown> = {
    [STORAGE_KEYS.PROTOCOLS]: protocols,
  };
  if (preparedHttp) {
    patch[STORAGE_KEYS.SAVED_JWT_ENCRYPTED] = preparedHttp.encryptedJson;
    patch[STORAGE_KEYS.SAVED_JWT_SALT] = preparedHttp.salt;
    patch[STORAGE_KEYS.SAVED_JWT_NODE_URL] = nodeUrl;
  }
  if (preparedNwc) {
    patch[STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED] = preparedNwc.encryptedJson;
    patch[STORAGE_KEYS.SAVED_NWC_URI_SALT] = preparedNwc.salt;
  }

  const snapshot: RgbTransactionSnapshot = {
    storage: before,
    priorActiveProtocol: null,
    priorRgbLnConnected: false,
    priorRgbL1Connected: false,
  };
  try {
    await chrome.storage.local.set(patch);
    if (httpCredential && (await loadDecryptedJwtForNode(mnemonic, nodeUrl)) !== httpCredential) {
      throw new Error("RGB node credential verification failed");
    }
    if (nwcCredential && (await loadDecryptedNwcUri(mnemonic)) !== nwcCredential) {
      throw new Error("RGB NWC credential verification failed");
    }
    if (before[STORAGE_KEYS.SAVED_JWT] !== undefined) {
      await chrome.storage.local.remove(STORAGE_KEYS.SAVED_JWT);
    }
  } catch (error) {
    await restoreRgbStorage(snapshot);
    throw error;
  }
}

export async function saveActiveProtocol(protocol: ProtocolType): Promise<void> {
  await chrome.storage.local.set({ activeProtocol: protocol });
}

/** For callers already inside the connection queue; others use connectProtocolWithStorage. */
export async function connectProtocolWithStorageInternal(params: {
  protocolManager: ProtocolManager;
  protocol: ProtocolType;
  config: Record<string, unknown>;
  defaultMakerUrl: string;
  getMnemonic?: () => Promise<string | null>;
  onRgbConfiguredChange?: (configured: boolean) => void;
  onLiquidConfiguredChange?: (configured: boolean) => void;
}): Promise<{ success: boolean; message: string; protocol: ProtocolType }> {
  const {
    protocolManager,
    protocol,
    getMnemonic,
    onRgbConfiguredChange,
    onLiquidConfiguredChange,
  } = params;
  let { config } = params;
  let rgbLnCompatibilityChecked = false;
  let rgbLnRuntimeConnected = false;
  let rgbLnShouldClearHttpCredential = false;
  let rgbPreparedCredential: Awaited<ReturnType<typeof prepareEncryptedCredential>> | null = null;
  let rgbTransactionSnapshot: RgbTransactionSnapshot | null = null;
  let rgbMutationStarted = false;
  let rgbMnemonic: string | null = null;

  try {
    log.info(`[Background] connectProtocol(${protocol}) — received request`);

    if (protocol === "RGB_LN") {
      const transport = config.transport === "nwc" ? "nwc" : "http";
      // Honor the user-supplied maker URL (set in NodeConnection settings); only
      // fall back to the default when the caller did not provide one.
      const userMakerUrl = typeof config.makerUrl === "string" ? config.makerUrl.trim() : "";
      // The WDK RLN adapter derives the wallet's signing seed locally from the
      // master mnemonic (the remote node only needs its URL). Inject it here —
      // like RGB_L1/LIQUID — rather than persisting it; it is never sent to the
      // node and is stripped before the config is written to storage.
      const rlnMnemonic =
        (config.mnemonic as string | undefined) ?? (await getMnemonic?.()) ?? null;
      if (!rlnMnemonic) {
        throw new Error("Mnemonic is required for RGB Lightning node connection");
      }
      rgbMnemonic = rlnMnemonic;
      rgbTransactionSnapshot = await snapshotRgbTransaction(protocolManager);
      const storedBeforeConnect = rgbTransactionSnapshot.storage;
      const legacyRgb = getRawRgbConfig(storedBeforeConnect[STORAGE_KEYS.PROTOCOLS]);

      if (transport === "nwc") {
        // The node is reached over Nostr relays (WSS) — there is no HTTP
        // origin to gate with host permissions. Prefer an explicit URI, then
        // encrypted storage, and use protocols.rgb.nwcUri only for migration.
        const explicitNwcUri = Object.hasOwn(config, "nwcUri");
        const nwcUri = explicitNwcUri
          ? nonEmptyString(config.nwcUri)
          : (await loadDecryptedNwcUri(rlnMnemonic)) || nonEmptyString(legacyRgb.nwcUri);
        if (!nwcUri) {
          throw new Error("RGB NWC connection string is required");
        }
        const { apiKey: _apiKey, jwt: _jwt, nodeUrl: _nodeUrl, ...nwcConfig } = config;
        config = {
          ...nwcConfig,
          transport,
          nwcUri,
          mnemonic: rlnMnemonic,
          makerUrl: userMakerUrl,
          makerUrlExplicit: Boolean(userMakerUrl),
        };
      } else {
        if (!config.nodeUrl) {
          throw new Error("RGB node URL is required");
        }
        if (!(await hasOriginPermission(config.nodeUrl as string))) {
          throw new Error(`Missing host permission for ${config.nodeUrl}`);
        }
        const explicitNodeToken = Object.hasOwn(config, "jwt") || Object.hasOwn(config, "apiKey");
        const requestedNodeUrl = normalizeNodeUrl(config.nodeUrl);
        const persistedNodeUrl = normalizeNodeUrl(
          storedBeforeConnect[STORAGE_KEYS.SAVED_NODE_URL] ?? legacyRgb.nodeUrl,
        );
        const legacyNodeUrl = normalizeNodeUrl(legacyRgb.nodeUrl ?? persistedNodeUrl);
        const mayReusePersistedToken =
          Boolean(requestedNodeUrl) && requestedNodeUrl === persistedNodeUrl;
        const mayReuseLegacyToken = Boolean(requestedNodeUrl) && requestedNodeUrl === legacyNodeUrl;
        const nodeToken = explicitNodeToken
          ? nonEmptyString(config.jwt) || nonEmptyString(config.apiKey)
          : (mayReusePersistedToken
              ? await loadDecryptedJwtForNode(rlnMnemonic, requestedNodeUrl)
              : "") ||
            (mayReuseLegacyToken
              ? nonEmptyString(legacyRgb.jwt) || nonEmptyString(legacyRgb.apiKey)
              : "");
        const explicitEmptyHttpCredential = explicitNodeToken && !nodeToken;
        rgbLnShouldClearHttpCredential =
          explicitEmptyHttpCredential || (!explicitNodeToken && !nodeToken);
        const { nwcUri: _nwcUri, ...httpConfig } = config;
        config = {
          ...httpConfig,
          transport,
          jwt: nodeToken || undefined,
          mnemonic: rlnMnemonic,
          makerUrl: userMakerUrl,
          makerUrlExplicit: Boolean(userMakerUrl),
        };
      }
      // Validate an explicitly configured maker before tearing down RGB-L1 or
      // persisting the new mode. Legacy node-only callers keep their historical
      // behavior; the default maker remains an adapter fallback rather than a
      // reason to reject an otherwise healthy node connection.
      if (transport === "http" && userMakerUrl) {
        await assertRgbLnHttpCompatibility(config as unknown as RgbConfig);
      }
      if (transport === "http") rgbLnCompatibilityChecked = true;
      const rgbCredential =
        transport === "nwc"
          ? nonEmptyString(config.nwcUri)
          : nonEmptyString(config.jwt) || nonEmptyString(config.apiKey);
      if (rgbCredential) {
        rgbPreparedCredential = await prepareEncryptedCredential(rgbCredential, rlnMnemonic);
      }
      if (transport === "nwc") resetRgbClientForReconnect();
      // Mutually exclusive with node-less RGB-L1: connecting the RLN node tears
      // down the local rgb-lib wallet and records the active mode.
      rgbMutationStarted = true;
      await Promise.resolve(protocolManager.disconnect?.("RGB_L1")).catch(() => {});
      log.info("[Background] RGB config —", sanitizeForLog(config));
    }

    if (protocol === "SPARK") {
      if (!config.mnemonic) {
        throw new Error("Mnemonic is required for Spark connection");
      }
      config = {
        ...config,
        network: config.network || "mainnet",
      };
      log.info("[Background] SPARK config —", sanitizeForLog(config));
    }

    if (protocol === "RGB_L1") {
      // Node-less RGB-L1 (rgb-lib WASM): holds keys in-process, so inject the
      // mnemonic here rather than persisting it. The indexer is fetched from the
      // SW — gate https endpoints behind a host permission like the RGB node.
      const mnemonic = (config.mnemonic as string | undefined) ?? (await getMnemonic?.()) ?? null;
      if (!mnemonic) {
        throw new Error("Mnemonic is required for RGB-L1 connection");
      }
      if (!config.indexerUrl) {
        throw new Error("RGB-L1 indexer URL is required");
      }
      const indexer = String(config.indexerUrl);
      if (/^https?:\/\//i.test(indexer) && !(await hasOriginPermission(indexer))) {
        throw new Error(`Missing host permission for ${indexer}`);
      }
      // A normal reconnect/network change omits VSS preferences. Preserve the
      // user's saved destination and opt-out as part of the new RGB connection.
      const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      const savedVss = stored[STORAGE_KEYS.PROTOCOLS]?.rgbL1;
      const network = String(config.network || DEFAULT_RGB_L1_NETWORK) as
        "mainnet" | "signet" | "regtest" | "testnet";
      config = {
        ...config,
        vssEnabled: config.vssEnabled ?? savedVss?.vssEnabled ?? true,
        vssServerUrl: config.vssServerUrl ?? savedVss?.vssServerUrl,
        mnemonic,
        network,
        // Without a proxy every invoice is out-of-band, which payers that send through a
        // proxy (the faucet, other wallets) cannot pay.
        transportEndpoints: resolveRgbL1TransportEndpoints(
          config.transportEndpoints ?? savedVss?.transportEndpoints,
          network,
        ),
      };
      config = {
        ...config,
        ...(await resolveRgbL1BfaOptions(
          config.network as "mainnet" | "signet" | "regtest" | "testnet",
        )),
      };
      // Mutually exclusive with the RLN node (which bundles its own rgb-lib):
      // switching to node-less L1 tears down RLN and records the active mode.
      await Promise.resolve(protocolManager.disconnect?.("RGB_LN")).catch(() => {});
      // The maker REST client singleton is not owned by the adapter — routes.ts
      // initializes it directly on an MV3 wake, and the lazy RGB_LN adapter
      // no-ops its disconnect when its chunk was never loaded. That disconnect
      // is swallowed above, so a rejected (or skipped) teardown would leave a
      // live maker bound to the RLN session we are leaving; `ensureMakerClient`
      // only re-checks storage when the manager is *un*initialized, so it would
      // keep serving that maker to an RGB-L1 wallet. Reset it unconditionally,
      // before RGB_L1 becomes the active mode.
      resetRgbClientForReconnect();
      await chrome.storage.local.set({ [STORAGE_KEYS.RGB_MODE]: "l1" });
      log.info("[Background] RGB_L1 config —", sanitizeForLog(config));
    }

    if (protocol === "BARK") {
      // bark (wasm): derives its own keys from the phrase in-process, so the
      // mnemonic is injected here and never persisted. Signet-only for now —
      // sanitizeAccountNetwork folds any other value onto it, and the config
      // below must agree or the wallet would open against another server.
      const mnemonic = (config.mnemonic as string | undefined) ?? (await getMnemonic?.()) ?? null;
      if (!mnemonic) {
        throw new Error("Mnemonic is required for a bark connection");
      }
      const network = sanitizeAccountNetwork("BARK", config.network) as "signet" | "mainnet";
      const arkServerUrl = String(config.arkServerUrl || BARK_SERVER_URLS[network]);
      const esploraUrl = String(config.esploraUrl || BARK_ESPLORA_URLS[network]);
      for (const endpoint of [arkServerUrl, esploraUrl]) {
        if (!(await hasOriginPermission(endpoint))) {
          throw new Error(`Missing host permission for ${endpoint}`);
        }
      }
      config = {
        ...config,
        mnemonic,
        network,
        arkServerUrl,
        esploraUrl,
        // Wallet.open does not check the mnemonic against the stored database,
        // so the name has to pin the network at least.
        dbName: `bark-${network}`,
      };
      log.info("[Background] BARK config —", sanitizeForLog(config));
    }

    if (protocol === "LIQUID") {
      // Liquid (lwk WASM): keys derive from the mnemonic in-process, so inject it
      // here rather than persisting it. lwk syncs against an Esplora endpoint —
      // gate https endpoints behind a host permission like the RGB node.
      const mnemonic = (config.mnemonic as string | undefined) ?? (await getMnemonic?.()) ?? null;
      if (!mnemonic) {
        throw new Error("Mnemonic is required for Liquid connection");
      }
      const network = String(config.network || DEFAULT_LIQUID_NETWORK);
      // Resolve the sync target: an explicit endpoint from the caller (with its
      // own waterfalls flag), else the quick-sync default. `waterfalls` is a
      // non-secret flag so it rides `...safeConfig` into persistence and is read
      // back by both auto-connect paths (unlock + account restore).
      const { esploraUrl, waterfalls } = resolveLiquidSync(network as "mainnet" | "testnet", {
        esploraUrl: config.esploraUrl as string | undefined,
        waterfalls: config.waterfalls as boolean | undefined,
      });
      if (/^https?:\/\//i.test(esploraUrl) && !(await hasOriginPermission(esploraUrl))) {
        throw new Error(`Missing host permission for ${esploraUrl}`);
      }
      // Start a generation-scoped warning session. A later reconnect/disconnect
      // invalidates this callback, preventing obsolete adapters from recreating
      // stale warning state.
      const onWarning = await beginLiquidSyncWarningSession();
      const allowDefaultEsploraFallback = waterfalls && config.allowDefaultEsploraFallback === true;
      config = {
        ...config,
        mnemonic,
        network,
        esploraUrl,
        waterfalls,
        allowDefaultEsploraFallback,
        onWarning,
      };
      log.info("[Background] LIQUID config —", sanitizeForLog(config));
    }

    log.info(`[Background] Calling protocolManager.connect(${protocol})...`);
    const t0 = Date.now();
    try {
      if (protocol === "RGB_LN" && (config as unknown as RgbConfig).transport !== "nwc") {
        await connectRgbLnHttp(protocolManager, config as unknown as RgbConfig, {
          compatibilityAlreadyChecked: rgbLnCompatibilityChecked,
        });
      } else {
        await protocolManager.connect(protocol, config as unknown as ProtocolConfig);
      }
    } catch (err) {
      // This rgb-lib-wasm can't read the stored RGB-L1 wallet: keep the data aside
      // and retry once with a new wallet, which then pauses until the user decides.
      if (protocol === "RGB_L1" && isRgbPersistenceError(err)) {
        await Promise.resolve(protocolManager.disconnect?.("RGB_L1")).catch(() => {});
        await keepUnreadableRgbL1Store(String(config.network ?? DEFAULT_RGB_L1_NETWORK));
        await protocolManager.connect(protocol, config as unknown as ProtocolConfig);
      } else {
        throw err;
      }
    }
    if (protocol === "RGB_LN") rgbLnRuntimeConnected = true;
    log.info(`[Background] protocolManager.connect(${protocol}) completed in ${Date.now() - t0}ms`);

    // RGB is stateful, so the node-less L1 wallet auto-backs-up its state to VSS
    // after every settled transfer. Configure that here (on by default) — the
    // signing key is derived from the in-process mnemonic and never persisted.
    let vssStoreId: string | null = null;
    if (protocol === "RGB_L1") {
      vssStoreId = await configureRgbL1VssBackup({
        protocolManager,
        mnemonic: config.mnemonic as string,
        network: String(config.network ?? DEFAULT_RGB_L1_NETWORK),
        vssEnabled: config.vssEnabled as boolean | undefined,
        vssServerUrl: config.vssServerUrl as string | undefined,
      });
      // NB: no silent auto-restore here. RGB-L1 backup restore is consent-first
      // — the onboarding RgbCloudRestoreStep (and Settings → RGB backup) are the
      // only restore paths, so an empty local wallet is never overwritten from
      // the cloud without the user asking for it.
    }

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const protocols = sanitizeStoredProtocolConfigs(
      stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
      { preserveLegacyRgbCredentials: protocol !== "RGB_LN" },
    );
    // Strip secrets before the config is merged into the plaintext
    // `protocols.*` blob: the mnemonic is held in memory, the node JWT and the
    // NWC connection string are persisted encrypted-at-rest (see below).
    const {
      mnemonic: _mnemonic,
      nwcUri: _nwcUri,
      jwt: _jwt,
      apiKey: _apiKey,
      onWarning: _onWarning,
      ...safeConfig
    } = config as Record<string, unknown> & {
      mnemonic?: unknown;
      nwcUri?: unknown;
      jwt?: unknown;
      apiKey?: unknown;
      onWarning?: unknown;
    };
    const accountProtocol = fromEngineProtocol(protocol) as
      "RGB" | "RGB_L1" | "SPARK" | "ARKADE" | "BARK" | "LIQUID";
    const protocolKey = (protocol === "RGB_L1" ? "rgbL1" : accountProtocol.toLowerCase()) as
      "rgb" | "rgbL1" | "spark" | "arkade" | "bark" | "liquid";
    const nextStorage: Record<string, unknown> = {};
    if (protocol === "ARKADE") {
      // Read lifecycle settings from the merged config (prefers any inline
      // fields on safeConfig, falls back to previously-persisted
      // protocols.arkade for migration from the pre-dedicated-keys era).
      const lifecycleSettings = getArkadeLifecycleSettings({
        protocolConfig: {
          ...protocols.arkade,
          ...safeConfig,
        },
      });
      // Strip lifecycle fields from safeConfig before merging into
      // protocols.arkade — dedicated STORAGE_KEYS.ARKADE_* are the single
      // source of truth now; writing them to both places caused drift risk.
      const safeConfigNoLifecycle = { ...(safeConfig as Record<string, unknown>) };
      delete safeConfigNoLifecycle.delegatorUrl;
      delete safeConfigNoLifecycle.delegationEnabled;
      delete safeConfigNoLifecycle.vtxoThresholdSeconds;
      protocols.arkade = {
        ...protocols.arkade,
        ...safeConfigNoLifecycle,
        network: sanitizeAccountNetwork("ARKADE", safeConfig.network),
        connected: true,
        enabled: true,
      };
      // Migration: purge any previously-persisted lifecycle copies.
      delete protocols.arkade.delegatorUrl;
      delete protocols.arkade.delegationEnabled;
      delete protocols.arkade.vtxoThresholdSeconds;
      Object.assign(nextStorage, buildArkadeLifecycleStoragePatch(lifecycleSettings));
    } else {
      (protocols as Record<string, Record<string, unknown>>)[protocolKey] = {
        ...protocols[protocolKey],
        ...safeConfig,
        network: sanitizeAccountNetwork(accountProtocol, safeConfig.network),
        connected: true,
        ...(protocolKey === "spark" ? { enabled: true } : {}),
      };
    }

    // RGB-L1: record the VSS backup state (non-secret) so the settings UI can
    // reflect it and auto-reconnect can honor the enabled flag. Default enabled.
    if (protocol === "RGB_L1") {
      protocols.rgbL1 = {
        ...protocols.rgbL1,
        connected: true,
        vssEnabled: (config.vssEnabled as boolean | undefined) ?? true,
        ...(config.vssServerUrl ? { vssServerUrl: String(config.vssServerUrl) } : {}),
        ...(vssStoreId ? { vssStoreId } : {}),
      };
    }

    // RGB: normalize the persisted transport echo and drop the other
    // transport's stale fields so the blob can't disagree with
    // SAVED_RGB_TRANSPORT (the authoritative key).
    if (protocol === "RGB_LN") {
      const rgbTransport = config.transport === "nwc" ? "nwc" : "http";
      protocols.rgb.transport = rgbTransport;
      // Node credentials are encrypted under dedicated storage keys. Purge any
      // legacy plaintext copies regardless of the active transport.
      clearRgbPlaintextCredentials(protocols.rgb);
      if (rgbTransport === "nwc") {
        delete protocols.rgb.nodeUrl;
      }
    }

    // RGB backings are mutually exclusive — clear the other's persisted
    // `connected` flag so restore + UI never show both the RLN node and the
    // node-less L1 wallet at once.
    if (protocol === "RGB_L1" && protocols.rgb) protocols.rgb.connected = false;
    if (protocol === "RGB_LN" && protocols.rgbL1) protocols.rgbL1.connected = false;

    if (protocol === "RGB_LN") {
      const transport = config.transport === "nwc" ? "nwc" : "http";
      const persistencePatch: Record<string, unknown> = {
        [STORAGE_KEYS.PROTOCOLS]: protocols,
        [STORAGE_KEYS.RGB_MODE]: "rln",
        [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: transport,
      };
      const obsoleteKeys: string[] = [STORAGE_KEYS.SAVED_JWT];

      if (config.makerUrlExplicit === true && config.makerUrl) {
        persistencePatch[STORAGE_KEYS.SAVED_MAKER_URL] = config.makerUrl;
      } else {
        obsoleteKeys.push(STORAGE_KEYS.SAVED_MAKER_URL);
      }

      if (transport === "nwc") {
        if (rgbPreparedCredential) {
          persistencePatch[STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED] =
            rgbPreparedCredential.encryptedJson;
          persistencePatch[STORAGE_KEYS.SAVED_NWC_URI_SALT] = rgbPreparedCredential.salt;
        }
        obsoleteKeys.push(
          STORAGE_KEYS.SAVED_NODE_URL,
          STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
          STORAGE_KEYS.SAVED_JWT_SALT,
          STORAGE_KEYS.SAVED_JWT_NODE_URL,
        );
      } else {
        persistencePatch[STORAGE_KEYS.SAVED_NODE_URL] = config.nodeUrl;
        if (rgbPreparedCredential && !rgbLnShouldClearHttpCredential) {
          persistencePatch[STORAGE_KEYS.SAVED_JWT_ENCRYPTED] = rgbPreparedCredential.encryptedJson;
          persistencePatch[STORAGE_KEYS.SAVED_JWT_SALT] = rgbPreparedCredential.salt;
          persistencePatch[STORAGE_KEYS.SAVED_JWT_NODE_URL] = config.nodeUrl;
        } else {
          obsoleteKeys.push(
            STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
            STORAGE_KEYS.SAVED_JWT_SALT,
            STORAGE_KEYS.SAVED_JWT_NODE_URL,
          );
        }
        obsoleteKeys.push(STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED, STORAGE_KEYS.SAVED_NWC_URI_SALT);
      }

      // Coherent visible state first, then readback verification, then one
      // bounded cleanup of keys that cannot be deleted by storage.set().
      await chrome.storage.local.set(persistencePatch);
      const credential =
        transport === "nwc"
          ? nonEmptyString(config.nwcUri)
          : nonEmptyString(config.jwt) || nonEmptyString(config.apiKey);
      if (credential) {
        const verified =
          transport === "nwc"
            ? await loadDecryptedNwcUri(config.mnemonic as string)
            : await loadDecryptedJwtForNode(config.mnemonic as string, String(config.nodeUrl));
        if (verified !== credential) {
          throw new Error(
            transport === "nwc"
              ? "RGB NWC credential verification failed"
              : "RGB node credential verification failed",
          );
        }
      }
      await chrome.storage.local.remove([...new Set(obsoleteKeys)]);
    } else {
      await chrome.storage.local.set({ [STORAGE_KEYS.PROTOCOLS]: protocols, ...nextStorage });
    }

    if (protocol === "LIQUID") {
      onLiquidConfiguredChange?.(true);
    }

    if (protocol === "RGB_LN") {
      onRgbConfiguredChange?.(true);
    }

    if (!protocolManager.getActiveProtocol()) {
      await protocolManager.setActiveProtocol(protocol);
      await saveActiveProtocol(protocol);
    }

    log.info(`[Background] Successfully connected to ${protocol} node`);

    return {
      success: true,
      message: `Connected to ${protocol} node. Swaps ${config.makerUrl ? "enabled" : "disabled (maker unavailable)"}.`,
      protocol,
    };
  } catch (error: unknown) {
    if (protocol === "RGB_LN" && rgbMutationStarted && rgbTransactionSnapshot && rgbMnemonic) {
      await restoreRgbStorage(rgbTransactionSnapshot);
      await restorePriorRgbRuntime({
        protocolManager,
        snapshot: rgbTransactionSnapshot,
        mnemonic: rgbMnemonic,
      });
    } else if (protocol === "RGB_LN" && rgbLnRuntimeConnected) {
      await Promise.resolve(protocolManager.disconnect?.("RGB_LN")).catch(() => {});
      resetRgbClientForReconnect();
    }
    log.error(`[Background] Failed to connect to ${protocol}:`, error);
    throw new Error(
      `Connection failed: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
}

export function connectProtocolWithStorage(params: {
  protocolManager: ProtocolManager;
  protocol: ProtocolType;
  config: Record<string, unknown>;
  defaultMakerUrl: string;
  getMnemonic?: () => Promise<string | null>;
  onRgbConfiguredChange?: (configured: boolean) => void;
  onLiquidConfiguredChange?: (configured: boolean) => void;
}): Promise<{ success: boolean; message: string; protocol: ProtocolType }> {
  if (params.protocol === "RGB_LN" || params.protocol === "RGB_L1") {
    return enqueueRgbLifecycleOperation(() => connectProtocolWithStorageInternal(params));
  }
  if (params.protocol === "LIQUID") {
    return enqueueLiquidConnectionOperation(() => connectProtocolWithStorageInternal(params));
  }
  return connectProtocolWithStorageInternal(params);
}

async function disconnectProtocolWithStorageInternal(params: {
  protocolManager: ProtocolManager;
  protocol: ProtocolType;
  onRgbConfiguredChange?: (configured: boolean) => void;
  onLiquidConfiguredChange?: (configured: boolean) => void;
}): Promise<{ success: boolean; message: string }> {
  const { protocolManager, protocol, onRgbConfiguredChange, onLiquidConfiguredChange } = params;

  try {
    log.info(`[Background] Disconnecting from ${protocol}...`);

    if (protocol === "LIQUID") {
      await invalidateLiquidSyncWarningSession();
    }
    try {
      await protocolManager.disconnect(protocol);
    } finally {
      // The maker REST client singleton is not owned by the adapter — routes.ts
      // initializes it directly on an MV3 wake, and the lazy RGB_LN adapter
      // no-ops its disconnect when its chunk was never loaded. A live maker
      // bypasses `ensureMakerClient`'s storage guard entirely (that guard only
      // covers the rehydrate-from-storage branch), so it would keep serving this
      // node after the disconnected config is persisted below. Reset it in
      // `finally` so a rejecting disconnect — which aborts before that write —
      // also cannot leave a maker bound to the session being closed.
      if (protocol === "RGB_LN") resetRgbClientForReconnect();
    }

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const protocols = sanitizeStoredProtocolConfigs(
      stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
      { preserveLegacyRgbCredentials: true },
    );
    const protocolKey = (
      protocol === "RGB_L1" ? "rgbL1" : fromEngineProtocol(protocol).toLowerCase()
    ) as "rgb" | "rgbL1" | "spark" | "arkade" | "bark" | "liquid";
    if (protocols[protocolKey]) {
      if (protocol === "RGB_LN") {
        protocols[protocolKey].connected = false;
        delete protocols[protocolKey].nodeUrl;
        delete protocols[protocolKey].jwt;
        delete protocols[protocolKey].apiKey;
        delete protocols[protocolKey].transport;
        delete protocols[protocolKey].nwcUri;
      } else {
        protocols[protocolKey].connected = false;
      }
      // Spark connects on every unlock unless turned off here. Arkade does not
      // turn off: its VTXOs and swap lockups need an unlocked session to be
      // renewed or refunded, so this disconnect lasts until the next unlock.
      if (protocolKey === "spark") {
        protocols[protocolKey].enabled = false;
      }
    }

    await chrome.storage.local.set({ [STORAGE_KEYS.PROTOCOLS]: protocols });

    if (protocol === "LIQUID") {
      onLiquidConfiguredChange?.(false);
    }

    if (protocol === "BARK") {
      // Nothing left to maintain, and the alarm's own guard would otherwise
      // wake the worker every 15 minutes to find no client.
      stopBarkLifecycleAlarm();
    }

    if (protocol === "RGB_LN") {
      await chrome.storage.local.set({ [STORAGE_KEYS.SAVED_NODE_URL]: "" });
      await chrome.storage.local.remove(STORAGE_KEYS.SAVED_RGB_TRANSPORT);
      await clearEncryptedJwt();
      await clearEncryptedNwcUri();
      onRgbConfiguredChange?.(false);
    }

    log.info(`[Background] Successfully disconnected from ${protocol}`);

    return {
      success: true,
      message: `Disconnected from ${protocol}`,
    };
  } catch (error: unknown) {
    log.error(`[Background] Failed to disconnect from ${protocol}:`, error);
    throw error;
  }
}

export function disconnectProtocolWithStorage(params: {
  protocolManager: ProtocolManager;
  protocol: ProtocolType;
  onRgbConfiguredChange?: (configured: boolean) => void;
  onLiquidConfiguredChange?: (configured: boolean) => void;
}): Promise<{ success: boolean; message: string }> {
  if (params.protocol === "RGB_LN" || params.protocol === "RGB_L1") {
    return enqueueRgbLifecycleOperation(() => disconnectProtocolWithStorageInternal(params));
  }
  if (params.protocol === "LIQUID") {
    return enqueueLiquidConnectionOperation(() => disconnectProtocolWithStorageInternal(params));
  }
  return disconnectProtocolWithStorageInternal(params);
}

async function clearRgbConfigWithStorageInternal(params: {
  protocolManager: ProtocolManager;
  onRgbConfiguredChange?: (configured: boolean) => void;
}): Promise<{ success: true; activeProtocol: ProtocolType | null }> {
  const { protocolManager, onRgbConfiguredChange } = params;

  try {
    await protocolManager
      .disconnect("RGB_LN")
      .catch((err: unknown) =>
        log.warn("[ProtocolStorage] Disconnect:", (err as Error)?.message ?? err),
      );
    // The maker REST client singleton lives outside the adapter, so a rejected
    // disconnect (or an adapter that never owned it) would leave a stale maker
    // bound to the config being cleared. Reset it unconditionally.
    resetRgbClientForReconnect();

    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.PROTOCOLS,
      STORAGE_KEYS.ACTIVE_PROTOCOL,
      STORAGE_KEYS.ACTIVE_NETWORK,
    ]);

    const protocols = sanitizeStoredProtocolConfigs(
      stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
    );
    protocols.rgb.connected = false;
    delete protocols.rgb.nodeUrl;
    delete protocols.rgb.jwt;
    delete protocols.rgb.apiKey;
    delete protocols.rgb.transport;
    delete protocols.rgb.nwcUri;
    delete protocols.rgb.makerUrl;
    delete protocols.rgb.makerUrlExplicit;

    const sparkConnected = (() => {
      try {
        return protocolManager.getAdapter("SPARK").isConnected();
      } catch {
        return false;
      }
    })();
    const arkadeConnected = (() => {
      try {
        return protocolManager.getAdapter("ARKADE").isConnected();
      } catch {
        return false;
      }
    })();
    const nextActive: ProtocolType | null = sparkConnected
      ? "SPARK"
      : arkadeConnected
        ? "ARKADE"
        : null;

    await Promise.all([
      clearEncryptedJwt(),
      clearEncryptedNwcUri(),
      migrateConnectionHistory().catch(() =>
        log.warn("[Background] Connection history cleanup failed"),
      ),
    ]);
    await chrome.storage.local.remove([
      STORAGE_KEYS.SAVED_RGB_TRANSPORT,
      STORAGE_KEYS.SAVED_MAKER_URL,
    ]);

    const nextStorage: Record<string, unknown> = {
      protocols,
      [STORAGE_KEYS.SAVED_NODE_URL]: "",
    };

    if (isRgbProtocolValue(stored[STORAGE_KEYS.ACTIVE_PROTOCOL])) {
      if (protocolManager.getActiveProtocol() !== nextActive) invalidateDappWalletAuthority();
      if (nextActive) {
        await protocolManager.setActiveProtocol(nextActive);
        await saveActiveProtocol(nextActive);
        nextStorage[STORAGE_KEYS.ACTIVE_PROTOCOL] = nextActive;
      } else {
        await chrome.storage.local.remove(STORAGE_KEYS.ACTIVE_PROTOCOL);
      }
    }

    if (isRgbProtocolValue(stored[STORAGE_KEYS.ACTIVE_NETWORK])) {
      if (nextActive) {
        nextStorage[STORAGE_KEYS.ACTIVE_NETWORK] = nextActive;
      } else {
        await chrome.storage.local.remove(STORAGE_KEYS.ACTIVE_NETWORK);
      }
    }

    await chrome.storage.local.set(nextStorage);
    onRgbConfiguredChange?.(false);

    return {
      success: true,
      activeProtocol: nextActive ?? protocolManager.getActiveProtocol() ?? null,
    };
  } catch (error: unknown) {
    log.error("[Background] Failed to clear RGB config:", error);
    throw new Error(error instanceof Error ? error.message : "Failed to clear RGB config", {
      cause: error,
    });
  }
}

export function clearRgbConfigWithStorage(params: {
  protocolManager: ProtocolManager;
  onRgbConfiguredChange?: (configured: boolean) => void;
}): Promise<{ success: true; activeProtocol: ProtocolType | null }> {
  return enqueueRgbLifecycleOperation(() => clearRgbConfigWithStorageInternal(params));
}

/** The accounts whose network can be changed in place, keeping the rest of their config. */
const NETWORK_UPDATABLE_PROTOCOLS = ["RGB_LN", "SPARK", "ARKADE"] as const;
export type NetworkUpdatableProtocol = (typeof NETWORK_UPDATABLE_PROTOCOLS)[number];

async function updateProtocolNetworkWithStorageInternal(params: {
  protocolManager: ProtocolManager;
  protocol: NetworkUpdatableProtocol;
  network: WalletAccountNetwork;
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
  defaultMakerUrl: string;
  defaultArkadeServerUrl: string;
}): Promise<{ success: true }> {
  const {
    protocolManager,
    protocol,
    network,
    walletMnemonic,
    getSessionMnemonic,
    defaultArkadeServerUrl,
  } = params;

  // Liquid, RGB-L1 and bark carry endpoints that depend on the network, and
  // reconnect with a full config from their own settings. Refuse them here
  // rather than let an unhandled account fall into another account's
  // reconnect branch.
  if (!NETWORK_UPDATABLE_PROTOCOLS.includes(protocol)) {
    throw new Error(
      `The ${String(protocol)} account changes network from its own settings, not through UPDATE_PROTOCOL_NETWORK`,
    );
  }

  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.PROTOCOLS,
    STORAGE_KEYS.SAVED_NODE_URL,
    STORAGE_KEYS.SAVED_MAKER_URL,
    STORAGE_KEYS.SAVED_RGB_TRANSPORT,
    STORAGE_KEYS.ARKADE_SERVER_URL,
    STORAGE_KEYS.ARKADE_DELEGATOR_URL,
    STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
    STORAGE_KEYS.ARKADE_VTXO_THRESHOLD,
  ]);

  const rawProtocols = stored[STORAGE_KEYS.PROTOCOLS] as
    Record<string, Record<string, unknown>> | undefined;
  const rawRgb = getRawRgbConfig(rawProtocols);
  const protocols = sanitizeStoredProtocolConfigs(rawProtocols, {
    preserveLegacyRgbCredentials: true,
  });
  const protocolKey = fromEngineProtocol(protocol).toLowerCase() as "rgb" | "spark" | "arkade";
  const nextNetwork = sanitizeAccountNetwork(
    fromEngineProtocol(protocol) as "RGB" | "SPARK" | "ARKADE",
    network,
  );
  const networkChangedAt = Date.now();

  protocols[protocolKey] = {
    ...protocols[protocolKey],
    network: nextNetwork,
    networkChangedAt,
  };

  const nextStorage: Record<string, unknown> = {
    [STORAGE_KEYS.PROTOCOLS]: protocols,
  };

  if (protocol === "ARKADE") {
    const nextArkServerUrl = resolveArkadeServerUrl(
      nextNetwork as "mainnet" | "signet",
      (stored[STORAGE_KEYS.ARKADE_SERVER_URL] as string | undefined) ||
        (protocols.arkade.arkServerUrl as string | undefined) ||
        DEFAULT_ARKADE_SERVER_URL,
    );

    protocols.arkade = {
      ...protocols.arkade,
      arkServerUrl: nextArkServerUrl,
    };
    nextStorage[STORAGE_KEYS.ARKADE_SERVER_URL] = nextArkServerUrl;
  }

  const adapter = protocolManager.getAdapter(protocol);
  const adapterConnected = adapter.isConnected();

  let rgbTransport: "http" | "nwc" = "http";
  let rgbMnemonic: string | null = null;
  let rgbCredential = "";
  let rgbNodeUrl = "";

  if (protocol === "RGB_LN") {
    rgbTransport =
      (stored[STORAGE_KEYS.SAVED_RGB_TRANSPORT] as string | undefined) === "nwc" ? "nwc" : "http";
    rgbMnemonic = walletMnemonic ?? (await getSessionMnemonic());

    if (!rgbMnemonic && adapterConnected) {
      throw new Error("Wallet is locked");
    }

    if (rgbMnemonic) {
      rgbNodeUrl =
        (stored[STORAGE_KEYS.SAVED_NODE_URL] as string | undefined) ||
        (protocols.rgb.nodeUrl as string | undefined) ||
        "";
      const encryptedCredential =
        rgbTransport === "nwc"
          ? await loadDecryptedNwcUri(rgbMnemonic)
          : rgbNodeUrl
            ? await loadDecryptedJwtForNode(rgbMnemonic, rgbNodeUrl)
            : "";
      const legacyNodeUrl = normalizeNodeUrl(rawRgb.nodeUrl ?? stored[STORAGE_KEYS.SAVED_NODE_URL]);
      const legacyCredential =
        rgbTransport === "nwc"
          ? nonEmptyString(rawRgb.nwcUri)
          : legacyNodeUrl === normalizeNodeUrl(rgbNodeUrl)
            ? nonEmptyString(rawRgb.jwt) || nonEmptyString(rawRgb.apiKey)
            : "";
      rgbCredential = encryptedCredential || legacyCredential;

      if (rgbCredential) {
        await saveAndVerifyRgbCredential({
          transport: rgbTransport,
          credential: rgbCredential,
          mnemonic: rgbMnemonic,
          nodeUrl: rgbTransport === "http" ? rgbNodeUrl : undefined,
        });
        clearRgbPlaintextCredentials(protocols.rgb);
      }
    }
  }

  await chrome.storage.local.set(nextStorage);

  if (!adapterConnected) {
    return { success: true };
  }

  if (protocol === "RGB_LN") {
    const savedMakerUrl = stored[STORAGE_KEYS.SAVED_MAKER_URL] as string | undefined;
    const makerUrlExplicit = Boolean(savedMakerUrl || protocols.rgb.makerUrlExplicit === true);
    const makerUrl = makerUrlExplicit
      ? savedMakerUrl || (protocols.rgb.makerUrl as string | undefined) || ""
      : "";

    if (rgbTransport === "nwc") {
      if (!rgbCredential) {
        throw new Error("RGB NWC connection string unavailable");
      }
      await protocolManager
        .disconnect("RGB_LN")
        .catch((err: unknown) =>
          log.warn("[ProtocolStorage] Disconnect:", (err as Error)?.message ?? err),
        );
      resetRgbClientForReconnect();
      await protocolManager.connect(
        "RGB_LN",
        withRlnPrivilegedOps({
          protocol: "RGB_LN",
          network: nextNetwork,
          mnemonic: rgbMnemonic ?? undefined,
          makerUrl,
          transport: "nwc",
          nwcUri: rgbCredential,
        } satisfies RgbConfig),
      );
      return { success: true };
    }

    const nodeUrl = rgbNodeUrl;
    if (!nodeUrl) return { success: true };

    await protocolManager
      .disconnect("RGB_LN")
      .catch((err: unknown) =>
        log.warn("[ProtocolStorage] Disconnect:", (err as Error)?.message ?? err),
      );
    await connectRgbLnHttp(
      protocolManager,
      {
        protocol: "RGB_LN",
        network: nextNetwork,
        mnemonic: rgbMnemonic ?? undefined,
        makerUrl,
        makerUrlExplicit,
        nodeUrl,
        jwt: rgbCredential || undefined,
      } satisfies RgbConfig,
      { compatibilityAlreadyChecked: !makerUrlExplicit },
    );
    return { success: true };
  }

  const mnemonic = walletMnemonic ?? (await getSessionMnemonic());
  if (!mnemonic) {
    throw new Error("Wallet is locked");
  }

  await protocolManager
    .disconnect(protocol)
    .catch((err: unknown) =>
      log.warn("[ProtocolStorage] Disconnect:", (err as Error)?.message ?? err),
    );

  if (protocol === "SPARK") {
    await protocolManager.connect("SPARK", {
      protocol: "SPARK",
      mnemonic,
      network: nextNetwork,
    } satisfies SparkConfig);
    return { success: true };
  }

  if (protocol === "ARKADE") {
    const arkServerUrl = resolveArkadeServerUrl(
      nextNetwork as "mainnet" | "signet",
      (stored[STORAGE_KEYS.ARKADE_SERVER_URL] as string | undefined) ||
        (protocols.arkade.arkServerUrl as string | undefined) ||
        defaultArkadeServerUrl,
    );

    const lifecycleSettings = getArkadeLifecycleSettings({
      stored,
      protocolConfig: protocols.arkade,
    });

    const arkadeConfig = {
      protocol: "ARKADE",
      mnemonic,
      network: nextNetwork as ArkadeConfig["network"],
      arkServerUrl,
      walletMode: sanitizeArkadeWalletMode(protocols.arkade.walletMode),
      delegatorUrl: lifecycleSettings.delegatorUrl,
      delegationEnabled: lifecycleSettings.delegationEnabled,
      vtxoThresholdSeconds: lifecycleSettings.vtxoThresholdSeconds,
    } satisfies ArkadeConnectConfig;

    await protocolManager.connect("ARKADE", arkadeConfig);
    return { success: true };
  }

  // Unreachable: the guard above admits only the three accounts handled here.
  throw new Error(`No network update path for ${String(protocol)}`);
}

export function updateProtocolNetworkWithStorage(params: {
  protocolManager: ProtocolManager;
  protocol: NetworkUpdatableProtocol;
  network: WalletAccountNetwork;
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
  defaultMakerUrl: string;
  defaultArkadeServerUrl: string;
}): Promise<{ success: true }> {
  if (params.protocol === "RGB_LN") {
    return enqueueRgbLifecycleOperation(() => updateProtocolNetworkWithStorageInternal(params));
  }
  return updateProtocolNetworkWithStorageInternal(params);
}

export async function updateArkadeLifecycleSettingsWithStorage(params: {
  protocolManager: ProtocolManager;
  delegationEnabled: boolean;
  delegatorUrl: string;
  vtxoThresholdSeconds: number;
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
  onArkadeConnected?: () => void;
}): Promise<{ success: true; reconnected: boolean }> {
  const {
    protocolManager,
    delegationEnabled,
    delegatorUrl,
    vtxoThresholdSeconds,
    walletMnemonic,
    getSessionMnemonic,
    onArkadeConnected,
  } = params;

  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.PROTOCOLS,
    STORAGE_KEYS.ARKADE_SERVER_URL,
    STORAGE_KEYS.ARKADE_DELEGATOR_URL,
    STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
    STORAGE_KEYS.ARKADE_VTXO_THRESHOLD,
  ]);
  const protocols = sanitizeStoredProtocolConfigs(
    stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
    { preserveLegacyRgbCredentials: true },
  );

  // Previous settings — used to decide whether a reconnect is actually needed.
  // Reads from dedicated STORAGE_KEYS first and falls back to protocols.arkade
  // for migration from the earlier dual-storage scheme.
  const previousSettings = getArkadeLifecycleSettings({
    stored,
    protocolConfig: protocols.arkade,
  });

  // Incoming (sanitized) settings from the caller.
  const lifecycleSettings = getArkadeLifecycleSettings({
    stored: {
      [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: delegatorUrl,
      [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: delegationEnabled,
      [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: vtxoThresholdSeconds,
    },
  });

  const settingsUnchanged =
    previousSettings.delegatorUrl === lifecycleSettings.delegatorUrl &&
    previousSettings.delegationEnabled === lifecycleSettings.delegationEnabled &&
    previousSettings.vtxoThresholdSeconds === lifecycleSettings.vtxoThresholdSeconds;

  // Migration: drop any stale lifecycle fields from protocols.arkade. Dedicated
  // STORAGE_KEYS.ARKADE_* are the single source of truth going forward.
  delete protocols.arkade.delegatorUrl;
  delete protocols.arkade.delegationEnabled;
  delete protocols.arkade.vtxoThresholdSeconds;

  // Always persist (even on no-op) so a previously-corrupt value gets
  // normalized through the sanitizer.
  await chrome.storage.local.set({
    [STORAGE_KEYS.PROTOCOLS]: protocols,
    ...buildArkadeLifecycleStoragePatch(lifecycleSettings),
  });

  const arkadeAdapter = protocolManager.getAdapter("ARKADE");
  if (!arkadeAdapter.isConnected()) {
    return { success: true, reconnected: false };
  }

  // Skip the disconnect+reconnect flicker when the user hit Save with no
  // material change.
  if (settingsUnchanged) {
    return { success: true, reconnected: false };
  }

  const mnemonic = walletMnemonic ?? (await getSessionMnemonic());
  if (!mnemonic) {
    throw new Error("Arkade settings could not be applied because the wallet is locked");
  }

  const { network, arkServerUrl } = resolveArkadeConnectTarget(
    protocols.arkade.network,
    stored[STORAGE_KEYS.ARKADE_SERVER_URL],
    protocols.arkade.arkServerUrl,
    DEFAULT_ARKADE_SERVER_URL,
  );

  const arkadeConfig = {
    protocol: "ARKADE",
    mnemonic,
    network,
    arkServerUrl,
    walletMode: sanitizeArkadeWalletMode(protocols.arkade.walletMode),
    ...lifecycleSettings,
  } satisfies ArkadeConnectConfig;

  await protocolManager.connect("ARKADE", arkadeConfig);
  onArkadeConnected?.();

  return { success: true, reconnected: true };
}

/**
 * Switch the Arkade receive-address model (static single-key ↔ HD rotating) and
 * reconnect so the change takes effect immediately. Unlike the network/lifecycle
 * paths, this reconnects even when Arkade is currently disconnected (as long as
 * the wallet is unlocked), because enabling HD is exactly what a user does to
 * recover funds held on rotated addresses — they must not have to also be
 * connected first. Persists `protocols.arkade.walletMode` so every later
 * auto-connect (unlock, network change) uses the chosen mode.
 */
export async function updateArkadeWalletModeWithStorage(params: {
  protocolManager: ProtocolManager;
  walletMode: "static" | "hd";
  walletMnemonic: string | null;
  getSessionMnemonic: () => Promise<string | null>;
  onArkadeConnected?: () => void;
}): Promise<{ success: true; reconnected: boolean }> {
  const { protocolManager, walletMode, walletMnemonic, getSessionMnemonic, onArkadeConnected } =
    params;

  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.PROTOCOLS,
    STORAGE_KEYS.ARKADE_SERVER_URL,
    STORAGE_KEYS.ARKADE_DELEGATOR_URL,
    STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
    STORAGE_KEYS.ARKADE_VTXO_THRESHOLD,
  ]);
  const protocols = sanitizeStoredProtocolConfigs(
    stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
    { preserveLegacyRgbCredentials: true },
  );

  const nextMode = sanitizeArkadeWalletMode(walletMode);
  protocols.arkade = { ...protocols.arkade, walletMode: nextMode };
  await chrome.storage.local.set({ [STORAGE_KEYS.PROTOCOLS]: protocols });

  const mnemonic = walletMnemonic ?? (await getSessionMnemonic());
  if (!mnemonic) {
    // Persisted for the next unlock; can't reconnect while locked.
    return { success: true, reconnected: false };
  }

  const { network, arkServerUrl } = resolveArkadeConnectTarget(
    protocols.arkade.network,
    stored[STORAGE_KEYS.ARKADE_SERVER_URL],
    protocols.arkade.arkServerUrl,
    DEFAULT_ARKADE_SERVER_URL,
  );
  const lifecycleSettings = getArkadeLifecycleSettings({
    stored,
    protocolConfig: protocols.arkade,
  });

  await protocolManager
    .disconnect("ARKADE")
    .catch((err: unknown) =>
      log.warn(
        "[ProtocolStorage] Arkade disconnect before mode switch:",
        (err as Error)?.message ?? err,
      ),
    );
  const arkadeConfig = {
    protocol: "ARKADE",
    mnemonic,
    network,
    arkServerUrl,
    walletMode: nextMode,
    ...lifecycleSettings,
  } satisfies ArkadeConnectConfig;

  await protocolManager.connect("ARKADE", arkadeConfig);
  onArkadeConnected?.();

  return { success: true, reconnected: true };
}
