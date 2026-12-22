import {
  cancelWalletInstantOffer,
  listWalletInstantOffers,
  type InstantOfferAdapter,
} from "./rgb-instant-offers";
import {
  assertArkadeSwapEnvironment,
  assertFlashnetEnvironment,
  assertMakerAccountEnvironment,
  assertRfqEnvironment,
  getSwapAccountEnvironments,
} from "./swap-environments";
import { createTrackedRgbInvoice, listRgbRequests, updateRgbRequest } from "./rgb-requests";
import { readRgbTxConfirmations } from "./rgb-receive-confirmations";
import { disconnectWebAppSessions } from "./rgb-dapp-events";
import { cancelConfirmationsForOrigin } from "./confirmations";
import { enqueueRgbLifecycleOperation } from "./rgb-lifecycle-queue";
import { cancelPendingRgbSend } from "./rgb-cancel-send";
import { startRgbPendingSendsAlarm } from "./rgb-pending-sends";
import type {
  ProtocolType,
  InvoiceRequest,
  PaymentRequest,
  Quote,
  QuoteRequest,
} from "@/protocols/types/base";
import { CapabilityError, ConfigurationError, ValidationError } from "@/protocols/types/base";
import { rgbNodeBackupTarget } from "@/lib/runtime/rgb-node-backup-target";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";
import { getSessionMnemonic } from "@/background/session";
import { createWalletReverseSwap } from "@/background/maker-v2-reverse-create";
import { activeNostrPubkey } from "@/background/nostr-messages";
import {
  assertChainAssetLockBound,
  assertLockupWithinBound,
  assertSwapNetworkCurrent,
  createMakerV2ChainSwap,
  createMakerV2SubmarineSwap,
  getMakerV2Client,
  getMakerV2State,
  getMakerV2Swap,
  getMakerV2SwapRecord,
  isSubmarineRefundable,
  isAssetSubmarine,
  claimsFromFeeOutput,
  isChainAssetClaim,
  isChainAssetLock,
  sdkClaimsFromFeeOutput,
  isLiquidAssetReverse,
  isMakerV2Configured,
  listMakerV2Pairs,
  listMakerV2Swaps,
  assertMakerV2SwapPaysInvoice,
  markMakerV2SwapFunded,
  postMakerV2RgbLock,
  assertMakerTakesSwapRgbLock,
  reserveMakerV2Funding,
  recordChain,
  recordClaimChain,
  recordNetwork,
  recoverMakerV2Swaps,
  saveMakerV2Config,
  updateMakerV2Swap,
  USDT_RGB_CONTRACTS,
  type ReversePaymentProtocol,
  type ReverseSwapTarget,
} from "@/background/maker-v2";
import {
  assertAssetLockupWithinBound,
  isChainSwapRoute,
  L_USDT_ASSETS,
  LIQUID_PSET_UNSUPPORTED,
  RGB_FUNDING_UNSUPPORTED,
  RGB_SUBMARINE_MAX_HTLC_SAT,
} from "@/background/maker-v2-assets";
import {
  assertLiquidFeeReserve,
  ensureMakerV2WatchAlarm,
  makerV2AssetCapabilities,
  makerV2SettleDeps,
  makerV2TipForListing,
  refreshMakerV2SwapStatuses,
  reconcileRestoredFundings,
  previewMakerV2Refund,
  payMakerV2ReverseSwap,
  refundMakerV2Swap,
  claimMakerV2ReverseSwap,
  type ArkadeLightningPayments,
  type ExternalLightningPayments,
  settleAddressFor,
} from "@/background/maker-v2-settle";
import { sparkClientManager } from "@/protocols/spark/client-manager";
import { log } from "@/lib/log";
import { assertPayableBolt11 } from "@/lib/transfers/invoice-decode";
import { prepareSparkSwap, fundSparkSwap, refreshSparkSwap } from "./orchestra-spark";
import * as orchestraClient from "@/protocols/spark/orchestra-client";
import {
  blockWebAppOrigin,
  getBlockedWebAppAttempts,
  getBlockedWebAppOrigins,
  getApprovedWebAppOrigins,
  getOriginPermission,
  revokeWebAppOrigin,
  setSpendingAllowance,
  setOriginMethods,
  clearNostrConsent,
  setNostrConsent,
  setNostrConsentPreset,
  unblockWebAppOrigin,
  type NostrConsent,
  type NostrConsentPreset,
  type OriginPermission,
} from "@/background/permission-store";
import { nwcGetConnections } from "@/protocols/nostr/nwc";
import { clearConnectBackoffs, listConnectBackoffs } from "./connect-rejections";
import {
  type MiddlewareDeps,
  withActiveAdapter,
  withProtocolAdapter,
  withRgbAdapter,
  withResolvedAdapter,
} from "@/background/middleware";
import { setRgbUploadsHeld, updateRgbBackupSync } from "@/background/rgb-backup-state";
import {
  keepRgbCopy,
  recordRgbBackup,
  rgbCopyNetwork,
  summarizeRgbState,
} from "@/background/rgb-backup-copies";
import {
  RgbBackupConflictError,
  backUpRgbL1Now,
  beginRgbL1VssBackupStatus,
  countRgbAssets,
  inspectRgbServerBackup,
  noteChangesBeforeFileExport,
  scheduleRgbL1VssBackup,
} from "@/background/vss";
import { bytesFromWire, bytesToWire } from "@/lib/runtime/bytes-wire";
import {
  noteLiquidTransactionBroadcast,
  refreshRgbLn,
  rememberLiquidSnapshotDeps,
} from "@/background/assets";
import { liquidSentTxid } from "@/lib/transfers/liquid-send-outcome";
import { isNoColorableUtxosError } from "@/lib/transfers/rgb-errors";
import { classifyTransferError, canRetryWithoutCheck } from "@/lib/transfers/transfer-errors";
import { attachTransferVerdict, assertNoUnresolvedOutcome } from "@/background/transfer-verdict";
import { rememberOwnSpend } from "@/background/own-spends";
import { withExclusiveSend } from "@/background/send-exclusivity";
import { isLiquidPolicyAsset } from "@/lib/wallet/liquid-assets";
import {
  assertNoUnresolvedBtcOutcome,
  attachBtcTransferVerdict,
  isBtcSendGuarded,
  isMissingTxidError,
  recoveredSendError,
  recoverSentTxid,
  requireBtcHistorySnapshot,
} from "@/background/btc-send-guard";
import {
  assertLiquidDrainMatchesReview,
  assertNoUnresolvedLiquidOutcome,
  attachLiquidTransferVerdict,
  LIQUID_LBTC_SEND_KEY,
  requireLiquidHistorySnapshot,
} from "@/background/liquid-send-guard";
import type { Layer as SdkLayer } from "@kaleidoswap/wallet-engine/format";
import {
  RgbPreviousDataHoldError,
  acknowledgePreviousData,
  isPreviousDataHeld,
} from "@/protocols/rgb-l1/previous-data-hold";
import {
  collectibleIssueSchemas,
  issueRgbCollectible,
  readRgbMedia,
  type RgbMediaPayload,
} from "@/protocols/rgb-l1/collectibles";
import {
  abortPreview,
  beginAbortablePreview,
  endAbortablePreview,
} from "@/background/rgb-preview-abort";

export const UNHANDLED_ROUTE_MESSAGE = Symbol("UNHANDLED_ROUTE_MESSAGE");

/**
 * Resolve the KaleidoClient (RLN node + maker) for the RGB Lightning routes,
 * reconnecting RGB_LN first if the service worker was evicted and dropped it.
 *
 * The client lives in service-worker memory, so an MV3 eviction leaves
 * `kaleidoClientManager` uninitialized until something reconnects it.
 * Asserting the *active* protocol is not enough — it is often SPARK, and
 * `getClient()` then throws "KaleidoClient not initialized", making the
 * KaleidoSwap swap venue vanish. RGB_LN must be ensured specifically.
 */
async function ensureMakerClient(deps: MiddlewareDeps, verifyEnvironment = false) {
  await deps.ensureAdapterConnected("RGB_LN");
  if (!kaleidoClientManager.isInitialized()) {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SAVED_MAKER_URL,
      STORAGE_KEYS.PROTOCOLS,
      STORAGE_KEYS.RGB_MODE,
    ]);
    const savedMakerUrl = stored[STORAGE_KEYS.SAVED_MAKER_URL] as string | undefined;
    const rgbConfig = (
      stored[STORAGE_KEYS.PROTOCOLS] as { rgb?: Record<string, unknown> } | undefined
    )?.rgb;
    // Only rehydrate the maker client from storage while the wallet is still an
    // RLN wallet. After an RGB_LN → RGB_L1 switch (RGB_MODE "l1") or a cleared
    // RLN config (rgb.connected false) any persisted maker URL is stale residue
    // and must not resurrect a maker the user no longer has.
    const rgbMode = (stored[STORAGE_KEYS.RGB_MODE] as string | undefined) || "l1";
    if (rgbMode !== "rln" || rgbConfig?.connected !== true) {
      // RGB-LN off is not an error state any more, it is the other venue.
      //
      // This client is the RGB maker's `/api/v1/market/*` + `/api/v1/swaps/*`
      // surface, which only an RLN wallet can use — the swaps are RGB asset
      // swaps over a channel with the maker. The maker-rs v2 venue serves the
      // maker-rs `/v2` swap API instead and needs no RLN node, so a wallet
      // without RGB-LN reaches the maker through MAKER_V2_* rather than here.
      //
      // The message names the alternative rather than just the missing piece:
      // "RGB maker not configured" sent every such wallet looking for an RLN
      // node it does not want.
      throw new CapabilityError(
        (await isMakerV2Configured())
          ? "This wallet has RGB Lightning disabled — its swaps go through the maker-rs v2 venue, not the RGB maker."
          : "No maker is configured. Enable RGB Lightning for RGB asset swaps, or set a maker-rs v2 URL for Bitcoin and Liquid swaps.",
        "RGB_LN",
        "maker",
      );
    }
    const makerUrl =
      savedMakerUrl ||
      (rgbConfig?.makerUrlExplicit === true
        ? (rgbConfig.makerUrl as string | undefined)
        : undefined);
    if (!makerUrl) {
      throw new CapabilityError("RGB maker not configured", "RGB_LN", "maker");
    }
    kaleidoClientManager.initialize({ baseUrl: makerUrl });
    log.info("[Background] Initialized maker REST client for RGB_LN routes", { makerUrl });
  }
  const client = kaleidoClientManager.getClient();
  if (verifyEnvironment) {
    const [node, market] = await Promise.all([
      client.rln.getNetworkInfo(),
      client.maker.listAssets(),
    ]);
    assertRfqEnvironment(
      (node as { network?: string }).network,
      (market as { network?: string }).network,
    );
  }
  return client;
}

async function executeRgbLnOperation<T>(
  deps: MiddlewareDeps,
  operation: string,
  params?: unknown,
): Promise<T> {
  await deps.ensureAdapterConnected("RGB_LN");
  const adapter = deps.protocolManager.getAdapter("RGB_LN") as {
    executeProtocolOperation?: (operation: string, params?: unknown) => Promise<T>;
  };
  if (!adapter.executeProtocolOperation) {
    throw new CapabilityError("RGB_LN operation not supported", "RGB_LN", operation);
  }
  return adapter.executeProtocolOperation(operation, params);
}

function isUnlockedNodeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Node is unlocked") || message.includes("UnlockedNode");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getRgbAssignmentValue(assignment: unknown): number {
  if (!assignment || typeof assignment !== "object") return 0;
  const record = assignment as Record<string, unknown>;
  if (record.value != null) return Number(record.value) || 0;
  const fungible = record.Fungible;
  return Number(fungible) || 0;
}

function summarizeRgbUnspents(raw: unknown, assetId: unknown) {
  const wantedAssetId = typeof assetId === "string" ? assetId : "";
  const unspents = ((raw as { unspents?: unknown[] } | null)?.unspents ?? []) as Array<{
    rgb_allocations?: Array<{ asset_id?: string | null; assignment?: unknown; settled?: boolean }>;
  }>;
  let totalAllocations = 0;
  let matchingAllocations = 0;
  let matchingSettledAmount = 0;
  let matchingUnsettledAmount = 0;

  for (const unspent of unspents) {
    for (const allocation of unspent.rgb_allocations ?? []) {
      totalAllocations += 1;
      if (allocation.asset_id !== wantedAssetId) continue;
      matchingAllocations += 1;
      const value = getRgbAssignmentValue(allocation.assignment);
      if (allocation.settled) matchingSettledAmount += value;
      else matchingUnsettledAmount += value;
    }
  }

  return {
    unspentCount: unspents.length,
    totalAllocations,
    matchingAllocations,
    matchingSettledAmount,
    matchingUnsettledAmount,
  };
}

/**
 * A cloud restore brings back the whole backup kept for this wallet, so one
 * that lists RGB assets resolves earlier RGB data. An earlier snapshot cannot
 * be read here to compare with, so a restore that yields none (empty or wrong
 * backup) leaves the hold in place; the user can still continue with a new
 * wallet. Returns the RGB asset count.
 */
async function acknowledgePreviousDataIfRestored(adapter: {
  listAssets?: () => Promise<Array<{ id: string }>>;
}): Promise<number> {
  const count = adapter.listAssets ? countRgbAssets(await adapter.listAssets()) : 0;
  if (count > 0) await acknowledgePreviousData();
  return count;
}

export async function handleRouteMessage(params: {
  action: string;
  data: Record<string, unknown>;
  deps: MiddlewareDeps;
  /** The selected external NWC/LND wallet, for payments that can use it. */
  getExternalLightning?: () => Promise<ExternalLightningPayments>;
  getArkadeLightning?: () => Promise<ArkadeLightningPayments>;
}): Promise<unknown | typeof UNHANDLED_ROUTE_MESSAGE> {
  rememberLiquidSnapshotDeps(params.deps);
  const { action, data, deps, getExternalLightning, getArkadeLightning } = params;

  switch (action) {
    case "CREATE_INVOICE": {
      if (data?.protocol) {
        const adapter = await withProtocolAdapter(deps, data.protocol as ProtocolType);
        const { protocol: _p, ...invoiceData } = data as { protocol: string; [k: string]: unknown };
        void _p;
        return await adapter.createInvoice(invoiceData as InvoiceRequest);
      }
      return await deps.protocolManager.createInvoice(data);
    }

    case "CREATE_SPARK_INVOICE": {
      const sparkAdapter = await withProtocolAdapter(deps, "SPARK");
      if (!sparkAdapter.createSparkInvoice) {
        throw new CapabilityError("Spark invoices not supported by adapter", "SPARK");
      }
      return await sparkAdapter.createSparkInvoice(data);
    }

    case "GET_BARK_BOARDING": {
      const barkAdapter = await withProtocolAdapter(deps, "BARK");
      if (!barkAdapter.boardFundingAddress || !barkAdapter.boardingTerms) {
        throw new CapabilityError("Boarding not supported by adapter", "BARK");
      }
      // The terms travel with the address: a screen that shows one without the
      // other invites a board under the minimum, which the server keeps.
      const [funding, terms] = await Promise.all([
        barkAdapter.boardFundingAddress(),
        barkAdapter.boardingTerms(),
      ]);
      return { ...funding, ...terms };
    }

    case "BARK_BOARD_ALL": {
      const barkAdapter = await withProtocolAdapter(deps, "BARK");
      if (!barkAdapter.boardAll) {
        throw new CapabilityError("Boarding not supported by adapter", "BARK");
      }
      return await barkAdapter.boardAll();
    }

    case "CREATE_RGB_INVOICE_INTERNAL": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.createRgbInvoice) {
        throw new CapabilityError("RGB invoices not supported by adapter", adapter.protocolName);
      }
      return await enqueueRgbLifecycleOperation(() =>
        createTrackedRgbInvoice(adapter, data),
      ).finally(() => scheduleRgbL1VssBackup(deps.protocolManager));
    }

    case "RGB_LIST_RECEIVE_REQUESTS": {
      const adapter = await withProtocolAdapter(deps, "RGB_L1");
      // Refresh can settle one transfer before reporting a failure on another.
      // BackupRequired decides whether that partially updated state needs saving.
      const list = () =>
        listRgbRequests(
          adapter,
          data.sync === true,
          typeof data.recipientId === "string" ? data.recipientId : undefined,
        );
      // An IndexedDB transaction aborted under the wallet store is transient;
      // the refresh is idempotent, so run it once more before failing.
      return await enqueueRgbLifecycleOperation(() =>
        list().catch((err: unknown) => {
          if (!isAbortedIndexedDbTransaction(err)) throw err;
          return list();
        }),
      ).finally(() => {
        if (data.sync) scheduleRgbL1VssBackup(deps.protocolManager);
      });
    }
    case "RGB_TX_CONFIRMATIONS":
      return await readRgbTxConfirmations(String(data.txid));
    case "RGB_UPDATE_RECEIVE_REQUEST": {
      const adapter = await withProtocolAdapter(deps, "RGB_L1");
      return await enqueueRgbLifecycleOperation(() =>
        updateRgbRequest(
          adapter,
          String(data.scope),
          String(data.recipientId),
          data.operation as "cancel" | "archive" | "restore" | "delete",
        ),
      ).finally(() => {
        if (data.operation === "cancel" || data.operation === "delete")
          scheduleRgbL1VssBackup(deps.protocolManager);
      });
    }

    case "RGB_INSTANT_OFFERS_LIST": {
      const adapter = await withProtocolAdapter(deps, "RGB_L1");
      return await listWalletInstantOffers(adapter as unknown as InstantOfferAdapter);
    }

    case "RGB_INSTANT_OFFER_CANCEL": {
      const adapter = await withProtocolAdapter(deps, "RGB_L1");
      return await enqueueRgbLifecycleOperation(() =>
        cancelWalletInstantOffer(
          adapter as unknown as InstantOfferAdapter,
          String(data.origin),
          String(data.offerId),
          typeof data.feeRate === "number" ? data.feeRate : undefined,
        ),
      ).finally(() => scheduleRgbL1VssBackup(deps.protocolManager));
    }

    case "RGB_CANCEL_SEND": {
      const adapter = await withProtocolAdapter(deps, "RGB_L1");
      return await enqueueRgbLifecycleOperation(() =>
        cancelPendingRgbSend(
          adapter as unknown as Parameters<typeof cancelPendingRgbSend>[0],
          Number(data.batchTransferIdx),
        ),
      ).finally(() => scheduleRgbL1VssBackup(deps.protocolManager));
    }

    case "RGB_ISSUE_ASSET_INTERNAL": {
      // NIA issuance: the RLN node issues through its own API; the node-less
      // RGB-L1 (wasm) wallet through the issueAssetNia augmentation (see
      // rgb-l1/wasm-loader.ts). UDA/CFA: the wasm wallet only.
      const adapter = await withRgbAdapter(deps);
      const schema = String(data.schema ?? "nia").toLowerCase();
      if (schema === "uda" || schema === "cfa") {
        if (adapter.protocolName !== "RGB_L1") {
          throw new CapabilityError(
            "Collectible issuance needs the RGB-L1 wallet",
            adapter.protocolName,
          );
        }
        const result = await issueRgbCollectible(adapter, {
          schema,
          ticker: data.ticker as string | undefined,
          name: String(data.name),
          details: (data.details as string | null | undefined) ?? null,
          precision: Number(data.precision ?? 0),
          amounts: (data.amounts as number[] | undefined)?.map(Number),
          media: (data.media as RgbMediaPayload | null | undefined) ?? null,
          attachments: (data.attachments as RgbMediaPayload[] | undefined) ?? [],
        });
        scheduleRgbL1VssBackup(deps.protocolManager);
        return result;
      }
      if (adapter.protocolName === "RGB_LN") {
        const client = await ensureMakerClient(deps);
        if (!client.hasNode()) {
          throw new CapabilityError("RGB issuance needs an RLN node", "RGB_LN");
        }
        const { asset } = await client.rln.issueAssetNIA({
          ticker: String(data.ticker),
          name: String(data.name),
          precision: Number(data.precision ?? 0),
          amounts: (data.amounts as number[]).map(Number),
        });
        await refreshRgbLn(deps, { force: true });
        return { assetId: asset?.asset_id, asset };
      }
      // Call through `adapterWithIssuance` (not a detached method reference) —
      // `issueAssetNia` reads `this.getAdapter()` internally, and extracting
      // it into a bare function loses that `this` binding, throwing "Cannot
      // read properties of undefined (reading 'getAdapter')".
      const adapterWithIssuance = adapter as unknown as {
        issueAssetNia?: (p: {
          ticker: string;
          name: string;
          precision: number;
          amounts: number[];
        }) => Promise<Record<string, unknown>>;
      };
      if (typeof adapterWithIssuance.issueAssetNia !== "function") {
        throw new CapabilityError("RGB issuance not supported by adapter", adapter.protocolName);
      }
      const result = await adapterWithIssuance.issueAssetNia({
        ticker: String(data.ticker),
        name: String(data.name),
        precision: Number(data.precision ?? 0),
        amounts: (data.amounts as number[]).map(Number),
      });
      // Issuance is RGB state that can't be rebuilt from the seed — back it up.
      scheduleRgbL1VssBackup(deps.protocolManager);
      return result;
    }

    case "RGB_GET_ASSET_MEDIA": {
      const adapter = await withRgbAdapter(deps);
      return { data: await readRgbMedia(adapter, String(data.digest)) };
    }

    case "RGB_ISSUE_SCHEMAS": {
      const adapter = await withRgbAdapter(deps);
      const nia = typeof (adapter as { issueAssetNia?: unknown }).issueAssetNia === "function";
      const collectibles =
        adapter.protocolName === "RGB_L1" ? await collectibleIssueSchemas(adapter) : [];
      return { schemas: [...(nia ? ["nia"] : []), ...collectibles] };
    }

    case "CREATE_RGB_UTXOS": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.createRgbUtxos) {
        throw new CapabilityError("RGB createUtxos not supported by adapter", adapter.protocolName);
      }
      let feeRate =
        typeof data?.feeRate === "number" && Number.isFinite(data.feeRate) && data.feeRate > 0
          ? Math.ceil(data.feeRate)
          : undefined;
      if (feeRate === undefined && adapter.estimateRgbFee) {
        const estimate = await adapter.estimateRgbFee(6).catch(() => null);
        if (estimate?.fee_rate) feeRate = Math.max(1, Math.ceil(estimate.fee_rate));
      }
      const result = await adapter.createRgbUtxos({
        ...data,
        ...(feeRate !== undefined ? { feeRate } : {}),
      });
      scheduleRgbL1VssBackup(deps.protocolManager);
      return result;
    }

    case "LIST_RGB_UNSPENTS": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.listRgbUnspents) {
        throw new CapabilityError(
          "RGB listUnspents not supported by adapter",
          adapter.protocolName,
        );
      }
      const result = await adapter.listRgbUnspents();
      const rawReader = adapter as typeof adapter & {
        listRgbWalletUtxos?: () => Promise<{
          colored: Array<{ outpoint: string; pendingBlinded: number }>;
        }>;
      };
      if (adapter.protocolName === "RGB_L1" && rawReader.listRgbWalletUtxos) {
        const { colored } = await rawReader.listRgbWalletUtxos();
        const raw = result as {
          unspents: Array<{ utxo: { outpoint: string }; pending_blinded?: number }>;
        };
        for (const u of raw.unspents ?? [])
          u.pending_blinded =
            colored.find((c) => c.outpoint === u.utxo.outpoint)?.pendingBlinded ?? 0;
      }
      return result;
    }

    case "ESTIMATE_RGB_FEE": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.estimateRgbFee) {
        throw new CapabilityError("RGB estimateFee not supported by adapter", adapter.protocolName);
      }
      const blocks = typeof data?.blocks === "number" && data.blocks > 0 ? data.blocks : 6;
      return await adapter.estimateRgbFee(blocks);
    }

    case "RGB_PREVIEW": {
      const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
      const params = (data.params ?? {}) as Record<string, unknown>;
      const operationId = typeof data.operationId === "string" ? data.operationId : null;
      const signal = operationId ? beginAbortablePreview(operationId) : undefined;
      try {
        if (data.kind === "send_asset") {
          if (!adapter.previewSendAsset) {
            throw new CapabilityError(
              "RGB send preview not supported by adapter",
              adapter.protocolName,
            );
          }
          return await adapter.previewSendAsset({
            assetId: params.assetId,
            token: params.assetId,
            amount: Number(params.amount ?? getRgbAssignmentValue(params.assignment) ?? 0),
            recipient: params.invoice ?? params.recipientId,
            recipientId: params.recipientId,
            invoice: params.invoice,
            assignment: params.assignment,
            transportEndpoints: params.transportEndpoints,
            feeRate: params.feeRate,
            witness_data: params.witnessData,
            minConfirmations: params.minConfirmations,
            signal,
          });
        }
        if (data.kind === "send_btc") {
          if (!adapter.previewSendBtc) {
            throw new CapabilityError(
              "RGB send preview not supported by adapter",
              adapter.protocolName,
            );
          }
          return await adapter.previewSendBtc({
            address: String(params.address ?? ""),
            amount: Number(params.amount ?? 0),
            feeRate: params.feeRate as number | undefined,
            signal,
          });
        }
        if (!adapter.previewCreateRgbUtxos) {
          throw new CapabilityError(
            "RGB UTXO preview not supported by adapter",
            adapter.protocolName,
          );
        }
        return await adapter.previewCreateRgbUtxos({
          num: params.num as number | undefined,
          size: params.size as number | undefined,
          feeRate: params.feeRate as number | undefined,
          upTo: (params.upTo as boolean | undefined) ?? false,
          signal,
        });
      } finally {
        if (operationId && signal) endAbortablePreview(operationId, signal);
      }
    }

    case "RGB_CANCEL_PREVIEW": {
      return { aborted: abortPreview(String(data.operationId)) };
    }

    case "GET_RGB_DETAILED_BALANCE": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.getRgbDetailedBalance) {
        throw new CapabilityError(
          "RGB detailed balance not supported by adapter",
          adapter.protocolName,
        );
      }
      return await adapter.getRgbDetailedBalance();
    }

    // ---- RGB wallet-state backup (local file + VSS cloud) ------------------
    // RGB is stateful, so state must be backed up after every settled transfer.
    // These target the node-less RGB-L1 (wasm) wallet via withRgbAdapter; the
    // node-backed RGB_LN adapter reports them unsupported (RLN backs up server-side).
    case "RGB_BACKUP": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.backup) {
        throw new CapabilityError("RGB backup not supported by adapter", adapter.protocolName);
      }
      const local = adapter.protocolName === "RGB_L1";
      if (local) await noteChangesBeforeFileExport(adapter);
      const bytes = bytesToWire(await adapter.backup(String(data?.password ?? "")));
      if (local) await recordRgbBackup({ kind: "file", ...(await summarizeRgbState(adapter)) });
      return bytes;
    }

    case "RGB_RESTORE_BACKUP": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.restoreBackup) {
        throw new CapabilityError(
          "RGB restoreBackup not supported by adapter",
          adapter.protocolName,
        );
      }
      // A file can hold fewer assets than the earlier data did, and nothing
      // here can compare them, so it never lifts the previous-data hold.
      const local = adapter.protocolName === "RGB_L1";
      if (local) await keepRgbCopy(await summarizeRgbState(adapter), "beforeRestore");
      const restored = await adapter.restoreBackup({
        backupBytes: bytesFromWire(data?.backupBase64, "backupBase64"),
        password: String(data?.password ?? ""),
      });
      // A file can be older than the cloud backup: uploads wait for the user's choice.
      const network = rgbCopyNetwork();
      if (local && network) await setRgbUploadsHeld(network, true);
      return restored;
    }

    case "RGB_BACKUP_INFO": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.backupInfo) {
        throw new CapabilityError("RGB backupInfo not supported by adapter", adapter.protocolName);
      }
      return await adapter.backupInfo();
    }

    case "CONFIGURE_VSS_BACKUP": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.configureVssBackup) {
        throw new CapabilityError("VSS backup not supported by adapter", adapter.protocolName);
      }
      return await adapter.configureVssBackup({
        serverUrl: String(data?.serverUrl ?? ""),
        storeId: String(data?.storeId ?? ""),
        signingKeyHex: String(data?.signingKeyHex ?? ""),
      });
    }

    case "DISABLE_VSS_BACKUP": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.disableVssBackup) {
        throw new CapabilityError("VSS backup not supported by adapter", adapter.protocolName);
      }
      return await adapter.disableVssBackup();
    }

    case "VSS_BACKUP": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.vssBackup) {
        throw new CapabilityError("VSS backup not supported by adapter", adapter.protocolName);
      }
      if (adapter.protocolName !== "RGB_L1") return await adapter.vssBackup();
      if (await isPreviousDataHeld()) throw new RgbPreviousDataHoldError();
      const recordOutcome = beginRgbL1VssBackupStatus();
      try {
        const result = await backUpRgbL1Now(adapter);
        recordOutcome(true);
        return result;
      } catch (err) {
        if (!(err instanceof RgbBackupConflictError)) recordOutcome(false);
        throw err;
      }
    }

    case "VSS_BACKUP_INFO": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.vssBackupInfo) {
        throw new CapabilityError("VSS backup not supported by adapter", adapter.protocolName);
      }
      const info = await adapter.vssBackupInfo();
      if (adapter.protocolName !== "RGB_L1") return info;
      return { ...(await inspectRgbServerBackup(info)), local: await summarizeRgbState(adapter) };
    }

    case "VSS_RESTORE_BACKUP": {
      const adapter = await withRgbAdapter(deps);
      if (!adapter.vssRestoreBackup) {
        throw new CapabilityError("VSS backup not supported by adapter", adapter.protocolName);
      }
      const info = adapter.vssBackupInfo ? await adapter.vssBackupInfo() : null;
      if (info && !info.backupExists) {
        throw new ValidationError(
          "No cloud backup exists for this wallet on its current network",
          adapter.protocolName,
        );
      }
      if (adapter.protocolName === "RGB_L1") {
        await keepRgbCopy(await summarizeRgbState(adapter), "beforeRestore");
      }
      await adapter.vssRestoreBackup();
      if (adapter.protocolName === "RGB_L1") {
        await updateRgbBackupSync({ owed: false });
        const network = rgbCopyNetwork();
        if (network) await setRgbUploadsHeld(network, false);
      }
      const rgbAssetCount = await acknowledgePreviousDataIfRestored(adapter);
      return { serverVersion: info?.serverVersion ?? null, rgbAssetCount };
    }

    case "INVOICE_STATUS": {
      const adapter = data?.protocol
        ? await withProtocolAdapter(deps, data.protocol as ProtocolType)
        : withActiveAdapter(deps);
      if (!adapter.getInvoiceStatus) {
        throw new CapabilityError(
          data?.protocol
            ? "Invoice status not supported by protocol"
            : "Invoice status not supported by active protocol",
          adapter.protocolName,
        );
      }
      // The RLN node reports a stale invoice status (Pending) until it syncs its
      // transfer state, so a freshly-settled Lightning deposit is never detected
      // by the invoice-status deposit poll. Sync-before-read, matching the
      // balance/transfers/payments read routes in assets.ts. Coalesced (~8s), so
      // the 1s poll doesn't drive back-to-back node syncs.
      if (adapter.protocolName === "RGB_LN") await refreshRgbLn(deps);
      return await adapter.getInvoiceStatus({ invoice: data.invoice as string });
    }

    case "DECODE_RGB_INVOICE_INTERNAL": {
      const adapter = await withProtocolAdapter(deps, "RGB_LN");
      if (!adapter.decodeRgbInvoice) {
        throw new CapabilityError(
          "RGB invoice decoding not supported by adapter",
          adapter.protocolName,
        );
      }
      return await adapter.decodeRgbInvoice({ invoice: data.invoice as string });
    }

    case "DECODE_INVOICE": {
      assertPayableBolt11(data.invoice as string);
      if (data?.protocol) {
        const adapter = await withProtocolAdapter(deps, data.protocol as ProtocolType);
        return await adapter.decodeInvoice(data.invoice as string);
      }
      return await deps.protocolManager.decodeInvoice(data.invoice as string);
    }

    case "SEND_PAYMENT": {
      if (data.swapContext)
        await assertArkadeSwapEnvironment({
          ...(data.swapContext as import("@/lib/swap/environments").ArkadeSwapEnvironmentContext),
          account: String(data.protocol ?? ""),
        });
      if (data?.protocol) {
        const adapter = await withProtocolAdapter(deps, data.protocol as ProtocolType);
        const { protocol: _sp, ...paymentData } = data as {
          protocol: string;
          [k: string]: unknown;
        };
        void _sp;
        return await adapter.sendPayment(paymentData as unknown as PaymentRequest);
      }
      return await deps.protocolManager.sendPayment(data as unknown as PaymentRequest);
    }

    case "GET_PAYMENT_STATUS": {
      if (data?.protocol) {
        const adapter = await withProtocolAdapter(deps, data.protocol as ProtocolType);
        return await adapter.getPaymentStatus(data.paymentHash as string);
      }
      return await deps.protocolManager.getPaymentStatus(data.paymentHash as string);
    }

    case "GET_RECEIVE_ADDRESS": {
      const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
      return await adapter.getReceiveAddress(data?.assetId as string | undefined);
    }

    case "SPARK_AUTO_CLAIM_L1_DEPOSIT": {
      const sparkAdapter = await withProtocolAdapter(deps, "SPARK");
      if (!sparkAdapter.claimSparkL1Deposit) {
        throw new CapabilityError("Auto-claim not supported by adapter", "SPARK");
      }
      return await sparkAdapter.claimSparkL1Deposit({ address: data.address as string });
    }

    case "SPARK_SWEEP_L1_DEPOSITS": {
      const sparkAdapter = await withProtocolAdapter(deps, "SPARK");
      if (!sparkAdapter.sweepSparkL1Deposits) {
        throw new CapabilityError("Deposit sweep not supported by adapter", "SPARK");
      }
      return await sparkAdapter.sweepSparkL1Deposits();
    }

    case "SPARK_ESTIMATE_LIGHTNING_FEE": {
      await withProtocolAdapter(deps, "SPARK");
      const wallet = sparkClientManager.getWallet() as {
        getLightningSendFeeEstimate?: (params: {
          encodedInvoice: string;
          amountSats?: number;
        }) => Promise<number>;
      } | null;
      if (!wallet?.getLightningSendFeeEstimate) {
        return { feeSat: null };
      }
      try {
        const fee = await wallet.getLightningSendFeeEstimate({
          encodedInvoice: data.invoice as string,
          ...(typeof data.amountSats === "number" && data.amountSats > 0
            ? { amountSats: data.amountSats }
            : {}),
        });
        return {
          feeSat:
            typeof fee === "number" && Number.isFinite(fee) && fee >= 0 ? Math.ceil(fee) : null,
        };
      } catch {
        return { feeSat: null };
      }
    }

    case "GET_SWAP_QUOTE":
      if (deps.protocolManager.getActiveAdapter().protocolName === "SPARK")
        await assertFlashnetEnvironment();
      else await ensureMakerClient(deps, true);
      return await deps.protocolManager.getSwapQuote(data as unknown as QuoteRequest);

    case "EXECUTE_SWAP":
      if (deps.protocolManager.getActiveAdapter().protocolName === "SPARK")
        await assertFlashnetEnvironment();
      else await ensureMakerClient(deps, true);
      return await deps.protocolManager.executeSwap(data.quote as unknown as Quote);

    case "GET_SWAP_STATUS": {
      const swapAdapter = deps.protocolManager.getActiveAdapter();
      if (swapAdapter.getSwapStatus) {
        return await swapAdapter.getSwapStatus(data.swapId as string);
      }
      throw new CapabilityError(
        "Swap status not supported by active protocol",
        swapAdapter.protocolName,
      );
    }

    // ── maker-rs v2 venue ──────────────────────────────────────────────
    //
    // Deliberately NOT folded into GET_TRADING_PAIRS/GET_MARKET_QUOTE. Those
    // carry the RGB maker's RFQ model — `rfq_id`, `swapstring`,
    // `taker_pubkey` — and the v2 API has no equivalent: it creates
    // submarine, reverse and chain swaps against a preimage hash and a
    // lockup. Squeezing v2 pairs through the RGB pair shape would list routes
    // the RFQ quote path cannot then quote, which is a worse failure than an
    // absent venue because it only shows up at the moment someone tries to
    // swap.
    case "MAKER_V2_GET_STATE": {
      const state = await getMakerV2State(await getSessionMnemonic());
      // What the asset routes need from the wallet engine, so the swap card
      // can say why a route is off before anyone types an amount.
      const assetRoutes = await makerV2AssetCapabilities(
        makerV2SettleDeps(deps, getSessionMnemonic),
      ).catch(() => undefined);
      return {
        ...state,
        swapEnvironments: await getSwapAccountEnvironments(),
        ...(assetRoutes ? { assetRoutes } : {}),
      };
    }

    case "MAKER_V2_SET_CONFIG": {
      const { makerUrl, apiKey } = data as { makerUrl: string; apiKey?: string };
      const mnemonic = await getSessionMnemonic();
      if (!mnemonic) {
        // The key is encrypted under the wallet seed, so storing one needs an
        // unlocked wallet. Refuse rather than persist it in the clear.
        throw new Error("Unlock the wallet before setting a maker API key");
      }
      await saveMakerV2Config({ makerUrl, apiKey }, mnemonic);
      return await getMakerV2State(mnemonic);
    }

    case "MAKER_V2_QUOTE_SUBMARINE": {
      const mnemonic = await getSessionMnemonic();
      if (!mnemonic) throw new Error("Unlock the wallet before creating a swap");
      const { from, to, invoice, destinationAccount } = data as {
        from: string;
        to: string;
        invoice: string;
        destinationAccount?: string;
      };
      const makerState = await getMakerV2State(mnemonic);
      await assertMakerAccountEnvironment(
        makerState.makerUrl,
        from === "BTC" || from === "USDT-RGB" ? "RGB_L1" : "LIQUID",
        ...(destinationAccount ? [destinationAccount] : []),
      );
      // An asset lockup is only created when this wallet can both fund it and
      // take it back: refuse here, before the maker is asked for anything.
      const settleDeps = makerV2SettleDeps(deps, getSessionMnemonic);
      if (from === "USDT-RGB") {
        await settleDeps.getRgbHtlcFunder?.();
        await settleDeps.getRgbHtlcWallet?.();
      } else if (from === "L-USDT") {
        await settleDeps.getLiquidPsetFunder?.();
        await assertLiquidFeeReserve(settleDeps);
      }
      return await createMakerV2SubmarineSwap(mnemonic, { from, to, invoice, destinationAccount });
    }

    case "MAKER_V2_CREATE_REVERSE": {
      const { amountSats, to, minReceive } = data as {
        amountSats: number;
        to?: ReverseSwapTarget;
        minReceive?: number;
      };
      return await createWalletReverseSwap(deps, { amountSats, to, minReceive });
    }

    case "MAKER_V2_CREATE_CHAIN": {
      const mnemonic = await getSessionMnemonic();
      if (!mnemonic) throw new Error("Unlock the wallet before creating a swap");
      const {
        from = "BTC",
        to = "L-USDT",
        amount,
        minReceive,
      } = data as { from?: string; to?: string; amount: number; minReceive?: number };
      if (!isChainSwapRoute(from, to)) throw new Error(`Unsupported chain swap ${from} → ${to}`);
      // Both accounts must sit on the maker's environment: the lock leaves one,
      // the claim lands in the other.
      await assertMakerAccountEnvironment(
        (await getMakerV2State(mnemonic)).makerUrl,
        "RGB_L1",
        "LIQUID",
      );
      const settleDeps = makerV2SettleDeps(deps, getSessionMnemonic);
      // An L-USDT lock is refunded, and an L-USDT claim is made, through a PSET
      // whose L-BTC fee the wallet engine funds. Refuse before the maker is
      // asked for anything. An L-USDT claim the SDK can make from the lockup's
      // own L-BTC is checked again when the swap is funded.
      if (from === "L-USDT" || (to === "L-USDT" && !sdkClaimsFromFeeOutput())) {
        await settleDeps.getLiquidPsetFunder?.();
        await assertLiquidFeeReserve(settleDeps);
      }
      const claimAddress = await settleAddressFor(settleDeps, to === "BTC" ? "bitcoin" : "liquid");
      const quote = await createMakerV2ChainSwap(mnemonic, {
        from,
        to,
        amount,
        claimAddress,
        ...(minReceive !== undefined ? { minReceive } : {}),
      });
      await ensureMakerV2WatchAlarm();
      return quote;
    }

    case "MAKER_V2_PAY_REVERSE": {
      const { id, protocol } = data as { id: string; protocol: ReversePaymentProtocol };
      const payRecord = await getMakerV2SwapRecord(id);
      if (!payRecord) throw new Error(`Unknown swap ${id}`);
      await assertMakerAccountEnvironment(
        (await getMakerV2State(await getSessionMnemonic())).makerUrl,
        recordChain(payRecord) === "bitcoin" ? "RGB_L1" : "LIQUID",
        protocol,
      );
      if (payRecord && isLiquidAssetReverse(payRecord) && !claimsFromFeeOutput(payRecord)) {
        // Paying is what makes the maker lock; never pay for a lockup this
        // wallet cannot claim. One that carries its own claim fee needs no
        // L-BTC of this wallet's. If the lockup then lacks that output, the
        // claim is not built and the preimage stays here: the swap only waits
        // for its timeout, as it would if the maker never locked at all.
        const settleDeps = makerV2SettleDeps(deps, getSessionMnemonic);
        await settleDeps.getLiquidPsetFunder?.();
        await assertLiquidFeeReserve(settleDeps);
      }
      return await payMakerV2ReverseSwap(
        id,
        protocol,
        deps,
        getExternalLightning,
        getArkadeLightning,
      );
    }

    case "MAKER_V2_FUND_SUBMARINE": {
      const { id, paymentHash } = data as { id: string; paymentHash: string };
      const record = await getMakerV2SwapRecord(id);
      if (!record) throw new Error(`Unknown swap ${id}`);
      if (record.kind === "reverse") {
        // A reverse swap is the maker's lockup, paid over Lightning by
        // MAKER_V2_PAY_REVERSE; there is nothing of ours to fund on chain.
        throw new Error(`Swap ${id} is a reverse swap and cannot be funded`);
      }
      // The caller names the swap it quoted: by invoice payment hash for a
      // submarine, by claim hash for a chain swap. Any other swap is not the
      // payment the user reviewed, however it got here.
      if (!paymentHash) throw new Error(`Funding swap ${id} requires the quoted hash`);
      assertMakerV2SwapPaysInvoice(record, paymentHash);
      await assertMakerAccountEnvironment(
        (await getMakerV2State(await getSessionMnemonic())).makerUrl,
        recordChain(record) === "bitcoin" ? "RGB_L1" : "LIQUID",
        ...(record.kind === "chain"
          ? [recordClaimChain(record) === "bitcoin" ? "RGB_L1" : "LIQUID"]
          : []),
        ...(record.destinationAccount ? [record.destinationAccount] : []),
      );
      if (record.restored) {
        // Rebuilt from swap/restore: its terms were never checked against an
        // invoice this wallet chose, so it is a record to refund, not to fund.
        throw new Error(`Swap ${id} was recovered from the maker and cannot be funded`);
      }
      if (record.fundedTxid) {
        // Funding twice sends a second lockup the maker will not pay for; the
        // swap only ever claims one. Refuse rather than let a double click
        // spend it.
        throw new Error(`Swap ${id} is already funded (${record.fundedTxid})`);
      }
      if (record.fundingStartedAt) {
        // A lockup attempt was reserved and never marked funded: the send may
        // have broadcast before the worker lost it. Only chain evidence, via
        // the watcher, resolves that — never a second send.
        throw new Error(
          `Swap ${id} has a funding attempt that is not reconciled yet. Check Activity; do not pay it twice.`,
        );
      }
      // Re-check the bound the create path accepted. The record outlives the
      // popup session that made it, and this is the last point before the
      // money leaves — a stored amount that no longer matches its invoice
      // must not be funded on the strength of a check made minutes ago.
      if (isChainAssetClaim(record) && !claimsFromFeeOutput(record)) {
        // Funding makes the maker lock L-USDT; never fund a lock this wallet
        // cannot claim. One that carries its own claim fee needs no L-BTC.
        const settleDeps = makerV2SettleDeps(deps, getSessionMnemonic);
        await settleDeps.getLiquidPsetFunder?.();
        await assertLiquidFeeReserve(settleDeps);
      }
      if (isChainAssetLock(record)) {
        assertChainAssetLockBound(record);
      } else if (isAssetSubmarine(record)) {
        assertAssetLockupWithinBound({
          expectedUnits: record.expectedAmount,
          invoiceSat: record.invoiceAmount,
          satPerUnit: record.assetRate ?? 0,
          ticker: record.pairId.split("/")[0] ?? "asset",
        });
      } else {
        assertLockupWithinBound(record.expectedAmount, record.invoiceAmount);
      }
      // And the chain: the account may have moved networks since the swap was
      // created, and the lockup address belongs to the old one.
      await assertSwapNetworkCurrent(record);

      if (isAssetSubmarine(record) || isChainAssetLock(record)) {
        const settleDeps = makerV2SettleDeps(deps, getSessionMnemonic);
        const network = recordNetwork(record);
        let txid: string;
        // Proxy-free RGB lock: the consignment the maker must be handed.
        let rgbHandOver: { consignment: string; vout: number } | null | undefined;
        if (record.rgbLock) {
          // USDT on RGB: the maker's HTLC, sealed with its exact blinding.
          const lock = record.rgbLock;
          if (
            lock.assetId !== USDT_RGB_CONTRACTS[network] ||
            lock.amount !== record.expectedAmount ||
            lock.htlcSat > RGB_SUBMARINE_MAX_HTLC_SAT
          ) {
            throw new Error(`Swap ${id}'s RGB lock no longer matches its quote. Not funding it.`);
          }
          const funder = settleDeps.getRgbHtlcFunder ? await settleDeps.getRgbHtlcFunder() : null;
          if (!funder) throw new Error(RGB_FUNDING_UNSUPPORTED);
          // The claim-side HTLC methods are what a refund needs; probe them before locking.
          if (!settleDeps.getRgbHtlcWallet) throw new Error(RGB_FUNDING_UNSUPPORTED);
          await settleDeps.getRgbHtlcWallet();
          const viaProxy = Boolean(lock.transportEndpoints?.length);
          // Without a proxy the wallet's copy of the consignment is the only one:
          // fund only through an engine that can read it back.
          if (!viaProxy && typeof funder.rgbHtlcLockConsignment !== "function") {
            throw new Error(RGB_FUNDING_UNSUPPORTED);
          }
          // The maker must take this swap's consignment: no proxy carries it otherwise.
          if (!viaProxy) await assertMakerTakesSwapRgbLock(record);
          await reserveMakerV2Funding(id);
          await ensureMakerV2WatchAlarm();
          const funded = await funder.fundRgbHtlcLock({
            assetId: lock.assetId,
            amount: lock.amount,
            recipientId: lock.recipientId,
            blinding: lock.blinding,
            htlcSat: lock.htlcSat,
            ...(viaProxy ? { transportEndpoints: lock.transportEndpoints } : {}),
            minConfirmations: lock.minConfirmations,
          });
          txid = funded.txid;
          if (!viaProxy) {
            rgbHandOver =
              funded.consignment && funded.vout !== undefined
                ? { consignment: funded.consignment, vout: funded.vout }
                : txid
                  ? await funder
                      .rgbHtlcLockConsignment({ assetId: lock.assetId, lockTxid: txid })
                      .catch(() => null)
                  : null;
          }
        } else {
          // L-USDT: a Liquid asset send; its fee, and the refund's, are L-BTC.
          if (!record.assetId || record.assetId !== L_USDT_ASSETS[network]) {
            throw new Error(`Swap ${id} is not for L-USDT. Not funding it.`);
          }
          // No lockup this wallet could not refund: the PSET funder pays the refund's L-BTC fee.
          if (!settleDeps.getLiquidPsetFunder) throw new Error(LIQUID_PSET_UNSUPPORTED);
          await settleDeps.getLiquidPsetFunder();
          await assertLiquidFeeReserve(settleDeps);
          const liquid = (await withProtocolAdapter(deps, "LIQUID")) as unknown as {
            sendAsset?: (p: Record<string, unknown>) => Promise<unknown>;
          };
          if (typeof liquid.sendAsset !== "function") {
            throw new CapabilityError("Liquid asset send not available", "LIQUID", "sendAsset");
          }
          await reserveMakerV2Funding(id);
          await ensureMakerV2WatchAlarm();
          const sent = (await liquid.sendAsset({
            assetId: record.assetId,
            address: record.address,
            amount: record.expectedAmount,
          })) as { txid?: string } | string;
          txid = typeof sent === "string" ? sent : (sent?.txid ?? "");
          noteLiquidTransactionBroadcast(deps);
        }
        if (!txid) throw new Error("the lockup send returned no txid");
        await markMakerV2SwapFunded(id, txid, rgbHandOver ?? undefined);
        await ensureMakerV2WatchAlarm();
        if (rgbHandOver === null) {
          await updateMakerV2Swap(id, {
            lastError:
              "this swap cannot be handed to the maker or refunded until its RGB lock consignment is recovered from the RGB wallet; the watcher keeps trying",
          });
        } else if (rgbHandOver) {
          // A maker without a proxy takes the consignment over its API.
          try {
            await postMakerV2RgbLock(id, await getMakerV2Client(await getSessionMnemonic()));
          } catch (err) {
            log.warn("[Background] RGB lock hand-over failed; the watcher retries", {
              id,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        return { id, txid, amount: record.expectedAmount };
      }

      // An L-BTC lockup is a Liquid send. A BTC lockup is an on-chain send
      // from the RGB-L1 account, which holds this wallet's on-chain BTC and
      // spends only its vanilla coins — never a UTXO carrying RGB assets.
      const protocol = recordChain(record) === "bitcoin" ? "RGB_L1" : "LIQUID";
      const sender = await withProtocolAdapter(deps, protocol);
      if (!sender.sendBtcOnchain) {
        throw new CapabilityError("On-chain send not available", protocol, "sendBtcOnchain");
      }
      await reserveMakerV2Funding(id);
      // Arm before the external send: the worker can disappear after broadcast.
      await ensureMakerV2WatchAlarm();
      const sent = (await sender.sendBtcOnchain({
        address: record.address,
        amount: record.expectedAmount,
      })) as { txid?: string } | string;
      const txid = typeof sent === "string" ? sent : (sent?.txid ?? "");
      if (protocol === "LIQUID") noteLiquidTransactionBroadcast(deps);
      if (!txid) throw new Error(`the ${protocol} send returned no txid`);
      await markMakerV2SwapFunded(id, txid);
      // From here the lockup is out, and the watcher is what notices a maker
      // that never pays and takes it back.
      await ensureMakerV2WatchAlarm();
      return { id, txid, amount: record.expectedAmount };
    }

    case "MAKER_V2_REFUND_SUBMARINE": {
      // By id only, like funding: the refund destination is a fresh address
      // from this wallet's own account on the lockup chain, never one the
      // popup names.
      const { id, confirmed, maxFeeSatPerVb } = data as {
        id: string;
        confirmed?: boolean;
        maxFeeSatPerVb?: number;
      };
      return await refundMakerV2Swap(id, makerV2SettleDeps(deps, getSessionMnemonic), undefined, {
        userConfirmed: confirmed === true,
        maxFeeSatPerVb,
      });
    }

    case "MAKER_V2_REFUND_PREVIEW": {
      // Builds and signs nothing: the lockup, this wallet's own destination,
      // the fee and the path the refund would take.
      const { id } = data as { id: string };
      return await previewMakerV2Refund(id, makerV2SettleDeps(deps, getSessionMnemonic));
    }

    case "MAKER_V2_RECOVER_SWAPS": {
      const mnemonic = await getSessionMnemonic();
      if (!mnemonic) throw new Error("Unlock the wallet before recovering swaps");
      const recovered = await recoverMakerV2Swaps(mnemonic);
      // A restored lockup without its txid is looked up on this wallet's Esplora.
      const funded = await reconcileRestoredFundings();
      const refundable: string[] = [];
      for (const id of funded) {
        const record = await getMakerV2SwapRecord(id);
        if (record && isSubmarineRefundable(record)) refundable.push(id);
      }
      const report = {
        ...recovered,
        refundable: [...new Set([...recovered.refundable, ...refundable])],
      };
      // A recovered lockup the maker failed is the watcher's to refund.
      await ensureMakerV2WatchAlarm();
      return report;
    }

    case "MAKER_V2_LIST_SWAPS": {
      // The tip lets a swap past its timeout block show as refundable while
      // the maker still calls it live; fetched only when one could be.
      return { swaps: await listMakerV2Swaps(await makerV2TipForListing()) };
    }

    case "MAKER_V2_SWAP_STATUS": {
      const { id } = data as { id: string };
      const view = await getMakerV2Swap(await getSessionMnemonic(), id);
      // Keep the record on the maker's word, so the swap list and Activity
      // show the status the details screen just read rather than the last
      // one the watcher happened to store.
      const status = (view as { status?: unknown } | null)?.status;
      const stored = await getMakerV2SwapRecord(id);
      if (stored && typeof status === "string" && status && status !== stored.status) {
        await updateMakerV2Swap(id, { status });
      }
      return view;
    }

    case "MAKER_V2_REFRESH_STATUSES": {
      // Read-only on funds: asks the maker for each open swap's status and
      // records any lockup txid the chain shows for an unreconciled send.
      return await refreshMakerV2SwapStatuses(await getSessionMnemonic());
    }

    // The progress screen asks for a settle pass while it is open, so a swap
    // moves on as soon as the chain allows instead of on the next watcher
    // tick. The claim is serialized per swap and re-checks everything itself.
    case "MAKER_V2_SETTLE_NOW": {
      const { id } = data as { id: string };
      const record = await getMakerV2SwapRecord(id);
      if (!record || (record.kind !== "reverse" && record.kind !== "chain")) {
        return { state: "skipped" };
      }
      return await claimMakerV2ReverseSwap(id, makerV2SettleDeps(deps, getSessionMnemonic));
    }

    case "MAKER_V2_LIST_PAIRS": {
      return await listMakerV2Pairs(await getSessionMnemonic());
    }

    case "GET_TRADING_PAIRS": {
      const pairsClient = await ensureMakerClient(deps, true);
      return await pairsClient.maker.listPairs();
    }

    case "GET_MARKET_QUOTE": {
      const quoteClient = await ensureMakerClient(deps, true);
      return await quoteClient.maker.getQuote({
        from_asset: {
          asset_id: data.from_asset as string,
          layer: ((data.from_layer as string) || "RGB_LN") as SdkLayer,
          amount: data.from_amount as number,
        },
        to_asset: {
          asset_id: data.to_asset as string,
          layer: ((data.to_layer as string) || "RGB_LN") as SdkLayer,
          amount: (data.to_amount as number | null) || null,
        },
      });
    }

    case "INIT_SWAP": {
      const initSwapClient = await ensureMakerClient(deps, true);
      return await initSwapClient.maker.initSwap({
        rfq_id: data.rfq_id as string,
        from_asset: data.from_asset as string,
        to_asset: data.to_asset as string,
        from_amount: data.from_amount as number,
        to_amount: data.to_amount as number,
      });
    }

    case "TAKER_WHITELIST": {
      const takerClient = await ensureMakerClient(deps, true);
      if (takerClient.hasNode()) {
        await takerClient.rln.whitelistSwap(data.swapstring as string | { swapstring: string });
      } else {
        await executeRgbLnOperation(deps, "atomicTaker", data.swapstring as string);
      }
      return { success: true };
    }

    case "CONFIRM_SWAP": {
      const confirmClient = await ensureMakerClient(deps, true);
      return await confirmClient.maker.executeSwap({
        swapstring: data.swapstring as string,
        taker_pubkey: data.taker_pubkey as string,
        payment_hash: data.payment_hash as string,
      });
    }

    case "GET_NODE_PUBKEY": {
      const pubkeyClient = await ensureMakerClient(deps);
      if (!pubkeyClient.hasNode()) {
        const pubkey = await executeRgbLnOperation<unknown>(deps, "getTakerPubkey");
        return {
          pubkey:
            typeof pubkey === "string"
              ? pubkey.trim()
              : String((pubkey as { pubkey?: unknown })?.pubkey ?? "").trim(),
        };
      }
      const pubkeyNodeInfo = await pubkeyClient.rln.getNodeInfo();
      return {
        pubkey: String(pubkeyNodeInfo.pubkey || "").trim(),
      };
    }

    case "LIST_SWAP_STATUS": {
      const swapListClient = await ensureMakerClient(deps);
      if (!swapListClient.hasNode()) {
        return await executeRgbLnOperation(deps, "listSwaps");
      }
      return await swapListClient.rln.listSwaps();
    }

    case "GET_MAKER_ASSETS": {
      const makerAssetsClient = await ensureMakerClient(deps);
      return await makerAssetsClient.maker.listAssets();
    }

    case "LN_INVOICE": {
      const lnAmount = data.amt_msat ? Math.floor((data.amt_msat as number) / 1000) : 0;
      return await deps.protocolManager.createInvoice({
        amount: lnAmount,
        asset: data.asset_id as string | undefined,
        expirySeconds: data.expiry_sec as number | undefined,
      });
    }

    case "RGB_INVOICE":
      return await deps.protocolManager.createInvoice({
        amount: (data.amount as number) || 0,
        asset: data.asset_id as string | undefined,
      });

    case "BACKUP_RGB_NODE_FILE": {
      await deps.ensureAdapterConnected("RGB_LN");
      const config = kaleidoClientManager.getConfig();
      if (!config?.nodeUrl || config.transport === "nwc") {
        throw new ConfigurationError(
          "Connect an RGB Lightning node before creating a node backup file.",
          "RGB_LN",
        );
      }
      if (data.expectedTarget && data.expectedTarget !== rgbNodeBackupTarget(config.nodeUrl)) {
        throw new ConfigurationError(
          "The RGB node connection changed. Reopen the backup form.",
          "RGB_LN",
        );
      }

      const backupPath = String(data?.backupPath || "").trim();
      const password = String(data?.password || "");
      const lockBeforeBackup = data?.lockBeforeBackup !== false;

      if (!backupPath) throw new ValidationError("backupPath is required", "RGB_LN");
      if (!password) throw new ValidationError("password is required", "RGB_LN");

      const client = kaleidoClientManager.getClient();

      try {
        await client.rln.backup({
          backup_path: backupPath,
          password,
        });
      } catch (error) {
        if (!lockBeforeBackup || !isUnlockedNodeError(error)) {
          throw error;
        }

        await client.rln.lockWallet();
        await client.rln.backup({
          backup_path: backupPath,
          password,
        });
      }

      return {
        success: true,
        backupPath,
      };
    }

    case "DECODE_RGB_INVOICE": {
      // RGB-specific: resolve the connected RGB backing (node-less L1 preferred,
      // else RGB_LN) rather than the active adapter, which is usually SPARK for an
      // L1 wallet and can't decode an rgb: invoice.
      const adapter = await withRgbAdapter(deps);
      if (adapter.decodeRgbInvoice) {
        return await adapter.decodeRgbInvoice({ invoice: data.invoice as string });
      }
      return await deps.protocolManager.decodeInvoice(data.invoice as string);
    }

    case "SEND_BTC": {
      const btcAdapter = await withResolvedAdapter(
        deps,
        data?.protocol as ProtocolType | undefined,
      );
      if (!btcAdapter.sendBtcOnchain) {
        throw new CapabilityError(
          "On-chain send not supported by active protocol",
          btcAdapter.protocolName,
        );
      }
      const sendRequest = {
        address: data.address as string,
        amount: data.amountSat as number,
        feeRate: data.feeRate as number | undefined,
      };
      if (btcAdapter.protocolName === "LIQUID") {
        // An L-BTC send has the same one-shot risk as an asset send; its
        // outcome is judged by the Liquid guard, against the pre-send history.
        const sendLiquidBtc = btcAdapter.sendBtcOnchain.bind(btcAdapter);
        // Send-max is an explicit drain in the wdk (fee deducted from what
        // the recipient gets); a fixed amount is paid with the fee on top.
        // The route only answers the extension's own pages, and a drain is
        // bound to the reviewed amount: it goes out only while that is still
        // the whole balance.
        const sendMax = data.sendMax === true;
        return await withExclusiveSend("LIQUID", async () => {
          await assertNoUnresolvedLiquidOutcome(btcAdapter, LIQUID_LBTC_SEND_KEY);
          if (sendMax) {
            await assertLiquidDrainMatchesReview(
              btcAdapter,
              sendRequest.address,
              sendRequest.amount,
            );
          }
          const snapshot = await requireLiquidHistorySnapshot(btcAdapter);
          try {
            const sent = await sendLiquidBtc(
              (sendMax ? { ...sendRequest, sendMax: true } : sendRequest) as typeof sendRequest,
            );
            noteLiquidTransactionBroadcast(deps);
            await rememberOwnSpend(liquidSentTxid(sent));
            return sent;
          } catch (error) {
            await attachLiquidTransferVerdict(
              btcAdapter,
              error,
              LIQUID_LBTC_SEND_KEY,
              snapshot,
              sendRequest.amount,
            );
            throw error;
          }
        });
      }
      if (isBtcSendGuarded(btcAdapter.protocolName)) {
        // An accepted send that came back without a txid is a payment in the
        // mempool, not a failure to retry: recover the txid from the history
        // where it shows, and otherwise hold the account until it does.
        const sendGuardedBtc = btcAdapter.sendBtcOnchain.bind(btcAdapter);
        return await withExclusiveSend(btcAdapter.protocolName, async () => {
          await assertNoUnresolvedBtcOutcome(btcAdapter);
          const snapshot = await requireBtcHistorySnapshot(btcAdapter);
          try {
            const sent = await sendGuardedBtc(sendRequest);
            await rememberOwnSpend((sent as { txid?: string } | null)?.txid);
            return sent;
          } catch (error) {
            if (isMissingTxidError(error)) {
              const txid = await recoverSentTxid(btcAdapter, snapshot, sendRequest.amount);
              if (txid) {
                log.warn(
                  "[Background] SEND_BTC accepted without a txid; recovered it from history",
                  {
                    protocol: btcAdapter.protocolName,
                    txid,
                  },
                );
                await rememberOwnSpend(txid);
                // Recovered by matching, not reported by the node: the send
                // screen keeps the destination blocked and points at the
                // transaction to verify, never a confirmed payment.
                throw recoveredSendError(txid);
              }
            }
            await attachBtcTransferVerdict(btcAdapter, error, snapshot, sendRequest.amount);
            throw error;
          }
        });
      }
      return await btcAdapter.sendBtcOnchain(sendRequest);
    }

    case "SEND_ASSET": {
      const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
      const requestedAmount = Number(data.amount ?? getRgbAssignmentValue(data.assignment) ?? 0);
      const preflightUnspents =
        adapter.protocolName === "RGB_L1" && adapter.listRgbUnspents
          ? summarizeRgbUnspents(await adapter.listRgbUnspents().catch(() => null), data.assetId)
          : null;
      log.info("[Background] SEND_ASSET route", {
        requestedProtocol: data?.protocol,
        resolvedProtocol: adapter.protocolName,
        assetId: data.assetId,
        amount: requestedAmount,
        assignment: data.assignment,
        feeRate: data.feeRate,
        minConfirmations: data.minConfirmations,
        preflightUnspents,
        transportEndpointCount: Array.isArray(data.transportEndpoints)
          ? data.transportEndpoints.length
          : 0,
        hasWitnessData: Boolean(data.witnessData),
      });
      if (adapter.sendAsset) {
        const request = {
          assetId: data.assetId as string,
          amount: requestedAmount,
          recipientId: data.recipientId as string,
          invoice: data.invoice as string | undefined,
          assignment: (data.assignment as Record<string, unknown> | undefined) ?? undefined,
          transportEndpoints: data.transportEndpoints as string[] | undefined,
          feeRate: data.feeRate as number | undefined,
          witness_data: data.witnessData as Record<string, unknown> | undefined,
          donation: data.donation as boolean | undefined,
          minConfirmations: data.minConfirmations as number | undefined,
        };
        if (adapter.protocolName === "LIQUID") {
          // Liquid has no rgb-lib transfer ledger: the RGB verdict machine
          // reads its raw history as "unknown" forever and would block every
          // later send of the asset. Its outcome is judged against the
          // pre-send history instead.
          // L-BTC sent through this route and through SEND_BTC is one asset
          // with one hold, whichever id named it.
          const assetKey = isLiquidPolicyAsset(request.assetId)
            ? LIQUID_LBTC_SEND_KEY
            : request.assetId.toLowerCase();
          const sendLiquidAsset = adapter.sendAsset.bind(adapter);
          return await withExclusiveSend("LIQUID", async () => {
            await assertNoUnresolvedLiquidOutcome(adapter, assetKey);
            const snapshot = await requireLiquidHistorySnapshot(adapter);
            try {
              const sent = await sendLiquidAsset(request);
              noteLiquidTransactionBroadcast(deps);
              await rememberOwnSpend(liquidSentTxid(sent));
              return sent;
            } catch (error) {
              await attachLiquidTransferVerdict(adapter, error, assetKey, snapshot, request.amount);
              throw error;
            }
          });
        }
        // An earlier send of this asset with an unresolved outcome blocks a
        // new one until evidence lifts it.
        await assertNoUnresolvedOutcome(adapter, data.assetId as string);
        const isRgbSend = adapter.protocolName === "RGB_L1" || adapter.protocolName === "RGB_LN";
        try {
          const sent = await adapter.sendAsset(request);
          scheduleRgbL1VssBackup(deps.protocolManager);
          if (isRgbSend) void startRgbPendingSendsAlarm();
          return sent;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // Two RGB_L1 failures are cleared by failing expired/waiting
          // transfers (releases reserved allocations without spending BTC):
          // "Insufficient total assignments" (amount locked in unsettled
          // transfers) and "Insufficient allocations" (no free colorable UTXO
          // slot). Retry once after cleanup; a second failure propagates.
          const isInsufficientAssignments = message.includes("Insufficient total assignments");
          const isNoAllocationSlots = isNoColorableUtxosError(message);
          // Both are raised in rgb-lib's dry_run begin phase, so they cannot
          // have broadcast; the classifier gate keeps a widened string match
          // from widening what gets auto-retried.
          const classification = classifyTransferError(error);
          if (
            adapter.protocolName === "RGB_L1" &&
            canRetryWithoutCheck(classification) &&
            (isInsufficientAssignments || isNoAllocationSlots)
          ) {
            const maintenanceAdapter = adapter as typeof adapter & {
              failRgbTransfers?: (params?: {
                batchTransferIdx?: number | null;
                noAssetOnly?: boolean;
              }) => Promise<unknown>;
            };
            const cleanupResult = maintenanceAdapter.failRgbTransfers
              ? await maintenanceAdapter.failRgbTransfers({ noAssetOnly: false }).catch((err) => ({
                  error: err instanceof Error ? err.message : String(err),
                }))
              : { skipped: "failRgbTransfers unavailable" };
            const afterCleanupUnspents = adapter.listRgbUnspents
              ? summarizeRgbUnspents(
                  await adapter.listRgbUnspents().catch(() => null),
                  data.assetId,
                )
              : null;
            log.warn("[Background] RGB_L1 send failed (recoverable); retrying after cleanup", {
              reason: isInsufficientAssignments
                ? "insufficient-assignments"
                : "no-allocation-slots",
              assetId: data.assetId,
              requestedAmount,
              cleanupResult,
              preflightUnspents,
              afterCleanupUnspents,
            });
            // failRgbTransfers mutated RGB-L1 state (failed transfers, released
            // allocation slots), so back up regardless of whether the retry below
            // succeeds. Debounced, so it coalesces with the post-send backup.
            scheduleRgbL1VssBackup(deps.protocolManager);
            try {
              const sent = await adapter.sendAsset(request);
              scheduleRgbL1VssBackup(deps.protocolManager);
              void startRgbPendingSendsAlarm();
              return sent;
            } catch (retryError) {
              const retryMessage =
                retryError instanceof Error ? retryError.message : String(retryError);
              const diagnostic = {
                protocol: adapter.protocolName,
                assetId: data.assetId,
                requestedAmount,
                minConfirmations: data.minConfirmations,
                feeRate: data.feeRate,
                preflightUnspents,
                afterCleanupUnspents,
                cleanupResult,
              };
              const diagnosticError = new Error(
                `${retryMessage}\nRGB-L1 diagnostics: ${JSON.stringify(diagnostic)}`,
              );
              (diagnosticError as Error & { data?: unknown }).data = diagnostic;
              // The retry is the attempt that can get past sendEnd, so its
              // failure needs the same evidence-backed verdict as the first.
              await attachTransferVerdict(adapter, diagnosticError, data.assetId as string);
              throw diagnosticError;
            }
          }

          // Not a verified pre-broadcast failure — attach the evidence-backed
          // verdict. The helper only reads listTransfers; refreshTransfers
          // would broadcast a WaitingCounterparty transfer, turning a
          // diagnostic read into a send.
          await attachTransferVerdict(adapter, error, data.assetId as string);
          throw error;
        }
      }
      throw new CapabilityError(
        "Asset send not supported by active protocol",
        adapter.protocolName,
      );
    }

    case "LIST_TRANSFERS":
      return await deps.protocolManager.listTransactions({
        asset: data.assetId as string | undefined,
      });

    // ------------------------------------------------------------------
    // Orchestra (cross-chain swaps via Flashnet)
    // ------------------------------------------------------------------
    case "ORCHESTRA_SPARK_ROUTES":
      await assertFlashnetEnvironment();
      return orchestraClient.getSparkSwapRoutes();
    case "ORCHESTRA_SPARK_QUOTE":
    case "ORCHESTRA_SPARK_FUND":
    case "ORCHESTRA_SPARK_STATUS": {
      await assertFlashnetEnvironment();
      const adapter = await withProtocolAdapter(deps, "SPARK");
      if (action === "ORCHESTRA_SPARK_QUOTE")
        return prepareSparkSwap(adapter, data.sourceAsset as "BTC" | "USDB", data.amount as number);
      if (action === "ORCHESTRA_SPARK_FUND") return fundSparkSwap(adapter, data.quoteId as string);
      return refreshSparkSwap(adapter);
    }
    case "ORCHESTRA_GET_ROUTES": {
      return await orchestraClient.getRoutes();
    }
    case "ORCHESTRA_GET_ESTIMATE": {
      return await orchestraClient.getEstimate(data as unknown as orchestraClient.EstimateParams);
    }
    case "ORCHESTRA_CREATE_QUOTE": {
      return await orchestraClient.createQuote(
        data as unknown as orchestraClient.CreateQuoteParams,
      );
    }
    case "ORCHESTRA_GET_ORDER": {
      return await orchestraClient.getOrder(data.quoteId as string);
    }
    case "ORCHESTRA_SUBMIT_ORDER": {
      return await orchestraClient.submitOrder(
        data as unknown as orchestraClient.SubmitOrderParams,
      );
    }
    case "ORCHESTRA_GET_STATUS": {
      return await orchestraClient.getStatus(
        data as { id?: string; quoteId?: string; txHash?: string },
      );
    }

    // dApp permission management — popup-only via EXTENSION_INTERNAL_ACTIONS.
    case "GET_WEBAPP_PERMISSIONS": {
      const [origins, blocked, blockedAttempts, nwcConnections, connectBackoffs] =
        await Promise.all([
          getApprovedWebAppOrigins(),
          getBlockedWebAppOrigins(),
          getBlockedWebAppAttempts(),
          nwcGetConnections(),
          listConnectBackoffs(),
        ]);
      const approved = (await Promise.all(origins.map((o) => getOriginPermission(o)))).filter(
        (p): p is OriginPermission => p !== null,
      );
      return { approved, blocked, blockedAttempts, nwcConnections, connectBackoffs };
    }
    case "REVOKE_WEBAPP_ORIGIN": {
      const origin = String(data?.origin ?? "");
      await revokeWebAppOrigin(origin);
      await disconnectWebAppSessions(origin);
      await cancelConfirmationsForOrigin(origin);
      return { success: true };
    }
    case "BLOCK_WEBAPP_ORIGIN": {
      const origin = String(data?.origin ?? "");
      await blockWebAppOrigin(origin);
      await disconnectWebAppSessions(origin);
      await cancelConfirmationsForOrigin(origin);
      return { success: true };
    }
    case "UNBLOCK_WEBAPP_ORIGIN": {
      await unblockWebAppOrigin(String(data?.origin ?? ""));
      return { success: true };
    }
    case "CLEAR_CONNECT_BACKOFF": {
      await clearConnectBackoffs(String(data?.origin ?? ""));
      return { success: true };
    }
    case "SET_SPENDING_ALLOWANCE": {
      const origin = String(data?.origin ?? "");
      const assetId = String(data?.assetId ?? "");
      if (!origin || !assetId) throw new ValidationError("origin and assetId are required", "BTC");
      const limit = Number(data?.limit ?? 0);
      const windowMs = typeof data?.windowMs === "number" ? data.windowMs : undefined;
      await setSpendingAllowance(origin, assetId, limit, windowMs);
      return { success: true };
    }
    case "SET_WEBAPP_METHODS": {
      const origin = String(data?.origin ?? "");
      if (!origin) throw new ValidationError("origin is required", "BTC");
      // `methods: null` (or absent) resets the origin to full access.
      const methods = Array.isArray(data?.methods)
        ? (data.methods as unknown[]).filter((m): m is string => typeof m === "string")
        : null;
      await setOriginMethods(origin, methods);
      return { success: true };
    }
    case "CLEAR_NOSTR_CONSENT": {
      const origin = String(data?.origin ?? "");
      if (!origin) throw new ValidationError("origin is required", "BTC");
      await clearNostrConsent(origin);
      return { success: true };
    }
    case "SET_NOSTR_CONSENT": {
      const origin = String(data?.origin ?? "");
      if (!origin) throw new ValidationError("origin is required", "BTC");
      const consentInput = isRecord(data?.consent) ? data.consent : {};
      const sanitizeKinds = (value: unknown): number[] | undefined =>
        Array.isArray(value)
          ? value.filter(
              (kind): kind is number => Number.isInteger(kind) && kind >= 0 && kind <= 65535,
            )
          : undefined;
      const signKinds = sanitizeKinds(consentInput.signKinds);
      const blockedSignKinds = sanitizeKinds(consentInput.blockedSignKinds);
      const routineSignKinds = sanitizeKinds(consentInput.routineSignKinds);
      const opNames = ["nip04Encrypt", "nip04Decrypt", "nip44Encrypt", "nip44Decrypt"] as const;
      const blockedOpsInput = isRecord(consentInput.blockedOps)
        ? consentInput.blockedOps
        : undefined;
      const blockedOps: NostrConsent["blockedOps"] = {};
      if (blockedOpsInput) {
        for (const op of opNames) {
          if (blockedOpsInput[op] === true) blockedOps[op] = true;
        }
      }
      // `temp` (expiring allows) and `tempBlocked` (expiring denies) share one
      // shape: { signKinds?, ops?, expiresAt } — validate both identically.
      const parseTempBucket = (value: unknown): NostrConsent["temp"] | undefined => {
        const input = isRecord(value) ? value : undefined;
        const expiresAt =
          typeof input?.expiresAt === "number" && Number.isFinite(input.expiresAt)
            ? input.expiresAt
            : undefined;
        if (expiresAt === undefined) return undefined;
        const bucketSignKinds = sanitizeKinds(input?.signKinds);
        const bucketOps = Array.isArray(input?.ops)
          ? input.ops.filter(
              (op): op is string =>
                typeof op === "string" && (opNames as readonly string[]).includes(op),
            )
          : undefined;
        return {
          ...(bucketSignKinds ? { signKinds: bucketSignKinds } : {}),
          ...(bucketOps ? { ops: bucketOps } : {}),
          expiresAt,
        };
      };
      const temp = parseTempBucket(consentInput.temp);
      const tempBlocked = parseTempBucket(consentInput.tempBlocked);
      const consent: NostrConsent = {
        ...(consentInput.all === true ? { all: true } : {}),
        ...(signKinds ? { signKinds } : {}),
        ...(consentInput.nip04Encrypt === true ? { nip04Encrypt: true } : {}),
        ...(consentInput.nip04Decrypt === true ? { nip04Decrypt: true } : {}),
        ...(consentInput.nip44Encrypt === true ? { nip44Encrypt: true } : {}),
        ...(consentInput.nip44Decrypt === true ? { nip44Decrypt: true } : {}),
        ...(blockedSignKinds ? { blockedSignKinds } : {}),
        ...(Object.keys(blockedOps).length > 0 ? { blockedOps } : {}),
        ...(temp ? { temp } : {}),
        ...(tempBlocked ? { tempBlocked } : {}),
        ...(routineSignKinds ? { routineSignKinds } : {}),
        ...(consentInput.schnorr === true ? { schnorr: true } : {}),
      };
      await setNostrConsent(origin, consent);
      return { success: true };
    }
    case "SET_NOSTR_CONSENT_PRESET": {
      const origin = String(data?.origin ?? "");
      if (!origin) throw new ValidationError("origin is required", "BTC");
      const preset = data?.preset;
      if (preset !== "reasonable" && preset !== "paranoid") {
        throw new ValidationError("preset must be one of reasonable|paranoid", "BTC");
      }
      await setNostrConsentPreset(
        origin,
        preset as NostrConsentPreset,
        activeNostrPubkey(await getSessionMnemonic()),
      );
      return { success: true };
    }

    default:
      return UNHANDLED_ROUTE_MESSAGE;
  }
}

function isAbortedIndexedDbTransaction(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /IndexedDB \w+ error/.test(message) && /AbortError|transaction was aborted/.test(message);
}
