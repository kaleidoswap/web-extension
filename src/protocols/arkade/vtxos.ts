/** Normalises the Arkade SDK's loose `getVtxos()` response for the network dashboard. */

/** Coerce a value to a finite number. Returns 0 for anything unparseable. */
export function toNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** Coerce to a string, or empty string for any non-string. */
export function toStringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export interface NormalizedVtxo {
  txid: string;
  vout: number;
  value: number;
  state: string;
  batchTxid?: string;
  batchExpiry?: number;
  createdAt?: number;
  assets?: Array<{ assetId: string; amount: number }>;
}

/**
 * Coerce the SDK's loose `getVtxos()` response shape into the strict
 * `NormalizedVtxo[]` the adapter consumes elsewhere.
 *
 *  - Accepts both a bare array and `{ vtxos: [...] }` wrapper (the SDK
 *    has shipped both shapes across versions).
 *  - Pulls fields from the outer entry and, when missing, falls back to
 *    `entry.outpoint.{txid,vout}` — older shapes nested those.
 *  - Resolves `state` from `virtualStatus.state`, then a top-level `state` (an
 *    entry that was already normalised), then the `isSwept` /
 *    `isPreconfirmed` / `isSpent` flags, defaulting to "settled".
 *  - Drops zero-value entries, spent entries, and entries with no txid —
 *    callers can rely on the returned array containing only spendable-
 *    looking VTXOs.
 */
export function normalizeVtxos(raw: unknown): NormalizedVtxo[] {
  const entries = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { vtxos?: unknown[] } | null | undefined)?.vtxos)
      ? (raw as { vtxos: unknown[] }).vtxos
      : [];

  return entries
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object")
    .map((entry) => {
      const outpoint = (entry.outpoint as Record<string, unknown> | undefined) ?? {};
      const virtualStatus = (entry.virtualStatus as Record<string, unknown> | undefined) ?? {};
      const txid = toStringValue(entry.txid) || toStringValue(outpoint.txid);
      const vout = toNumber(entry.vout ?? outpoint.vout);
      const value = toNumber(entry.value ?? entry.amount);
      const state =
        toStringValue(virtualStatus.state) ||
        toStringValue(entry.state) ||
        (entry.isSwept ? "swept" : "") ||
        (entry.isPreconfirmed ? "preconfirmed" : "") ||
        (entry.isSpent ? "spent" : "") ||
        "settled";
      const batchTxid =
        toStringValue(virtualStatus.batchTxID) ||
        toStringValue(virtualStatus.batchTxId) ||
        toStringValue(entry.batchTxid);
      const batchExpiry = toNumber(virtualStatus.batchExpiry ?? entry.batchExpiry);
      const createdAtRaw = entry.createdAt;
      const createdAt =
        createdAtRaw instanceof Date ? createdAtRaw.getTime() : toNumber(createdAtRaw);
      const assets = Array.isArray(entry.assets)
        ? entry.assets
            .filter(
              (asset): asset is Record<string, unknown> => !!asset && typeof asset === "object",
            )
            .map((asset) => ({
              assetId: toStringValue(asset.assetId),
              amount: toNumber(asset.amount),
            }))
            .filter((asset) => asset.assetId !== "" && asset.amount > 0)
        : [];

      return {
        txid,
        vout,
        value,
        state,
        batchTxid: batchTxid || undefined,
        batchExpiry: batchExpiry > 0 ? batchExpiry : undefined,
        createdAt: createdAt > 0 ? createdAt : undefined,
        assets: assets.length > 0 ? assets : undefined,
      };
    })
    .filter((entry) => entry.txid !== "" && entry.value > 0 && entry.state !== "spent");
}
