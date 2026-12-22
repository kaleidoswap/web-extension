import type { RgbUnspent } from "@/lib/runtime/background-api-protocol";
import type { NormalizedVtxo } from "@/protocols/arkade/vtxos";
import { getAssignmentAmount } from "@/protocols/rgb/assignment";

export type RgbUtxoKind = "colored" | "colorable" | "vanilla";

export interface RgbUtxoRow {
  outpoint: string;
  sats: number;
  kind: RgbUtxoKind;
  allocations: Array<{ assetId: string; amount: number; settled: boolean }>;
}

export interface RgbUtxoSummary {
  rows: RgbUtxoRow[];
  counts: Record<RgbUtxoKind, number>;
  sats: Record<RgbUtxoKind, number>;
}

/**
 * Splits RGB wallet UTXOs into colored (carry an allocation), colorable (free
 * to receive an allocation) and vanilla (plain BTC). Colored rows sort first.
 */
export function summarizeRgbUnspents(unspents: RgbUnspent[]): RgbUtxoSummary {
  const counts: Record<RgbUtxoKind, number> = { colored: 0, colorable: 0, vanilla: 0 };
  const sats: Record<RgbUtxoKind, number> = { colored: 0, colorable: 0, vanilla: 0 };
  const order: Record<RgbUtxoKind, number> = { colored: 0, colorable: 1, vanilla: 2 };

  const rows = unspents
    .map((unspent): RgbUtxoRow => {
      const allocations = unspent.rgb_allocations
        .filter((a) => a.asset_id)
        .map((a) => ({
          assetId: a.asset_id as string,
          amount: getAssignmentAmount(a.assignment),
          settled: a.settled,
        }));
      const kind: RgbUtxoKind =
        allocations.length > 0 ? "colored" : unspent.utxo.colorable ? "colorable" : "vanilla";
      return {
        outpoint: unspent.utxo.outpoint,
        sats: unspent.utxo.btc_amount,
        kind,
        allocations,
      };
    })
    .sort((a, b) => order[a.kind] - order[b.kind] || b.sats - a.sats);

  for (const row of rows) {
    counts[row.kind] += 1;
    sats[row.kind] += row.sats;
  }
  return { rows, counts, sats };
}

export interface VtxoSummary {
  rows: NormalizedVtxo[];
  totalSats: number;
  byState: Record<string, number>;
  /** Earliest batch expiry among live VTXOs, in ms since epoch. */
  nextExpiryMs: number | null;
}

/** Batch expiries arrive in seconds or milliseconds depending on the SDK. */
function toMs(timestamp: number): number {
  return timestamp < 1e12 ? timestamp * 1000 : timestamp;
}

export function summarizeVtxos(vtxos: NormalizedVtxo[]): VtxoSummary {
  const rows = vtxos.filter((v) => v.state !== "spent").sort((a, b) => b.value - a.value);
  const byState: Record<string, number> = {};
  let totalSats = 0;
  let nextExpiryMs: number | null = null;
  for (const vtxo of rows) {
    byState[vtxo.state] = (byState[vtxo.state] ?? 0) + 1;
    totalSats += vtxo.value;
    if (vtxo.batchExpiry && vtxo.state !== "swept") {
      const expiry = toMs(vtxo.batchExpiry);
      if (nextExpiryMs === null || expiry < nextExpiryMs) nextExpiryMs = expiry;
    }
  }
  return { rows, totalSats, byState, nextExpiryMs };
}

/** `abcdef…:1` — enough of an outpoint to recognise it in an explorer. */
export function shortOutpoint(outpoint: string, head = 8, tail = 4): string {
  const [txid, vout] = outpoint.split(":");
  if (!txid || txid.length <= head + tail) return outpoint;
  const short = `${txid.slice(0, head)}…${txid.slice(-tail)}`;
  return vout === undefined ? short : `${short}:${vout}`;
}

export interface IssueAssetInput {
  ticker: string;
  name: string;
  precision: string;
  supply: string;
  domain?: string;
}

export type IssueAssetError =
  | "ticker"
  | "liquidTicker"
  | "name"
  | "nameAscii"
  | "precision"
  | "liquidPrecision"
  | "supply"
  | "domain";

export type IssueAssetDraft =
  | {
      ok: true;
      ticker: string;
      name: string;
      precision: number;
      amount: number;
      domain?: string;
    }
  | { ok: false; error: IssueAssetError };

export type IssueAssetNetwork = "rgb" | "arkade" | "liquid";

/** Liquid follows the asset-registry contract rules lwk enforces. */
const RULES: Record<
  IssueAssetNetwork,
  { ticker: RegExp; upperTicker: boolean; maxPrecision: number; ascii: boolean; domain: boolean }
> = {
  rgb: {
    ticker: /^[A-Z][A-Z0-9]{0,7}$/,
    upperTicker: true,
    maxPrecision: 18,
    ascii: false,
    domain: false,
  },
  arkade: {
    ticker: /^[A-Z][A-Z0-9]{0,7}$/,
    upperTicker: true,
    maxPrecision: 18,
    ascii: false,
    domain: false,
  },
  liquid: {
    ticker: /^[A-Za-z0-9.-]{3,24}$/,
    upperTicker: false,
    maxPrecision: 8,
    ascii: true,
    domain: true,
  },
};

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Validates the issue-asset form and converts the human supply ("1000.5") to
 * base units without floating point. The base-unit amount must stay a safe
 * integer because it crosses the message boundary as a JSON number.
 */
export function parseIssueAssetInput(
  input: IssueAssetInput,
  network: IssueAssetNetwork = "rgb",
): IssueAssetDraft {
  const rules = RULES[network];
  const liquid = network === "liquid";

  const rawTicker = input.ticker.trim();
  const ticker = rules.upperTicker ? rawTicker.toUpperCase() : rawTicker;
  if (!rules.ticker.test(ticker)) return { ok: false, error: liquid ? "liquidTicker" : "ticker" };

  const name = input.name.trim();
  if (name.length === 0 || name.length > 40) return { ok: false, error: "name" };
  if (rules.ascii && !/^[\x20-\x7e]+$/.test(name)) return { ok: false, error: "nameAscii" };

  const precisionError = liquid ? "liquidPrecision" : "precision";
  if (!/^\d{1,2}$/.test(input.precision.trim())) return { ok: false, error: precisionError };
  const precision = Number(input.precision.trim());
  if (precision > rules.maxPrecision) return { ok: false, error: precisionError };

  const supply = input.supply.trim().replace(/,/g, "");
  const match = /^(\d+)(?:\.(\d+))?$/.exec(supply);
  if (!match) return { ok: false, error: "supply" };
  const [, whole, fraction = ""] = match;
  if (fraction.length > precision) return { ok: false, error: "supply" };
  const base = BigInt(whole + fraction.padEnd(precision, "0"));
  if (base <= 0n || base > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, error: "supply" };

  if (!rules.domain) return { ok: true, ticker, name, precision, amount: Number(base) };
  const domain = (input.domain ?? "").trim().toLowerCase();
  if (!DOMAIN.test(domain)) return { ok: false, error: "domain" };
  return { ok: true, ticker, name, precision, amount: Number(base), domain };
}
