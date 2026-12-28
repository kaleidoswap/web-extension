import { toCloneSafe } from "@/lib/runtime/integer-wire";
/**
 * Loads + instantiates `@utexo/rgb-lib-wasm` (host-specific half of the engine's
 * `RgbLibWasmAdapter`); the engine loads it through `loadRgbLibWasmModule`,
 * registered at start-up in `background/wdk-modules.ts`. The wasm binary is
 * a packaged extension asset loaded by `chrome.runtime.getURL`; the ~13 MB
 * download/parse is lazy (first RGB-L1 use only, never on SW cold start).
 */

import { RgbLibWasmAdapter } from "@kaleidoswap/wallet-engine/adapters/wdk/wasm-rgb";
import type { IProtocolAdapter } from "../base/IProtocolAdapter";
import { log } from "@/lib/log";
import { inferRgbRecipientType } from "@/lib/transfers/rgb-recipient";
import {
  formatRgbOutpoint,
  normalizeRgbUnspents,
  refreshChangedAny,
  formatRgbRefreshFailure,
  rgbRefreshFailureDetails,
  type RgbL1DappExtensions,
} from "./dapp-extensions";
import { ensureBundledContract, type ContractWallet } from "./bundled-contracts";
import { raiseRgbIndexerTimeout } from "./indexer-timeout";
import { holdRgbForPreviousData, rgbLibNetworkName } from "./previous-data-hold";

const WASM_ASSET = "rgb_lib_wasm_bindings_bg.wasm";
type RgbLibWasm = typeof import("@utexo/rgb-lib-wasm");

let wasmReady: Promise<RgbLibWasm> | null = null;
/** The initialized rgb-lib-wasm module, captured for client-side invoice decode. */
let rgbWasmModule: {
  Invoice: new (invoice: string) => { invoiceData(): unknown };
  restoreKeys?: (network: string, mnemonic: string, witnessVersion: string) => unknown;
} | null = null;

/**
 * Normalize a parsed rgb-lib `InvoiceData` (camel/snake-tolerant) into the
 * `{ recipient_id, asset_id, assignment, transport_endpoints, recipient_type,
 * expiration_timestamp }` shape the withdraw UI consumes (mirrors the RGB_LN
 * node decode). rgb-lib's `assignment` is the enum `{ Fungible: <num> }` / `"Any"`.
 */
export function mapWasmInvoiceData(raw: unknown): Record<string, unknown> {
  const d = (raw ?? {}) as Record<string, unknown>;
  const recipientId = d.recipient_id ?? d.recipientId ?? undefined;
  const rawAssignment = d.assignment;
  let assignment: { type: string; value: number } | undefined;
  if (rawAssignment && typeof rawAssignment === "object") {
    const a = rawAssignment as Record<string, unknown>;
    if (a.Fungible != null) assignment = { type: "Fungible", value: Number(a.Fungible) };
    else if ("Any" in a) assignment = { type: "Any", value: 0 };
  } else if (rawAssignment === "Any") {
    assignment = { type: "Any", value: 0 };
  }
  const transport = d.transport_endpoints ?? d.transportEndpoints;
  const rawExpiration = d.expiration_timestamp ?? d.expirationTimestamp;
  const expiration = rawExpiration == null ? NaN : Number(rawExpiration);
  return {
    recipient_id: recipientId,
    asset_id: d.asset_id ?? d.assetId ?? undefined,
    assignment: assignment ?? null,
    transport_endpoints: Array.isArray(transport) ? (transport as string[]) : [],
    recipient_type: inferRgbRecipientType(recipientId, d.recipient_type ?? d.recipientType),
    expiration_timestamp: Number.isFinite(expiration) ? expiration : undefined,
    network: typeof d.network === "string" ? d.network : undefined,
  };
}

/** Resolve the packaged wasm URL when running inside the extension SW. */
function packagedWasmUrl(): string | undefined {
  try {
    return globalThis.chrome?.runtime?.getURL?.(WASM_ASSET);
  } catch {
    return undefined;
  }
}

/** Instantiate the wasm once (memoized). */
function ensureWasm(): Promise<RgbLibWasm> {
  if (!wasmReady) {
    wasmReady = (async () => {
      raiseRgbIndexerTimeout();
      // Dynamic import keeps the bindings out of the SW startup bundle.
      const rgbWasm = await import("@utexo/rgb-lib-wasm");
      const init = rgbWasm.default;
      const url = packagedWasmUrl();
      await (url ? init({ module_or_path: url }) : init());
      try {
        rgbWasm.init?.(); // rgb-lib panic/log hook
      } catch {
        /* already initialized */
      }
      // Capture the module so the adapter can decode RGB invoices client-side —
      // the engine's RgbLibWasmAdapter has no decode (its decodeInvoice throws).
      rgbWasmModule = rgbWasm as unknown as typeof rgbWasmModule;
      log.info("[RGB-L1] rgb-lib-wasm initialized");
      return rgbWasm;
    })().catch((err) => {
      wasmReady = null; // allow retry
      throw err;
    });
  }
  return wasmReady;
}

/**
 * Flatten a value returned straight from rgb-lib-wasm into a plain object.
 * wasm-bindgen hands back class instances whose fields are prototype getters
 * with no enumerable own properties, so they collapse to `{}` when structured-
 * cloned across the extension message port. Copy the getters up front and
 * encode nested BigInts for Chrome's JSON message transport without precision loss.
 */
export function plainFromWasm(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return {};
  const source = value as Record<string, unknown>;
  const toJson = (source as { toJSON?: unknown }).toJSON;
  if (typeof toJson === "function") {
    try {
      return toCloneSafe((toJson.call(source) ?? {}) as Record<string, unknown>);
    } catch {
      /* fall through to the getter walk */
    }
  }
  const out: Record<string, unknown> = { ...source };
  const proto = Object.getPrototypeOf(source) as object | null;
  for (const key of proto ? Object.getOwnPropertyNames(proto) : []) {
    if (key === "constructor" || key in out) continue;
    try {
      const read = source[key];
      if (typeof read !== "function") out[key] = read;
    } catch {
      /* a wasm getter can throw on a freed pointer — skip it */
    }
  }
  return toCloneSafe(out);
}

/** Camel/snake-tolerant read of the asset id off a freshly issued rgb-lib asset. */
function issuedAssetId(issued: unknown): string | undefined {
  const a = (issued ?? {}) as Record<string, unknown>;
  const id = a.asset_id ?? a.assetId ?? a.id;
  return typeof id === "string" ? id : undefined;
}

/** The initialized rgb-lib-wasm module, as the engine's WDK registry loads it. */
export function loadRgbLibWasmModule(): Promise<RgbLibWasm> {
  return ensureWasm();
}

export async function loadRgbL1WasmAdapter(): Promise<IProtocolAdapter> {
  await ensureWasm();
  const adapter = new RgbLibWasmAdapter() as unknown as IProtocolAdapter & {
    decodeRgbInvoice?: (params: { invoice: string }) => Promise<Record<string, unknown>>;
    issueAssetNia?: (params: {
      ticker: string;
      name: string;
      precision: number;
      amounts: number[];
    }) => Promise<Record<string, unknown>>;
  };
  // The engine adapter omits RGB-invoice decode (rgb-lib-wasm exposes it only via
  // the standalone Invoice class). Augment it here so the node-less L1 send
  // flow can decode a pasted invoice — without this the withdraw screen dead-ends.
  adapter.decodeRgbInvoice = async ({ invoice }) => {
    if (!rgbWasmModule) throw new Error("rgb-lib-wasm not initialized");
    const parsed = new rgbWasmModule.Invoice(String(invoice));
    return mapWasmInvoiceData(parsed.invoiceData());
  };

  // Asset issuance (window.rgb dApp surface). The engine's adapter contract has
  // no issue method yet, and rgb-lib-wasm exposes issuance only on the wallet
  // handle — augment here like decodeRgbInvoice above. NIA only: the wasm
  // bindings ship no issueAssetUda/issueAssetCfa (the router reports those as
  // unsupported until the bindings grow them). Issuance mutates RGB state, so
  // callers must schedule a VSS backup afterwards (the router does).
  adapter.issueAssetNia = async ({ ticker, name, precision, amounts }) => {
    const wallet = (
      adapter as unknown as {
        account?: {
          issueAssetNia?: (
            ticker: string,
            name: string,
            precision: number,
            amounts: number[],
          ) => unknown;
          flush?: () => Promise<void>;
        };
      }
    ).account;
    if (!wallet?.issueAssetNia) {
      throw new Error("RGB-L1 wallet is not connected");
    }
    // The engine serializes every account method through an asynchronous queue,
    // including methods that are synchronous on the raw rgb-lib Wallet.
    const issued = await wallet.issueAssetNia(ticker, name, precision, amounts);
    await wallet.flush?.();
    const asset = plainFromWasm(issued);
    const assetId = issuedAssetId(asset);
    // Never report a hollow success: without this the dApp surface returned
    // { assetId: "", asset: {} } and a caller could not tell a mint that never
    // happened (no colorable UTXO, for one) from one that did.
    if (!assetId) {
      log.error("[RGB-L1] issueAssetNia returned no asset id", { issued: asset });
      throw new Error("RGB issuance returned no asset id");
    }
    return { assetId, asset };
  };

  attachDappExtensions(adapter);
  importContractsForInvoices(adapter);
  holdRgbForPreviousData(adapter, ({ network, mnemonic }) => {
    const rgbNetwork = network ? rgbLibNetworkName(network) : null;
    if (!rgbNetwork || !mnemonic || !rgbWasmModule?.restoreKeys) {
      throw new Error("missing network, seed or rgb-lib key derivation");
    }
    const keys = plainFromWasm(rgbWasmModule.restoreKeys(rgbNetwork, mnemonic, "Taproot"));
    return String(keys.masterFingerprint ?? "");
  });

  // QA/MCP hook: the product UI can receive/send existing RGB assets, but the
  // reusable extension QA template needs a deterministic way to mint a throwaway
  // RGB-L1 asset inside the exact browser-profile wallet under test. Keep this
  // out of the public adapter contract; Playwright calls it through the service
  // worker test hook (qaRgbL1IssueNia in background-protocol.ts). Compiled in
  // only for QA builds (VITE_ENABLE_RGB_L1_QA_HOOKS=true, non-production mode);
  // normal shipped builds dead-code-eliminate this block.
  if (process.env.VITE_ENABLE_RGB_L1_QA_HOOKS === "true") {
    (
      adapter as unknown as {
        qaIssueAssetNia?: (params?: {
          ticker?: string;
          name?: string;
          precision?: number;
          amounts?: number[];
        }) => Promise<Record<string, unknown>>;
      }
    ).qaIssueAssetNia = async (params = {}) => {
      const wallet = (
        adapter as unknown as {
          account?: {
            issueAssetNia?: (
              ticker: string,
              name: string,
              precision: number,
              amounts: number[],
            ) => unknown;
            flush?: () => Promise<void>;
            listAssets?: (schemas?: string[]) => unknown;
          };
        }
      ).account;
      if (!wallet?.issueAssetNia) {
        throw new Error("RGB-L1 wasm wallet is not connected or does not support issueAssetNia");
      }
      const ticker = params.ticker ?? `KQA${String(Date.now()).slice(-4)}`;
      const assetName = params.name ?? "Kaleido MCP QA Asset";
      const precision = params.precision ?? 0;
      const amounts = params.amounts?.length ? params.amounts : [1000];
      const issued = await wallet.issueAssetNia(ticker, assetName, precision, amounts);
      await wallet.flush?.();
      return {
        issued,
        ticker,
        name: assetName,
        precision,
        amounts,
        assets: await wallet.listAssets?.([]),
      };
    };
  }

  return adapter as IProtocolAdapter;
}

/** An invoice naming an asset the wallet ships the contract of imports it first. */
export function importContractsForInvoices(adapter: object): void {
  const target = adapter as {
    account?: ContractWallet | null;
    createRgbInvoice?: (params: Record<string, unknown>) => Promise<unknown>;
  };
  const create = target.createRgbInvoice?.bind(adapter);
  if (!create) return;
  target.createRgbInvoice = async (params) => {
    await ensureBundledContract(target.account, params?.assetId);
    return create(params);
  };
}

/** How many vanilla addresses before the last used one a fast sync checks (the engine's value). */
const VANILLA_SYNC_LOOKBACK = 20;

type RgbL1Account = {
  listUnspents?: (online: unknown, settledOnly: boolean, skipSync: boolean) => unknown;
  listUnspentsVanilla?: (online: unknown, minConfirmations: number, skipSync: boolean) => unknown;
  sync?: (
    online: unknown,
    options: { keychain: "Colored" | { Vanilla: { lookback: number } }; strategy: "FastSync" },
  ) => unknown;
  refresh?: (
    online: unknown,
    assetId: string | null,
    filter: unknown[],
    skipSync: boolean,
  ) => unknown;
  getAssetMetadata?: (assetId: string) => unknown;
  signPsbt?: (psbt: string) => unknown;
  finalizePsbt?: (psbt: string) => unknown;
  flush?: () => Promise<void>;
};

/**
 * window.rgb reads the engine adapter lacks or flattens (its listRgbUnspents
 * drops `pendingBlinded`; it has no vanilla listing, finalize, or a refresh
 * that reports changes). Same wallet-handle reach-through as issueAssetNia.
 */
export function attachDappExtensions(adapter: object): void {
  const handle = () => {
    const { account, online } = adapter as { account?: RgbL1Account; online?: unknown };
    if (!account) throw new Error("RGB-L1 wallet is not connected");
    return { account, online };
  };
  const ext: RgbL1DappExtensions = {
    async listRgbWalletUtxos() {
      const { account, online } = handle();
      if (!online) throw new Error("RGB-L1 wallet is offline");
      const colored = normalizeRgbUnspents(await account.listUnspents?.(online, false, true));
      const rawVanilla = await account.listUnspentsVanilla?.(online, 0, true);
      const vanilla = (Array.isArray(rawVanilla) ? rawVanilla : [])
        .map((o) => formatRgbOutpoint((o as { outpoint?: unknown } | null)?.outpoint))
        .filter(Boolean);
      return { colored, vanilla };
    },
    async refreshRgbTransfers(assetId) {
      const { account, online } = handle();
      if (!online || !account.refresh) throw new Error("RGB-L1 wallet is offline");
      await account.sync?.(online, { keychain: "Colored", strategy: "FastSync" });
      await account.sync?.(online, {
        keychain: { Vanilla: { lookback: VANILLA_SYNC_LOOKBACK } },
        strategy: "FastSync",
      });
      const result = await account.refresh(online, assetId ?? null, [], true);
      await account.flush?.();
      const failed = rgbRefreshFailureDetails(result);
      return {
        refreshed: refreshChangedAny(result),
        ...(failed.length
          ? {
              failures: failed.map(formatRgbRefreshFailure),
              failedBatches: failed.map((f) => f.batchTransferIdx),
            }
          : {}),
      };
    },
    async getRgbAssetMetadataRaw(assetId) {
      const { account } = handle();
      if (!account.getAssetMetadata) throw new Error("Asset metadata is not supported");
      return plainFromWasm(await account.getAssetMetadata(assetId));
    },
    async signRgbPsbt(psbt) {
      const { account } = handle();
      if (!account.signPsbt) throw new Error("PSBT signing is not supported");
      return String(await account.signPsbt(psbt));
    },
    async finalizeRgbPsbt(psbt) {
      const { account } = handle();
      if (!account.finalizePsbt) throw new Error("PSBT finalization is not supported");
      return String(await account.finalizePsbt(psbt));
    },
  };
  Object.assign(adapter, ext);
}
