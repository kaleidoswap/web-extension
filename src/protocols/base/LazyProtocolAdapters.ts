import type { InstantOfferAdapter } from "@/protocols/rgb-l1/instant-offers";
import type { LiquidPsetFunder } from "@/protocols/liquid/pset-types";
import type { RgbHtlcFunder, RgbHtlcWallet } from "@/protocols/rgb-l1/htlc-types";
import type { RgbL1DappExtensions } from "../rgb-l1/dapp-extensions";
import type { RgbMintReceiptWallet, RgbReceivedMintReceipt } from "../rgb-l1/received-mint";
import type { RgbBurnRequest, RgbBurnWallet } from "../rgb-l1/burn-wallet";
import type { IProtocolAdapter, ProtocolConfig } from "./IProtocolAdapter";
import { decodeBolt11Invoice } from "@kaleidoswap/wallet-engine";
import type { RgbPsbtSummary, RgbReceivedMint } from "@kaleidoswap/wallet-engine";
import { listSparkLightningRequests, type SparkLightningRequest } from "../nostr/nwc-spark";
import type {
  Address,
  ConnectionInfo,
  DecodedInvoice,
  Invoice,
  InvoiceRequest,
  KeysendRequest,
  Layer,
  NodeInfo,
  PaymentRequest,
  PaymentResult,
  PaymentStatus,
  ProtocolType,
  Quote,
  QuoteRequest,
  SwapResult,
  TransactionFilter,
  UnifiedAsset,
  UnifiedTransaction,
} from "../types/base";
import { ProtocolError } from "../types/base";
import { PROTOCOL_CAPABILITIES } from "../protocol-capabilities";
import type { ProtocolCapability } from "../protocol-capabilities";
import { RgbAdapter } from "../rgb/adapter";
import { SparkAdapter } from "../spark/adapter";
import { loadLiquidIssuedAssets, rememberLiquidIssuedAsset } from "../liquid/issued-assets";
import { createLiquidOutputSecretsStore } from "@/protocols/liquid/output-secrets-store";
import { ArkadeAdapter } from "../arkade/adapter";
import type { ArkadeConfig } from "../types/arkade";
import { loadRgbL1WasmAdapter } from "../rgb-l1/wasm-loader";
import { loadLiquidWasmAdapter } from "../liquid/wasm-loader";
import { loadBarkWasmAdapter } from "../bark/wasm-loader";
// NOTE: Spark/Arkade WDK adapters are deliberately NOT used — their key
// derivation is incompatible with the ecosystem wallets (see the SPARK/ARKADE
// loader comments below). Only the RGB_LN WDK adapter remains in use.
import { RlnWdkAdapter } from "@kaleidoswap/wallet-engine/adapters/wdk";
import { WALLET_ENGINE_BACKEND } from "@/lib/runtime/wallet-engine-backend";
import { ARKADE_ESPLORA_URLS, inferArkadeNetwork } from "@/lib/config";
import { log } from "@/lib/log";
import { reachableRgbL1Indexer } from "@/lib/rgb-l1-indexer";
import { supportedCollectibleSchemas } from "@/protocols/rgb-l1/collectibles";
import {
  NO_INTENTS_LOCK,
  excludeIntentsLock,
  intentsLockedSats,
  type IntentsLockedSats,
  type IntentsLockup,
} from "@/lib/intents/locked-balance";

type AdapterLoader = (config?: ProtocolConfig) => Promise<IProtocolAdapter>;
type AdapterSelector = (config: ProtocolConfig) => string;

abstract class BaseLazyProtocolAdapter implements IProtocolAdapter {
  readonly version = "1.0.0";

  /**
   * Static native capability manifest. Resolved from the shared
   * manifest keyed by protocol name, so it's available without loading the
   * underlying adapter.
   */
  readonly capabilities: readonly ProtocolCapability[];

  private adapter: IProtocolAdapter | null = null;
  private adapterPromise: Promise<IProtocolAdapter> | null = null;
  private adapterSelection: string | null = null;

  protected constructor(
    readonly protocolName: ProtocolType,
    readonly supportedLayers: Layer[],
    private readonly loader: AdapterLoader,
    private readonly defaultSwapSupport: boolean,
    private readonly selector?: AdapterSelector,
  ) {
    this.capabilities = PROTOCOL_CAPABILITIES[protocolName] ?? [];
  }

  /**
   * Which of `names` the loaded engine adapter does not implement. For
   * capabilities a lazy wrapper forwards by hand, whose own forwarder always
   * exists and so says nothing about the engine behind it.
   */
  async missingMethods(names: readonly string[]): Promise<string[]> {
    const adapter = (await this.getAdapter()) as unknown as Record<string, unknown>;
    return names.filter((name) => typeof adapter[name] !== "function");
  }

  protected async getAdapter(config?: ProtocolConfig): Promise<IProtocolAdapter> {
    if (this.adapter) {
      return this.adapter;
    }
    if (!this.adapterPromise) {
      this.adapterSelection = config && this.selector ? this.selector(config) : null;
      this.adapterPromise = this.loader(config)
        .then((adapter) => {
          this.adapter = adapter;
          return adapter;
        })
        .catch((error) => {
          this.adapterPromise = null;
          this.adapterSelection = null;
          throw error;
        });
    }
    return this.adapterPromise;
  }

  protected getLoadedAdapter(): IProtocolAdapter | null {
    return this.adapter;
  }

  protected async requireCapability<K extends keyof IProtocolAdapter>(
    capability: K,
  ): Promise<NonNullable<IProtocolAdapter[K]>> {
    const adapter = await this.getAdapter();
    const method = adapter[capability];
    if (!method) {
      throw new ProtocolError(
        `${String(capability)} not supported by ${this.protocolName}`,
        this.protocolName,
        "NOT_SUPPORTED",
      );
    }
    return (method as (...args: never[]) => unknown).bind(adapter) as NonNullable<
      IProtocolAdapter[K]
    >;
  }

  async connect(config: ProtocolConfig): Promise<void> {
    const selection = this.selector?.(config);
    if (selection && this.adapterPromise && selection !== this.adapterSelection) {
      await (await this.adapterPromise).disconnect();
      this.adapter = null;
      this.adapterPromise = null;
      this.adapterSelection = null;
    }
    await (await this.getAdapter(config)).connect(config);
  }

  async disconnect(): Promise<void> {
    if (!this.adapter && !this.adapterPromise) {
      return;
    }
    await (await this.getAdapter()).disconnect();
  }

  isConnected(): boolean {
    return this.getLoadedAdapter()?.isConnected() ?? false;
  }

  async getConnectionInfo(): Promise<ConnectionInfo> {
    return await (await this.getAdapter()).getConnectionInfo();
  }

  async listAssets(): Promise<UnifiedAsset[]> {
    return await (await this.getAdapter()).listAssets();
  }

  async getAsset(assetId: string): Promise<UnifiedAsset> {
    return await (await this.getAdapter()).getAsset(assetId);
  }

  async getAssetBalance(assetId: string): Promise<UnifiedAsset["balance"]> {
    return await (await this.getAdapter()).getAssetBalance(assetId);
  }

  async refreshBalances(): Promise<void> {
    await (await this.getAdapter()).refreshBalances();
  }

  async listTransactions(filter?: TransactionFilter): Promise<UnifiedTransaction[]> {
    return await (await this.getAdapter()).listTransactions(filter);
  }

  async getTransaction(txId: string, assetId?: string): Promise<UnifiedTransaction> {
    return await (await this.getAdapter()).getTransaction(txId, assetId);
  }

  async createInvoice(request: InvoiceRequest): Promise<Invoice> {
    return await (await this.getAdapter()).createInvoice(request);
  }

  async decodeInvoice(invoice: string): Promise<DecodedInvoice> {
    return await (await this.getAdapter()).decodeInvoice(invoice);
  }

  async sendPayment(request: PaymentRequest): Promise<PaymentResult> {
    return await (await this.getAdapter()).sendPayment(request);
  }

  async getPaymentStatus(paymentHash: string): Promise<PaymentStatus> {
    return await (await this.getAdapter()).getPaymentStatus(paymentHash);
  }

  async getReceiveAddress(assetId?: string): Promise<Address> {
    return await (await this.getAdapter()).getReceiveAddress(assetId);
  }

  async getNodeInfo(): Promise<NodeInfo> {
    return await (await this.getAdapter()).getNodeInfo();
  }

  async getBtcBalance(): Promise<{ confirmed: number; unconfirmed: number; total: number }> {
    return await (await this.getAdapter()).getBtcBalance();
  }

  async listChannels(): Promise<unknown[]> {
    return await (await this.getAdapter()).listChannels();
  }

  async listPayments(): Promise<unknown> {
    return await (await this.getAdapter()).listPayments();
  }

  async listTransfers(options?: { asset_id?: string }): Promise<unknown> {
    return await (await this.getAdapter()).listTransfers(options);
  }

  supportsSwaps(): boolean {
    return this.getLoadedAdapter()?.supportsSwaps() ?? this.defaultSwapSupport;
  }

  async getSwapQuote(request: QuoteRequest): Promise<Quote> {
    return await (
      await this.requireCapability("getSwapQuote")
    )(request);
  }

  async executeSwap(quote: Quote): Promise<SwapResult> {
    return await (
      await this.requireCapability("executeSwap")
    )(quote);
  }

  async getSwapStatus(swapId: string): Promise<SwapResult> {
    return await (
      await this.requireCapability("getSwapStatus")
    )(swapId);
  }

  async executeProtocolOperation(operation: string, params: unknown): Promise<unknown> {
    return await (
      await this.requireCapability("executeProtocolOperation")
    )(operation, params);
  }
}

export class LazyRgbAdapter extends BaseLazyProtocolAdapter {
  constructor() {
    super(
      "RGB_LN",
      ["RGB_L1", "RGB_LN", "BTC_L1", "BTC_LN"],
      async (config) =>
        WALLET_ENGINE_BACKEND === "wdk" &&
        (config as (ProtocolConfig & { transport?: string }) | undefined)?.transport !== "nwc"
          ? new RlnWdkAdapter()
          : new RgbAdapter(),
      // Pre-load default is `false` — only the loaded adapter knows whether a
      // maker URL is configured. The UI must not optimistically show a Swap
      // entry point that errors at quote time.
      false,
      (config) =>
        WALLET_ENGINE_BACKEND === "wdk" &&
        (config as ProtocolConfig & { transport?: string }).transport !== "nwc"
          ? "wdk"
          : "rgb",
    );
  }

  async createRgbInvoice(params: Record<string, unknown>): Promise<unknown> {
    return await (
      await this.requireCapability("createRgbInvoice")
    )(params);
  }

  async decodeRgbInvoice(params: Record<string, unknown>): Promise<unknown> {
    return await (
      await this.requireCapability("decodeRgbInvoice")
    )(params);
  }

  async createRgbUtxos(params: {
    num?: number;
    size?: number;
    feeRate?: number;
    upTo?: boolean;
  }): Promise<{ success: boolean }> {
    return await (
      await this.requireCapability("createRgbUtxos")
    )(params);
  }

  async listRgbUnspents(): Promise<
    Awaited<ReturnType<NonNullable<IProtocolAdapter["listRgbUnspents"]>>>
  > {
    return await (
      await this.requireCapability("listRgbUnspents")
    )();
  }

  async estimateRgbFee(blocks: number): Promise<{ fee_rate: number }> {
    return await (
      await this.requireCapability("estimateRgbFee")
    )(blocks);
  }

  async getRgbDetailedBalance(): Promise<
    Awaited<ReturnType<NonNullable<IProtocolAdapter["getRgbDetailedBalance"]>>>
  > {
    return await (
      await this.requireCapability("getRgbDetailedBalance")
    )();
  }

  async getInvoiceStatus(params: { invoice: string }): Promise<unknown> {
    return await (
      await this.requireCapability("getInvoiceStatus")
    )(params);
  }

  async sendAsset(params: Record<string, unknown>): Promise<unknown> {
    return await (
      await this.requireCapability("sendAsset")
    )(params);
  }

  async sendBtcOnchain(params: {
    address: string;
    amount: number;
    feeRate?: number;
  }): Promise<unknown> {
    return await (
      await this.requireCapability("sendBtcOnchain")
    )(params);
  }

  async payKeysend(request: KeysendRequest): Promise<PaymentResult> {
    return await (
      await this.requireCapability("payKeysend")
    )(request);
  }
}

/**
 * Node-less RGB on Bitcoin L1, backed by the engine's `RgbLibWasmAdapter`
 * (rgb-lib WASM + IndexedDB). Distinct from `LazyRgbAdapter` (RGB_LN, RLN
 * node-backed): RGB-L1 has BTC + RGB on-chain only — no Lightning, channels, or
 * swaps. The ~13 MB wasm loads lazily on first use via `loadRgbL1WasmAdapter`.
 */
/**
 * rgb-lib-wasm returns an allocation's `assignment` as its raw enum — a
 * `{ Fungible: <bigint> }` object or the unit string "Any". The BigInt can't
 * cross the SW→popup structured-clone boundary ("Could not serialize message"),
 * and its shape differs from the `{ type, value }` the UI + the RLN path use.
 * Normalize both problems away.
 */
function normalizeRgbAssignment(a: unknown): { type: string; value: number } | null {
  if (a == null) return null;
  if (typeof a === "string") return { type: a, value: 0 };
  if (typeof a === "object") {
    const o = a as Record<string, unknown>;
    if (o.Fungible != null) return { type: "Fungible", value: Number(o.Fungible) };
    if ("Any" in o) return { type: "Any", value: 0 };
    if (typeof o.type === "string") return { type: o.type, value: Number(o.value ?? 0) };
  }
  return null;
}

export class LazyRgbL1Adapter extends BaseLazyProtocolAdapter {
  constructor() {
    super("RGB_L1", ["RGB_L1", "BTC_L1"], () => loadRgbL1WasmAdapter(), false);
  }

  async connect(config: ProtocolConfig): Promise<void> {
    const { network, indexerUrl } = config as { network?: unknown; indexerUrl?: unknown };
    if (typeof network !== "string" || typeof indexerUrl !== "string") {
      return super.connect(config);
    }
    await super.connect({
      ...config,
      indexerUrl: await reachableRgbL1Indexer(network, indexerUrl),
    } as ProtocolConfig);
  }

  async failRgbTransfers(params?: {
    batchTransferIdx?: number | null;
    noAssetOnly?: boolean;
  }): Promise<unknown> {
    const adapter = (await this.getAdapter()) as IProtocolAdapter & {
      failRgbTransfers?: (params?: {
        batchTransferIdx?: number | null;
        noAssetOnly?: boolean;
      }) => Promise<unknown>;
    };
    if (!adapter.failRgbTransfers) {
      throw new ProtocolError(
        "failRgbTransfers not supported by RGB_L1",
        "RGB_L1",
        "NOT_SUPPORTED",
      );
    }
    return adapter.failRgbTransfers(params);
  }

  /**
   * Full scan of both keychains, then save the store. For the consistency
   * repair only (see background/rgb-l1-repair.ts): the engine keeps these
   * steps private, so they are reached by name and refused when absent.
   */
  async rescanAndSaveRgbL1Store(): Promise<void> {
    const adapter = (await this.getAdapter()) as unknown as {
      syncWallet?: (strategy: "FullScan") => Promise<void>;
      flushState?: () => Promise<void>;
    };
    if (typeof adapter.syncWallet !== "function" || typeof adapter.flushState !== "function") {
      throw new ProtocolError(
        "This RGB engine cannot rescan its wallet store",
        "RGB_L1",
        "NOT_SUPPORTED",
      );
    }
    await adapter.syncWallet("FullScan");
    await adapter.flushState();
  }

  async deleteRgbTransfers(params: {
    batchTransferIdx: number;
    noAssetOnly: boolean;
  }): Promise<unknown> {
    const adapter = (await this.getAdapter()) as IProtocolAdapter & {
      deleteRgbTransfers?: (p: typeof params) => Promise<unknown>;
    };
    if (!adapter.deleteRgbTransfers)
      throw new ProtocolError(
        "Deleting failed RGB transfers is unavailable",
        "RGB_L1",
        "NOT_SUPPORTED",
      );
    return adapter.deleteRgbTransfers(params);
  }

  // window.rgb extensions attached in rgb-l1/wasm-loader.ts — hand-written
  // forwarders for the same reason as failRgbTransfers.
  private async dappExtension<K extends keyof RgbL1DappExtensions>(
    name: K,
  ): Promise<RgbL1DappExtensions[K]> {
    const adapter = (await this.getAdapter()) as IProtocolAdapter & Partial<RgbL1DappExtensions>;
    const fn = adapter[name];
    if (typeof fn !== "function") {
      throw new ProtocolError(`${name} not supported by RGB_L1`, "RGB_L1", "NOT_SUPPORTED");
    }
    return fn as RgbL1DappExtensions[K];
  }

  // HTLC claim surface (wallet-engine IRgbHtlcOperations) for USDT-RGB
  // reverse swaps. Not on IProtocolAdapter, so forwarded by hand like the rest.
  private async htlc(name: string, args: unknown[]): Promise<unknown> {
    const adapter = (await this.getAdapter()) as unknown as Record<string, unknown>;
    const fn = adapter[name];
    if (typeof fn !== "function") {
      throw new ProtocolError(`${name} not supported by RGB_L1`, "RGB_L1", "NOT_SUPPORTED");
    }
    return (fn as (...a: unknown[]) => Promise<unknown>).apply(adapter, args);
  }

  acceptRgbHtlcLock: RgbHtlcWallet["acceptRgbHtlcLock"] = (params) =>
    this.htlc("acceptRgbHtlcLock", [params]) as ReturnType<RgbHtlcWallet["acceptRgbHtlcLock"]>;

  rgbHtlcPayoutAddress: RgbHtlcWallet["rgbHtlcPayoutAddress"] = (params) =>
    this.htlc("rgbHtlcPayoutAddress", [params]) as ReturnType<
      RgbHtlcWallet["rgbHtlcPayoutAddress"]
    >;

  prepareRgbHtlcSpend: RgbHtlcWallet["prepareRgbHtlcSpend"] = (params) =>
    this.htlc("prepareRgbHtlcSpend", [params]) as ReturnType<RgbHtlcWallet["prepareRgbHtlcSpend"]>;

  getRgbHtlcOperation: RgbHtlcWallet["getRgbHtlcOperation"] = (txid) =>
    this.htlc("getRgbHtlcOperation", [txid]) as ReturnType<RgbHtlcWallet["getRgbHtlcOperation"]>;

  listRgbHtlcOperationsSpending: RgbHtlcWallet["listRgbHtlcOperationsSpending"] = (outpoint) =>
    this.htlc("listRgbHtlcOperationsSpending", [outpoint]) as ReturnType<
      RgbHtlcWallet["listRgbHtlcOperationsSpending"]
    >;

  markRgbHtlcBroadcast: RgbHtlcWallet["markRgbHtlcBroadcast"] = (operationId) =>
    this.htlc("markRgbHtlcBroadcast", [operationId]) as Promise<void>;

  applyRgbHtlcOperation: RgbHtlcWallet["applyRgbHtlcOperation"] = (operationId) =>
    this.htlc("applyRgbHtlcOperation", [operationId]) as Promise<void>;

  provideRgbHtlcReceive: RgbHtlcWallet["provideRgbHtlcReceive"] = (params) =>
    this.htlc("provideRgbHtlcReceive", [params]) as ReturnType<
      RgbHtlcWallet["provideRgbHtlcReceive"]
    >;

  abortRgbHtlcOperation: RgbHtlcWallet["abortRgbHtlcOperation"] = (operationId) =>
    this.htlc("abortRgbHtlcOperation", [operationId]) as Promise<void>;

  fundRgbHtlcLock: RgbHtlcFunder["fundRgbHtlcLock"] = (params) =>
    this.htlc("fundRgbHtlcLock", [params]) as ReturnType<RgbHtlcFunder["fundRgbHtlcLock"]>;

  rgbHtlcLockConsignment: RgbHtlcFunder["rgbHtlcLockConsignment"] = (params) =>
    this.htlc("rgbHtlcLockConsignment", [params]) as ReturnType<
      RgbHtlcFunder["rgbHtlcLockConsignment"]
    >;

  // Instant offers (wallet-engine IRgbInstantOfferOperations), forwarded like the HTLC calls.
  async supportsInstantOffers(): Promise<boolean> {
    const adapter = (await this.getAdapter()) as unknown as Record<string, unknown>;
    return (
      typeof adapter.createInstantOffer === "function" &&
      typeof adapter.beginInstantOfferPurchase === "function"
    );
  }

  getInstantOfferCapacity: InstantOfferAdapter["getInstantOfferCapacity"] = (p) =>
    this.htlc("getInstantOfferCapacity", [p]) as ReturnType<
      InstantOfferAdapter["getInstantOfferCapacity"]
    >;

  prepareInstantOfferOutput: InstantOfferAdapter["prepareInstantOfferOutput"] = (p) =>
    this.htlc("prepareInstantOfferOutput", [p]) as ReturnType<
      InstantOfferAdapter["prepareInstantOfferOutput"]
    >;

  createInstantOffer: InstantOfferAdapter["createInstantOffer"] = (p) =>
    this.htlc("createInstantOffer", [p]) as ReturnType<InstantOfferAdapter["createInstantOffer"]>;

  getInstantOffer: InstantOfferAdapter["getInstantOffer"] = (offerId) =>
    this.htlc("getInstantOffer", [offerId]) as ReturnType<InstantOfferAdapter["getInstantOffer"]>;

  cancelInstantOffer: InstantOfferAdapter["cancelInstantOffer"] = (p) =>
    this.htlc("cancelInstantOffer", [p]) as ReturnType<InstantOfferAdapter["cancelInstantOffer"]>;

  beginInstantOfferPurchase: InstantOfferAdapter["beginInstantOfferPurchase"] = (p) =>
    this.htlc("beginInstantOfferPurchase", [p]) as ReturnType<
      InstantOfferAdapter["beginInstantOfferPurchase"]
    >;

  completeInstantOfferPurchase: InstantOfferAdapter["completeInstantOfferPurchase"] = (p) =>
    this.htlc("completeInstantOfferPurchase", [p]) as ReturnType<
      InstantOfferAdapter["completeInstantOfferPurchase"]
    >;

  abortInstantOfferPurchase: InstantOfferAdapter["abortInstantOfferPurchase"] = (purchaseId) =>
    this.htlc("abortInstantOfferPurchase", [purchaseId]) as Promise<void>;

  async listRgbWalletUtxos(): ReturnType<RgbL1DappExtensions["listRgbWalletUtxos"]> {
    return (await this.dappExtension("listRgbWalletUtxos"))();
  }

  async refreshRgbTransfers(
    assetId?: string,
  ): ReturnType<RgbL1DappExtensions["refreshRgbTransfers"]> {
    return (await this.dappExtension("refreshRgbTransfers"))(assetId);
  }

  async getRgbAssetMetadataRaw(assetId: string): Promise<Record<string, unknown>> {
    return (await this.dappExtension("getRgbAssetMetadataRaw"))(assetId);
  }

  async signRgbPsbt(psbtBase64: string): Promise<string> {
    return (await this.dappExtension("signRgbPsbt"))(psbtBase64);
  }

  async finalizeRgbPsbt(psbtBase64: string): Promise<string> {
    return (await this.dappExtension("finalizeRgbPsbt"))(psbtBase64);
  }

  /**
   * Forward NIA issuance to the concrete wasm adapter.
   *
   * `issueAssetNia` is an augmentation attached in rgb-l1/wasm-loader.ts rather
   * than a member of IProtocolAdapter, so it cannot go through
   * `requireCapability` — same reason failRgbTransfers above is hand-written.
   *
   * Without this forwarder the method is unreachable through the facade:
   * RGB_ISSUE_ASSET (background/messages.ts) and RGB_ISSUE_ASSET_INTERNAL
   * (background/routes.ts) both look for it here, always found nothing, and
   * reported issuance as unsupported — so `window.rgb.issueAsset` could never
   * reach its consent dialog, and getInfo().methods never advertised it.
   */
  async issueAssetNia(params: {
    ticker: string;
    name: string;
    precision: number;
    amounts: number[];
  }): Promise<Record<string, unknown>> {
    const adapter = (await this.getAdapter()) as IProtocolAdapter & {
      issueAssetNia?: (p: {
        ticker: string;
        name: string;
        precision: number;
        amounts: number[];
      }) => Promise<Record<string, unknown>>;
    };
    if (!adapter.issueAssetNia) {
      throw new ProtocolError("issueAssetNia not supported by RGB_L1", "RGB_L1", "NOT_SUPPORTED");
    }
    return adapter.issueAssetNia(params);
  }

  /** The collectible schemas the loaded wasm wallet can issue (UDA/CFA), forwarded like issueAssetNia. */
  async collectibleIssueSchemas(): Promise<Array<"uda" | "cfa">> {
    return supportedCollectibleSchemas(await this.getAdapter());
  }

  async issueAssetUda(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.forwardCollectible("issueAssetUda", params);
  }

  async issueAssetCfa(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.forwardCollectible("issueAssetCfa", params);
  }

  async getAssetMedia(digest: string): Promise<Uint8Array | null> {
    const adapter = (await this.getAdapter()) as {
      getAssetMedia?: (d: string) => Promise<Uint8Array | null>;
    };
    return typeof adapter.getAssetMedia === "function" ? adapter.getAssetMedia(digest) : null;
  }

  private async forwardCollectible(
    method: "issueAssetUda" | "issueAssetCfa",
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const adapter = (await this.getAdapter()) as unknown as Record<
      string,
      ((p: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined
    >;
    const fn = adapter[method];
    if (typeof fn !== "function") {
      throw new ProtocolError(`${method} not supported by RGB_L1`, "RGB_L1", "NOT_SUPPORTED");
    }
    return fn.call(adapter, params);
  }

  async createRgbInvoice(params: Record<string, unknown>): Promise<unknown> {
    return await (
      await this.requireCapability("createRgbInvoice")
    )(params);
  }

  async decodeRgbInvoice(params: Record<string, unknown>): Promise<unknown> {
    return await (
      await this.requireCapability("decodeRgbInvoice")
    )(params);
  }

  async createRgbUtxos(params: {
    num?: number;
    size?: number;
    feeRate?: number;
    upTo?: boolean;
  }): Promise<{ success: boolean }> {
    return await (
      await this.requireCapability("createRgbUtxos")
    )(params);
  }

  // The UTXO-management UI, the blinded-receive colorable-UTXO count, and the
  // create-UTXO modal's fee/balance hints are all protocol-neutral (routed via
  // `withRgbAdapter`). The underlying wasm `RgbLibWasmAdapter` implements these,
  // so forward them just like `LazyRgbAdapter` (RGB_LN) does — otherwise the
  // shared UI dead-ends with a CapabilityError on the node-less L1 backing.
  async listRgbUnspents(): Promise<
    Awaited<ReturnType<NonNullable<IProtocolAdapter["listRgbUnspents"]>>>
  > {
    const res = await (await this.requireCapability("listRgbUnspents"))();
    // Make the result structured-clone-safe (no BigInt) + normalize the wasm
    // assignment enum to { type, value } before it crosses the SW boundary —
    // otherwise the popup gets "Could not serialize message".
    return {
      unspents: (res?.unspents ?? []).map((u) => {
        const raw = u as {
          utxo: { outpoint: string; btc_amount?: number; colorable?: boolean };
          rgb_allocations?: Array<{
            asset_id?: string | null;
            assignment?: unknown;
            settled?: boolean;
          }>;
          pending_blinded?: number;
          pendingBlinded?: number;
        };
        return {
          utxo: {
            outpoint: raw.utxo.outpoint,
            btc_amount: Number(raw.utxo.btc_amount ?? 0),
            colorable: Boolean(raw.utxo.colorable),
          },
          rgb_allocations: (raw.rgb_allocations ?? []).map((a) => ({
            asset_id: a.asset_id ?? null,
            assignment: normalizeRgbAssignment(a.assignment),
            settled: Boolean(a.settled),
          })),
          pending_blinded: Number(raw.pending_blinded ?? raw.pendingBlinded ?? 0),
        };
      }),
    };
  }

  async estimateRgbFee(blocks: number): Promise<{ fee_rate: number }> {
    return await (
      await this.requireCapability("estimateRgbFee")
    )(blocks);
  }

  async getRgbDetailedBalance(): Promise<
    Awaited<ReturnType<NonNullable<IProtocolAdapter["getRgbDetailedBalance"]>>>
  > {
    return await (
      await this.requireCapability("getRgbDetailedBalance")
    )();
  }

  /**
   * The engine's RgbLibWasmAdapter.sendAsset reads `token`/`recipient`, but the
   * shared SEND_ASSET route (and the RGB_LN adapter) speak `assetId`/`recipientId`.
   * Remap here so a node-less L1 asset send actually populates the rgb-lib
   * recipient map instead of `{ undefined: [...] }`.
   */
  async sendAsset(params: Record<string, unknown>): Promise<unknown> {
    const fn = await this.requireCapability("sendAsset");
    const normalizedParams: Record<string, unknown> = {
      ...params,
      token: params.token ?? params.assetId,
      recipient: params.recipient ?? params.recipientId,
      // Engine's RgbLibWasmAdapter reads camelCase `witnessData`; the SEND_ASSET
      // route forwards `witness_data`. Map it so witness-invoice sends carry the
      // recipient-UTXO amount instead of silently degrading to a blinded send.
      witnessData: params.witnessData ?? params.witness_data,
    };
    log.info("[RGB-L1] sendAsset normalized params", {
      assetId: normalizedParams.assetId,
      token: normalizedParams.token,
      amount: normalizedParams.amount,
      assignment: normalizedParams.assignment,
      feeRate: normalizedParams.feeRate,
      minConfirmations: normalizedParams.minConfirmations,
      transportEndpointCount: Array.isArray(normalizedParams.transportEndpoints)
        ? normalizedParams.transportEndpoints.length
        : 0,
      hasWitnessData: Boolean(normalizedParams.witnessData),
    });
    try {
      const result = await fn(normalizedParams);
      log.info("[RGB-L1] sendAsset success", { assetId: normalizedParams.assetId });
      return result;
    } catch (error) {
      log.error("[RGB-L1] sendAsset failed", {
        assetId: normalizedParams.assetId,
        amount: normalizedParams.amount,
        feeRate: normalizedParams.feeRate,
        minConfirmations: normalizedParams.minConfirmations,
        error,
      });
      throw error;
    }
  }

  async sendBtcOnchain(params: {
    address: string;
    amount: number;
    feeRate?: number;
  }): Promise<unknown> {
    return await (
      await this.requireCapability("sendBtcOnchain")
    )(params);
  }

  // Backup / VSS — RGB is stateful, so wallet state is backed up after every
  // settled transfer. The wasm adapter (beta.30) implements these; forward them
  // so the extension's backup trigger + Settings UI reach the node-less wallet.
  async backup(password: string): Promise<Uint8Array> {
    return await (
      await this.requireCapability("backup")
    )(password);
  }

  async restoreBackup(params: { backupBytes: Uint8Array; password: string }): Promise<void> {
    return await (
      await this.requireCapability("restoreBackup")
    )(params);
  }

  async backupInfo(): Promise<{ required: boolean }> {
    return await (
      await this.requireCapability("backupInfo")
    )();
  }

  async configureVssBackup(params: {
    serverUrl: string;
    storeId: string;
    signingKeyHex: string;
  }): Promise<void> {
    return await (
      await this.requireCapability("configureVssBackup")
    )(params);
  }

  async disableVssBackup(): Promise<void> {
    return await (
      await this.requireCapability("disableVssBackup")
    )();
  }

  async vssBackup(): Promise<{ serverVersion: number | null }> {
    return await (
      await this.requireCapability("vssBackup")
    )();
  }

  async vssBackupInfo(): Promise<{
    backupExists: boolean;
    serverVersion: number | null;
    backupRequired: boolean;
  }> {
    return await (
      await this.requireCapability("vssBackupInfo")
    )();
  }

  async vssRestoreBackup(): Promise<void> {
    return await (
      await this.requireCapability("vssRestoreBackup")
    )();
  }

  /** The checked BFA mint received on `recipientId`, or null (see asRgbMintOperations). */
  async getReceivedMint(recipientId: string): Promise<RgbReceivedMint | null> {
    return await (
      await this.requireCapability("getReceivedMint")
    )(recipientId);
  }

  /** Whether the engine burns BFA assets and reads the burn's proof (WebRGB burnAsset). */
  async supportsBurns(): Promise<boolean> {
    const adapter = (await this.getAdapter()) as unknown as RgbBurnWallet;
    return (
      typeof adapter.burnRgbAsset === "function" &&
      typeof adapter.previewBurnRgbAsset === "function" &&
      typeof adapter.getRgbBurnConsignment === "function"
    );
  }

  async previewBurnRgbAsset(params: RgbBurnRequest): Promise<RgbPsbtSummary> {
    return await (
      await this.requireBurns()
    ).previewBurnRgbAsset!(params);
  }

  async burnRgbAsset(params: RgbBurnRequest): Promise<{ txid: string; batchTransferIdx?: number }> {
    return await (
      await this.requireBurns()
    ).burnRgbAsset!(params);
  }

  async getRgbBurnConsignment(params: {
    assetId: string;
    txid: string;
  }): Promise<Uint8Array | null> {
    return await (
      await this.requireBurns()
    ).getRgbBurnConsignment!(params);
  }

  private async requireBurns(): Promise<RgbBurnWallet> {
    const adapter = (await this.getAdapter()) as unknown as RgbBurnWallet;
    if (typeof adapter.burnRgbAsset !== "function") {
      throw new ProtocolError(
        `BFA burns not supported by ${this.protocolName}`,
        this.protocolName,
        "NOT_SUPPORTED",
      );
    }
    return adapter;
  }

  /** Whether the engine checks a mint against its exact invoice (WebRGB getReceivedMint). */
  async supportsMintReceipts(): Promise<boolean> {
    const adapter = (await this.getAdapter()) as unknown as RgbMintReceiptWallet;
    return typeof adapter.getReceivedMintForInvoice === "function";
  }

  async getReceivedMintForInvoice(invoice: string): Promise<RgbReceivedMintReceipt | null> {
    const adapter = (await this.getAdapter()) as unknown as RgbMintReceiptWallet;
    if (typeof adapter.getReceivedMintForInvoice !== "function") {
      throw new ProtocolError(
        `getReceivedMintForInvoice not supported by ${this.protocolName}`,
        this.protocolName,
        "NOT_SUPPORTED",
      );
    }
    return await adapter.getReceivedMintForInvoice(invoice);
  }

  async previewSendAsset(params: Record<string, unknown>): Promise<RgbPsbtSummary> {
    return await (
      await this.requireCapability("previewSendAsset")
    )(params);
  }

  async previewSendBtc(
    params: Parameters<NonNullable<IProtocolAdapter["previewSendBtc"]>>[0],
  ): Promise<RgbPsbtSummary> {
    return await (
      await this.requireCapability("previewSendBtc")
    )(params);
  }

  async previewCreateRgbUtxos(
    params: Parameters<NonNullable<IProtocolAdapter["previewCreateRgbUtxos"]>>[0],
  ): Promise<RgbPsbtSummary> {
    return await (
      await this.requireCapability("previewCreateRgbUtxos")
    )(params);
  }

  async inspectRgbPsbt(psbt: string): Promise<RgbPsbtSummary> {
    return await (
      await this.requireCapability("inspectRgbPsbt")
    )(psbt);
  }
}

export function enrichSparkLightningTransactions(
  txs: UnifiedTransaction[],
  requests: readonly SparkLightningRequest[],
): UnifiedTransaction[] {
  if (txs.length === 0 || requests.length === 0) return txs;
  const byTransferId = new Map<string, SparkLightningRequest>();
  for (const req of requests) {
    if (req.transferId) byTransferId.set(req.transferId, req);
  }
  if (byTransferId.size === 0) return txs;

  return txs.map((tx) => {
    const ln = byTransferId.get(tx.id);
    if (!ln) return tx;
    let paymentHash = ln.paymentHash;
    if (!paymentHash && ln.invoice) {
      try {
        paymentHash =
          (
            decodeBolt11Invoice(ln.invoice) as { paymentHash?: string }
          ).paymentHash?.toLowerCase() || undefined;
      } catch {
        // Malformed invoice from SSP: leave paymentHash unset.
      }
    }
    const fee = tx.fee ?? (ln.feeMsat > 0 ? Math.ceil(ln.feeMsat / 1000) : undefined);
    return {
      ...tx,
      ...(fee !== undefined ? { fee } : {}),
      protocolData: {
        ...(tx.protocolData ?? {}),
        ...(paymentHash ? { paymentHash } : {}),
        ...(ln.preimage ? { preimage: ln.preimage } : {}),
      },
    };
  });
}

export class LazySparkAdapter extends BaseLazyProtocolAdapter {
  constructor() {
    super(
      "SPARK",
      ["SPARK_SPARK", "BTC_LN"],
      // ALWAYS the native adapter, even under the WDK backend. The WDK Spark
      // module (@tetherto/wdk-wallet-spark) signs with a custom Bip44SparkSigner
      // at account index 0 — a DIFFERENT key universe than spark-sdk's native
      // m/8797555'/1' mainnet scheme that ecosystem wallets (Blitz, the official
      // apps) derive from the same mnemonic. Routing SPARK through WDK made the
      // same phrase produce a different Spark address, so existing funds became
      // invisible. Native keeps us key-compatible with the ecosystem and with
      // pre-WDK installs of this extension.
      async () => new SparkAdapter(),
      false,
    );
  }

  override async listTransactions(filter?: TransactionFilter): Promise<UnifiedTransaction[]> {
    const txs = await super.listTransactions(filter);
    const hasBtcTx = txs.some((tx) => !tx.asset || tx.asset.id.toUpperCase() === "BTC");
    if (!hasBtcTx) return txs;
    try {
      const requests = await listSparkLightningRequests(["LIGHTNING_SEND", "LIGHTNING_RECEIVE"], 2);
      return enrichSparkLightningTransactions(txs, requests);
    } catch {
      return txs;
    }
  }

  async createSparkInvoice(request: InvoiceRequest): Promise<Invoice> {
    return await (
      await this.requireCapability("createSparkInvoice")
    )(request);
  }

  async getInvoiceStatus(params: { invoice: string }): Promise<unknown> {
    return await (
      await this.requireCapability("getInvoiceStatus")
    )(params);
  }

  async sendAsset(params: Record<string, unknown>): Promise<unknown> {
    return await (
      await this.requireCapability("sendAsset")
    )(params);
  }

  async sendBtcOnchain(params: {
    address: string;
    amount: number;
    feeRate?: number;
  }): Promise<unknown> {
    return await (
      await this.requireCapability("sendBtcOnchain")
    )(params);
  }

  /**
   * Auto-claim L1 (BTC on-chain) deposits routed through a Spark deposit
   * address. Must be forwarded explicitly — the route handler reaches
   * it through the lazy proxy, which otherwise raises CapabilityError.
   */
  async claimSparkL1Deposit(params: {
    address: string;
  }): Promise<{ status: "awaiting" | "claimed" | "error"; txids?: string[]; error?: string }> {
    const fn = await this.requireCapability("claimSparkL1Deposit");
    return await fn(params);
  }

  async sweepSparkL1Deposits(options?: { limit?: number; offset?: number }): Promise<{
    addressesChecked: number;
    addressesTotal: number;
    nextOffset: number;
    claimedTxids: string[];
    errors: string[];
  }> {
    const fn = await this.requireCapability("sweepSparkL1Deposits");
    return await fn(options);
  }
}

function isArkadeBtc(asset: UnifiedAsset): boolean {
  return asset.id.toUpperCase() === "BTC";
}

function excludeLockFromAsset(
  balance: UnifiedAsset["balance"],
  locked: IntentsLockedSats,
): UnifiedAsset["balance"] {
  if (locked.all === 0) return balance;
  const available = Math.max(0, balance.available - locked.spendable);
  const total = Math.max(available, balance.total - locked.all);
  return {
    ...balance,
    total,
    available,
    locked: (balance.locked ?? 0) + locked.all,
    totalDisplay: (total / 1e8).toFixed(8),
    availableDisplay: (available / 1e8).toFixed(8),
  };
}

export class LazyArkadeAdapter extends BaseLazyProtocolAdapter {
  constructor(private readonly listIntentsLockups?: () => Promise<IntentsLockup[]>) {
    super(
      "ARKADE",
      ["BTC_ARKADE", "BTC_L1", "ARKADE_ARKADE"],
      // ALWAYS the native adapter, even under the WDK backend. The WDK Arkade
      // module derives its account key through the Tether WDK account scheme
      // (manager.getAccount(0)) — NOT the BIP86 m/86'/0'/0'/0/0 SingleKey the
      // official arkade-os wallet derives from the same mnemonic. Routing ARKADE
      // through WDK made the same phrase produce a different Arkade address, so
      // existing funds became invisible. The native adapter (arkade-client-manager)
      // is key-compatible with the reference wallet and supports the HD/static
      // walletMode + gap-scan restore migration.
      async () => new ArkadeAdapter(),
      false,
    );
  }

  async connect(config: ProtocolConfig): Promise<void> {
    const arkade = config as ArkadeConfig;
    const network = inferArkadeNetwork(arkade.network, arkade.arkServerUrl);
    await super.connect({
      ...arkade,
      esploraUrl: arkade.esploraUrl || ARKADE_ESPLORA_URLS[network],
    } as ProtocolConfig);
  }

  /**
   * Sats in funded Intents lockups, which the engine still sums as spendable.
   * A failed read keeps the engine's figure rather than breaking every
   * balance screen.
   */
  private async intentsLocked(): Promise<IntentsLockedSats> {
    if (!this.listIntentsLockups) return NO_INTENTS_LOCK;
    try {
      const lockups = await this.listIntentsLockups();
      if (lockups.length === 0) return NO_INTENTS_LOCK;
      return intentsLockedSats(await this.getVtxos(), lockups);
    } catch (error) {
      log.warn("[Arkade] Could not read Intents lockups for the balance:", error);
      return NO_INTENTS_LOCK;
    }
  }

  async getBtcBalance(): Promise<{
    confirmed: number;
    unconfirmed: number;
    total: number;
    locked?: number;
  }> {
    const balance = await super.getBtcBalance();
    return excludeIntentsLock(balance, await this.intentsLocked());
  }

  async getNodeInfo(): Promise<NodeInfo> {
    const info = await super.getNodeInfo();
    const { spendable } = await this.intentsLocked();
    if (spendable === 0) return info;
    const minus = (msat: unknown) =>
      typeof msat === "number" ? Math.max(0, msat - spendable * 1000) : msat;
    return {
      ...info,
      channelsBalanceMsat: minus(info.channelsBalanceMsat),
      maxPayableMsat: minus(info.maxPayableMsat),
    };
  }

  async listAssets(): Promise<UnifiedAsset[]> {
    const assets = await super.listAssets();
    if (!assets.some(isArkadeBtc)) return assets;
    const locked = await this.intentsLocked();
    return assets.map((asset) =>
      isArkadeBtc(asset)
        ? { ...asset, balance: excludeLockFromAsset(asset.balance, locked) }
        : asset,
    );
  }

  async getAsset(assetId: string): Promise<UnifiedAsset> {
    const asset = await super.getAsset(assetId);
    if (!isArkadeBtc(asset)) return asset;
    return { ...asset, balance: excludeLockFromAsset(asset.balance, await this.intentsLocked()) };
  }

  async getAssetBalance(assetId: string): Promise<UnifiedAsset["balance"]> {
    const balance = await super.getAssetBalance(assetId);
    if (assetId.toUpperCase() !== "BTC") return balance;
    return excludeLockFromAsset(balance, await this.intentsLocked());
  }

  async listLightningSwaps() {
    return await (
      await this.requireCapability("listLightningSwaps")
    )();
  }

  async getVtxos(): Promise<Record<string, unknown>[]> {
    return await (
      await this.requireCapability("getVtxos")
    )();
  }

  async getBoardingUtxos(): Promise<Record<string, unknown>[]> {
    return await (
      await this.requireCapability("getBoardingUtxos")
    )();
  }

  async onboard(): Promise<{ txid: string }> {
    return await (
      await this.requireCapability("onboard")
    )();
  }

  async offboard(address: string, amount?: number): Promise<{ txid: string }> {
    return await (
      await this.requireCapability("offboard")
    )(address, amount);
  }

  async sendAsset(params: Record<string, unknown>): Promise<unknown> {
    return await (
      await this.requireCapability("sendAsset")
    )(params);
  }
}

/**
 * Liquid Network (L-BTC + Liquid assets like USDt), backed by the engine's
 * `LiquidWdkAdapter` (lwk / Liquid Wallet Kit via `lwk_wasm`). A standard
 * descriptor wallet: BTC + assets on Liquid's own chain — no Lightning,
 * channels, invoices, or swaps, and no VSS backup (fully recoverable from the
 * seed via Esplora rescan). The ~9.7 MB wasm loads lazily on first use via
 * `loadLiquidWasmAdapter`.
 */
export class LazyLiquidAdapter extends BaseLazyProtocolAdapter {
  constructor() {
    super("LIQUID", ["BTC_LIQUID", "LIQUID_ASSET"], () => loadLiquidWasmAdapter(), false);
  }

  /**
   * Hands the engine the metadata of assets issued earlier (see issued-assets.ts)
   * and a durable store for the unblinding data of the outputs it receives (see
   * output-secrets-store.ts).
   */
  async connect(config: ProtocolConfig): Promise<void> {
    const knownAssets = await loadLiquidIssuedAssets().catch(() => ({}));
    const { mnemonic, network } = config as { mnemonic?: unknown; network?: unknown };
    const secretsStore =
      typeof mnemonic === "string" && mnemonic && typeof network === "string" && network
        ? createLiquidOutputSecretsStore(mnemonic, network)
        : undefined;
    await super.connect({
      ...config,
      knownAssets,
      ...(secretsStore ? { secretsStore } : {}),
    } as ProtocolConfig);
  }

  /** True once connected to an engine + LWK account that can issue assets. */
  canIssueAssets(): boolean {
    const adapter = this.getLoadedAdapter() as (IProtocolAdapter & { issueAsset?: unknown }) | null;
    return (
      typeof adapter?.issueAsset === "function" &&
      (adapter.capabilities as readonly string[] | undefined)?.includes("liquid-asset-issue") ===
        true
    );
  }

  /** Issue a Liquid asset to this wallet and remember its display metadata. */
  async issueAsset(params: {
    ticker: string;
    name: string;
    precision: number;
    amount: number;
    domain: string;
  }): Promise<{ assetId: string; txid: string; contract: string }> {
    const adapter = (await this.getAdapter()) as IProtocolAdapter & {
      issueAsset?: (
        p: typeof params,
      ) => Promise<{ assetId: string; txid: string; contract: string }>;
    };
    if (!this.canIssueAssets() || !adapter.issueAsset) {
      throw new ProtocolError("Asset issuance not supported by LIQUID", "LIQUID", "NOT_SUPPORTED");
    }
    const result = await adapter.issueAsset(params);
    await rememberLiquidIssuedAsset(result.assetId, {
      ticker: params.ticker,
      name: params.name,
      precision: params.precision,
    });
    return result;
  }

  /**
   * Liquid send (L-BTC or a Liquid asset like USDt). The shared SEND_ASSET route
   * speaks `recipientId`, but the engine's LiquidWdkAdapter.sendAsset reads
   * `address` — remap so lwk gets the recipient. Works for the L-BTC policy asset
   * too (lwk's addRecipient takes any asset id).
   */
  async sendAsset(params: Record<string, unknown>): Promise<unknown> {
    const fn = await this.requireCapability("sendAsset");
    return await fn({
      ...params,
      address: params.address ?? params.recipientId,
    });
  }

  /** L-BTC on-chain send: { address, amount, feeRate? }. */
  async sendBtcOnchain(params: {
    address: string;
    amount: number;
    feeRate?: number;
  }): Promise<unknown> {
    return await (
      await this.requireCapability("sendBtcOnchain")
    )(params);
  }

  /** Fund an L-USDT claim or refund PSET's L-BTC fee (see LiquidPsetFunder). */
  async fundLiquidPset(
    params: Parameters<LiquidPsetFunder["fundLiquidPset"]>[0],
  ): ReturnType<LiquidPsetFunder["fundLiquidPset"]> {
    const adapter = (await this.getAdapter()) as unknown as Partial<LiquidPsetFunder>;
    if (typeof adapter.fundLiquidPset !== "function") {
      throw new ProtocolError("fundLiquidPset not supported by LIQUID", "LIQUID", "NOT_SUPPORTED");
    }
    return adapter.fundLiquidPset(params);
  }

  /** Fee-rate hints (sat/vB) for the send UI. */
  async getFeeRates(): Promise<{ normal: number; fast: number }> {
    const adapter = (await this.getAdapter()) as IProtocolAdapter & {
      getFeeRates?: () => Promise<{ normal: number; fast: number }>;
    };
    if (!adapter.getFeeRates) {
      throw new ProtocolError("getFeeRates not supported by LIQUID", "LIQUID", "NOT_SUPPORTED");
    }
    return adapter.getFeeRates();
  }
}

/**
 * Bark (Second's Ark). Loads the engine's `BarkAdapter` only after the host
 * has instantiated the 7.4 MB wasm — see `loadBarkWasmAdapter`. BTC only, and
 * no native swaps: Lightning goes through the Bark server's own gateway.
 */
export class LazyBarkAdapter extends BaseLazyProtocolAdapter {
  constructor() {
    super("BARK", ["BTC_BARK", "BTC_L1", "BTC_LN"], () => loadBarkWasmAdapter(), false);
  }

  /** Off-chain BTC out to an on-chain address. */
  async sendBtcOnchain(params: { address: string; amount: number }): Promise<unknown> {
    return await (
      await this.requireCapability("sendBtcOnchain")
    )(params);
  }

  /**
   * Boarding. The lazy wrapper forwards only what it declares, so a method
   * missing here reads to a caller as "not supported by adapter" even though
   * the engine implements it.
   */
  async boardFundingAddress(): Promise<{
    address: string;
    expiryHeight: number;
    keypairIndex: number;
  }> {
    return await (
      await this.requireCapability("boardFundingAddress")
    )();
  }

  async boardingTerms(): Promise<{ minBoardAmountSats: number; requiredConfirmations: number }> {
    return await (
      await this.requireCapability("boardingTerms")
    )();
  }

  async boardAmount(amountSats: number): Promise<Record<string, unknown>> {
    return await (
      await this.requireCapability("boardAmount")
    )(amountSats);
  }

  async boardAll(): Promise<Record<string, unknown>> {
    return await (
      await this.requireCapability("boardAll")
    )();
  }

  async pendingBoards(): Promise<Record<string, unknown>[]> {
    return await (
      await this.requireCapability("pendingBoards")
    )();
  }
}
