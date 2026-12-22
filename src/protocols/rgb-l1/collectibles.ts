/**
 * RGB collectibles: UDA (one indivisible token with a media and attachments)
 * and CFA (a fungible series with a media). Issuance and media reads go through
 * wallet-engine methods an older engine or rgb-lib-wasm build lacks, so every
 * caller feature-detects them here.
 */

export type RgbIssueSchema = "nia" | "uda" | "cfa";

/** A media file as it crosses the extension message port. */
export interface RgbMediaPayload {
  /** Base64 of the file bytes. */
  data: string;
  mime: string;
}

export interface RgbCollectibleIssueParams {
  schema: "uda" | "cfa";
  ticker?: string;
  name: string;
  details?: string | null;
  precision?: number;
  amounts?: number[];
  media?: RgbMediaPayload | null;
  attachments?: RgbMediaPayload[];
}

/**
 * Every media is held in the wallet snapshot that is rewritten on each flush,
 * and uploaded to the transport proxy on each send, so keep them small.
 */
export const MAX_RGB_MEDIA_BYTES = 1024 * 1024;
export const MAX_RGB_MEDIA_TOTAL_BYTES = 4 * 1024 * 1024;
export const MAX_RGB_ATTACHMENTS = 8;
export const RGB_MEDIA_MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

type MediaInput = { bytes: Uint8Array; mime: string };

type CollectibleAdapter = {
  protocolName?: string;
  issueAssetUda?: (p: {
    ticker: string;
    name: string;
    details?: string | null;
    precision?: number;
    media?: MediaInput | null;
    attachments?: MediaInput[];
  }) => Promise<{ id: string; metadata?: Record<string, unknown> } & Record<string, unknown>>;
  issueAssetCfa?: (p: {
    name: string;
    details?: string | null;
    precision?: number;
    amounts: number[];
    media?: MediaInput | null;
  }) => Promise<{ id: string; metadata?: Record<string, unknown> } & Record<string, unknown>>;
  getAssetMedia?: (digest: string) => Promise<Uint8Array | null>;
};

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * The collectible schemas a concrete RGB-L1 adapter can issue: the engine must
 * have the method and, once connected, the rgb-lib-wasm wallet the binding.
 */
export function supportedCollectibleSchemas(adapter: unknown): Array<"uda" | "cfa"> {
  const a = adapter as CollectibleAdapter & { account?: Record<string, unknown> };
  const has = (m: "issueAssetUda" | "issueAssetCfa") =>
    typeof a?.[m] === "function" && (!a.account || typeof a.account[m] === "function");
  const out: Array<"uda" | "cfa"> = [];
  if (has("issueAssetUda")) out.push("uda");
  if (has("issueAssetCfa")) out.push("cfa");
  return out;
}

/** Same, through the lazy facade when the adapter is one. */
export async function collectibleIssueSchemas(adapter: unknown): Promise<Array<"uda" | "cfa">> {
  const facade = adapter as { collectibleIssueSchemas?: () => Promise<Array<"uda" | "cfa">> };
  if (typeof facade?.collectibleIssueSchemas === "function") {
    return facade.collectibleIssueSchemas().catch(() => []);
  }
  return supportedCollectibleSchemas(adapter);
}

function decodeMedia(field: string, m: RgbMediaPayload): MediaInput {
  if (typeof m?.data !== "string" || typeof m?.mime !== "string" || !RGB_MEDIA_MIME.test(m.mime)) {
    throw new Error(`${field} must be { data: base64, mime: "type/subtype" }`);
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(m.data);
  } catch {
    throw new Error(`${field} is not valid base64`);
  }
  if (bytes.length === 0) throw new Error(`${field} is empty`);
  if (bytes.length > MAX_RGB_MEDIA_BYTES) {
    throw new Error(`${field} exceeds ${MAX_RGB_MEDIA_BYTES / 1024} KiB`);
  }
  return { bytes, mime: m.mime.toLowerCase() };
}

/** Decode and bound the media of an issuance request; throws a readable error. */
export function decodeCollectibleMedia(
  p: Pick<RgbCollectibleIssueParams, "media" | "attachments" | "schema">,
): {
  media: MediaInput | null;
  attachments: MediaInput[];
} {
  const rawAttachments = p.attachments ?? [];
  if (!Array.isArray(rawAttachments)) throw new Error("attachments must be an array");
  if (p.schema === "cfa" && rawAttachments.length > 0) {
    throw new Error("attachments are only supported for UDA assets");
  }
  if (rawAttachments.length > MAX_RGB_ATTACHMENTS) {
    throw new Error(`at most ${MAX_RGB_ATTACHMENTS} attachments are supported`);
  }
  const media = p.media ? decodeMedia("media", p.media) : null;
  const attachments = rawAttachments.map((a, i) => decodeMedia(`attachments[${i}]`, a));
  const total = [media, ...attachments].reduce((n, m) => n + (m?.bytes.length ?? 0), 0);
  if (total > MAX_RGB_MEDIA_TOTAL_BYTES) {
    throw new Error(`media exceed ${MAX_RGB_MEDIA_TOTAL_BYTES / (1024 * 1024)} MiB in total`);
  }
  return { media, attachments };
}

/** Issue a UDA or CFA on the adapter, in the `{ assetId, asset }` shape NIA issuance returns. */
export async function issueRgbCollectible(
  adapter: unknown,
  p: RgbCollectibleIssueParams,
): Promise<{ assetId: string; asset: Record<string, unknown> }> {
  const a = adapter as CollectibleAdapter;
  const { media, attachments } = decodeCollectibleMedia(p);
  const details = p.details?.trim() ? p.details.trim() : null;
  let issued: { id: string } & Record<string, unknown>;
  if (p.schema === "uda") {
    if (typeof a?.issueAssetUda !== "function")
      throw new Error("UDA issuance is not supported by this wallet");
    issued = await a.issueAssetUda({
      ticker: String(p.ticker ?? ""),
      name: p.name,
      details,
      precision: 0,
      media,
      attachments,
    });
  } else {
    if (typeof a?.issueAssetCfa !== "function")
      throw new Error("CFA issuance is not supported by this wallet");
    issued = await a.issueAssetCfa({
      name: p.name,
      details,
      precision: Number(p.precision ?? 0),
      amounts: (p.amounts ?? []).map(Number),
      media,
    });
  }
  if (!issued?.id) throw new Error("RGB issuance returned no asset id");
  return {
    assetId: issued.id,
    asset: JSON.parse(JSON.stringify(issued)) as Record<string, unknown>,
  };
}

/** The stored bytes of a media as base64, or null when the wallet cannot serve them. */
export async function readRgbMedia(adapter: unknown, digest: string): Promise<string | null> {
  const a = adapter as CollectibleAdapter;
  if (!/^[0-9a-f]{64}$/i.test(digest) || typeof a?.getAssetMedia !== "function") return null;
  const bytes = await a.getAssetMedia(digest);
  return bytes && bytes.length > 0 ? bytesToBase64(bytes) : null;
}

export interface RgbMediaRef {
  digest: string;
  mime: string;
}

/** What the UI shows of a UDA/CFA, read from the engine's `UnifiedAsset.metadata`. */
export interface RgbCollectibleView {
  schema: "Uda" | "Cfa";
  details: string | null;
  media: RgbMediaRef | null;
  attachments: RgbMediaRef[];
}

function mediaRef(raw: unknown): RgbMediaRef | null {
  const r = raw as { digest?: unknown; mime?: unknown } | null;
  if (!r || typeof r.digest !== "string" || !/^[0-9a-f]{64}$/i.test(r.digest)) return null;
  return {
    digest: r.digest,
    mime: typeof r.mime === "string" ? r.mime : "application/octet-stream",
  };
}

export function collectibleFromMetadata(metadata: unknown): RgbCollectibleView | undefined {
  const m = metadata as Record<string, unknown> | null | undefined;
  if (!m || (m.schema !== "Uda" && m.schema !== "Cfa")) return undefined;
  const token = (m.token ?? null) as {
    media?: unknown;
    attachments?: unknown;
    details?: unknown;
  } | null;
  const attachments = Object.entries((token?.attachments ?? {}) as Record<string, unknown>)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, v]) => mediaRef(v))
    .filter((r): r is RgbMediaRef => r !== null);
  const details = typeof m.details === "string" && m.details ? m.details : null;
  return {
    schema: m.schema,
    details,
    media: mediaRef(token?.media) ?? mediaRef(m.media),
    attachments,
  };
}
