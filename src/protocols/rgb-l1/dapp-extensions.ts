/**
 * RGB-L1 wallet reads/writes the window.rgb surface needs and the engine's
 * RgbLibWasmAdapter does not expose (or exposes lossily). Attached to the wasm
 * adapter in wasm-loader.ts and forwarded by LazyRgbL1Adapter.
 */

/** One UTXO of the colored (RGB) keychain, reduced to what safety checks need. */
export interface RgbWalletUtxo {
  outpoint: string;
  colorable: boolean;
  btcAmount: number;
  /** RGB allocations on it, settled or pending. */
  rgbAllocations: number;
  /** Blinded receives that reserved it and have not settled. */
  pendingBlinded: number;
}

export interface RgbL1DappExtensions {
  /** Colored-keychain UTXOs (pending allocations included) + vanilla outpoints. */
  listRgbWalletUtxos(): Promise<{ colored: RgbWalletUtxo[]; vanilla: string[] }>;
  refreshRgbTransfers(assetId?: string): Promise<{
    refreshed: boolean;
    /** One readable line per failed transfer batch, with rgb-lib's reason. */
    failures?: string[];
    /** The batch_transfer_idx of each failed batch, in the order of `failures`. */
    failedBatches?: number[];
  }>;
  getRgbAssetMetadataRaw(assetId: string): Promise<Record<string, unknown>>;
  /** rgb-lib signPsbt: base64 in, base64 out. */
  signRgbPsbt(psbtBase64: string): Promise<string>;
  finalizeRgbPsbt(psbtBase64: string): Promise<string>;
}

/** `"txid:vout"` from rgb-lib's string or `{ txid, vout }` outpoint. */
export function formatRgbOutpoint(raw: unknown): string {
  if (typeof raw === "string") return raw;
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof o.txid === "string" && o.vout != null) return `${o.txid}:${Number(o.vout)}`;
  return "";
}

/** rgb-lib `listUnspents` rows → RgbWalletUtxo (camel/snake tolerant). */
export function normalizeRgbUnspents(raw: unknown): RgbWalletUtxo[] {
  const list = Array.isArray(raw)
    ? raw
    : ((raw as { unspents?: unknown[] } | null)?.unspents ?? []);
  return list.map((entry) => {
    const u = (entry ?? {}) as Record<string, unknown>;
    const utxo = (u.utxo ?? u) as Record<string, unknown>;
    const allocations = (u.rgbAllocations ?? u.rgb_allocations ?? []) as unknown[];
    return {
      outpoint: formatRgbOutpoint(utxo.outpoint),
      colorable: Boolean(utxo.colorable),
      btcAmount: Number(utxo.btcAmount ?? utxo.btc_amount ?? 0),
      rgbAllocations: Array.isArray(allocations) ? allocations.length : 0,
      pendingBlinded: Number(u.pendingBlinded ?? u.pending_blinded ?? 0),
    };
  });
}

/** Whether an rgb-lib RefreshResult reports any transfer whose status changed. */
export function refreshChangedAny(result: unknown): boolean {
  const values =
    result instanceof Map
      ? [...result.values()]
      : result && typeof result === "object"
        ? Object.values(result)
        : [];
  return values.some((v) => {
    const t = (v ?? {}) as Record<string, unknown>;
    return (t.updatedStatus ?? t.updated_status) != null;
  });
}

export interface RgbRefreshFailure {
  batchTransferIdx: number;
  /** rgb-lib's reason, shortened for display. */
  reason: string;
}

const MAX_REASON_LENGTH = 300;

/** Hides URL credentials and query strings: the reason is shown and exported. */
function redactUrls(text: string): string {
  return text.replace(
    /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/?#"'<>]*@)?([^\s?#"'<>]*)(\?[^\s#"'<>]*)?/gi,
    (_m, scheme: string, _auth, rest: string, query?: string) =>
      `${scheme}${rest}${query ? "?…" : ""}`,
  );
}

/** rgb-lib's failure as text: a string, an Error, a unit enum (`{ Name: {} }`) or JSON. */
export function describeRgbRefreshFailure(failure: unknown): string {
  let text: string;
  if (typeof failure === "string") text = failure;
  else if (failure instanceof Error) text = failure.message;
  else if (failure && typeof failure === "object") {
    const keys = Object.keys(failure);
    const only = keys.length === 1 ? (failure as Record<string, unknown>)[keys[0]] : undefined;
    const unit =
      !Array.isArray(failure) &&
      keys.length === 1 &&
      (only === null ||
        only === undefined ||
        (typeof only === "object" && !Array.isArray(only) && Object.keys(only).length === 0));
    try {
      text = unit
        ? keys[0]
        : (JSON.stringify(failure, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) ??
          String(failure));
    } catch {
      text = String(failure);
    }
  } else text = String(failure);
  text = redactUrls(String(text ?? "")).trim() || "unknown error";
  return text.length > MAX_REASON_LENGTH ? `${text.slice(0, MAX_REASON_LENGTH - 1)}…` : text;
}

/** Per-transfer refresh errors do not throw in rgb-lib. Keep each batch and its reason. */
export function rgbRefreshFailureDetails(result: unknown): RgbRefreshFailure[] {
  const entries =
    result instanceof Map
      ? [...result.entries()]
      : result && typeof result === "object"
        ? Object.entries(result)
        : [];
  return entries.flatMap(([batch, value]) => {
    const failure =
      value && typeof value === "object" ? (value as { failure?: unknown }).failure : null;
    return failure == null
      ? []
      : [{ batchTransferIdx: Number(batch), reason: describeRgbRefreshFailure(failure) }];
  });
}

export function formatRgbRefreshFailure(f: RgbRefreshFailure): string {
  return `Transfer batch ${f.batchTransferIdx} could not be refreshed: ${f.reason}`;
}

/** Readable per-batch refresh failures, rgb-lib's reason included. */
export function rgbRefreshFailures(result: unknown): string[] {
  return rgbRefreshFailureDetails(result).map(formatRgbRefreshFailure);
}
