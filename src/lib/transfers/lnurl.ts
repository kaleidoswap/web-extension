import { isLocalNetworkHost, resolveHostIpsViaDoh } from "@/lib/runtime/network-safety";
export { isLocalNetworkHost } from "@/lib/runtime/network-safety";
import { parseLnUrlPayResponse } from "@getalby/lightning-tools";
import type { LnUrlPayResponse } from "@getalby/lightning-tools";
import { bech32 } from "@scure/base";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hexToBytes, bytesToHex } from "@noble/hashes/utils.js";
import { getInvoiceDescriptionHash, getInvoiceDescription, getInvoiceAmountMsat } from "./bolt11";
import { log } from "@/lib/log";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type { LnUrlPayResponse };

export interface ResolvedLnurlPay {
  kind: "lightning-address" | "lnurl-pay";
  /** Parsed LNURL-pay service parameters (min/max amounts, description, etc.) */
  params: LnUrlPayResponse;
  /** The original input that was resolved */
  input: string;
  /** Internal: LNURL-pay callback URL, checked against the host that served it */
  _callbackUrl?: string;
}

export type LnurlSuccessAction =
  | { tag: "message"; message: string }
  | { tag: "url"; description: string; url: string }
  | { tag: "aes"; description: string; ciphertext: string; iv: string };

export interface ResolvedLnurlInvoice {
  paymentRequest: string;
  paymentHash: string;
  amountMsat: number;
  successAction?: LnurlSuccessAction;
}

export interface ResolvedLnurlAuth {
  /** k1 challenge as 64-hex string */
  k1: string;
  /** The exact URL to GET (with k1/sig/key params appended) */
  url: string;
  /** Hostname used as the domain identifier for the linking key */
  host: string;
  tag: "loginRequest";
}

export interface ResolvedLnurlChannelPeer {
  pubkey: string;
  host: string;
  port: number;
}

export interface ResolvedLnurlWithdraw {
  k1: string;
  callback: string;
  domain: string;
  defaultDescription: string;
  /** Min withdrawable in msat (per service) */
  minWithdrawable: number;
  /** Max withdrawable in msat (per service) */
  maxWithdrawable: number;
  tag: "withdrawRequest";
}

export interface ResolvedLnurlChannel {
  uri: string;
  k1: string;
  callback: string;
  domain: string;
  peer: ResolvedLnurlChannelPeer;
  tag: "channelRequest";
}

// ---------------------------------------------------------------------------
// URL safety
// ---------------------------------------------------------------------------

/**
 * Per LUD-01 LNURL endpoints must be HTTPS, with the exception of `.onion`
 * services where plain HTTP is permitted (Tor provides the transport
 * authentication).
 */
export class LocalLnurlError extends Error {}

function enforceSafeUrl(url: string, label = "URL"): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} is not a valid URL: ${url}`);
  }
  if (parsed.username || parsed.password) throw new Error(`${label} must not contain credentials`);
  if (isLocalNetworkHost(parsed.hostname)) {
    throw new LocalLnurlError(`${label} must not point to a local or private network host`);
  }
  if (parsed.protocol === "https:") return;
  if (parsed.protocol === "http:" && parsed.hostname.endsWith(".onion")) return;
  throw new Error(`${label} must use HTTPS (or .onion)`);
}

/**
 * Verify that an LNURL host's DNS answers (via DoH) do not resolve to a local
 * or private network address. Skips `.onion` services (not in public DNS).
 */
export async function assertPublicLnurlHost(
  url: string,
  options: { resolveHostIps?: (hostname: string) => Promise<string[]> } = {},
): Promise<void> {
  enforceSafeUrl(url, "LNURL");
  const parsed = new URL(url);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostname.endsWith(".onion")) return;
  const literalIp = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":");
  if (literalIp) return;
  const resolveHostIps = options.resolveHostIps ?? resolveHostIpsViaDoh;
  let ips: string[];
  try {
    ips = await resolveHostIps(hostname);
  } catch {
    throw new LocalLnurlError(`Could not verify LNURL host ${hostname}`);
  }
  if (ips.length === 0 || ips.some(isLocalNetworkHost)) {
    throw new LocalLnurlError("LNURL host resolves to a local or private network address");
  }
}

// ---------------------------------------------------------------------------
// Bech32 LNURL decode
// ---------------------------------------------------------------------------

/**
 * Decode an `lnurl1...` bech32 string to its underlying URL.
 * Strips `lightning:` prefix; tolerates upper-case (common in QR codes) by
 * lower-casing before bech32 decode.
 */
export function decodeLnurlBech32(input: string): string {
  let cleaned = normalizeLnurlInput(input).value;

  if (!cleaned.toLowerCase().startsWith("lnurl1")) {
    enforceSafeUrl(cleaned, "LNURL");
    return cleaned;
  }

  // bech32 (the RFC) is case-insensitive but bech32.decode demands a single
  // case. QR-encoded LNURLs are uppercase by convention to maximise QR
  // density; normalise here.
  cleaned = cleaned.toLowerCase();

  const decoded = bech32.decode(cleaned as `lnurl1${string}`, 2048);
  const bytes = bech32.fromWords(decoded.words);
  const url = new TextDecoder().decode(new Uint8Array(bytes));
  enforceSafeUrl(url, "LNURL");
  return url;
}

/** Hostname an LNURL or Lightning address will be fetched from. */
export function lnurlTargetHostname(input: string): string {
  const normalized = normalizeLnurlInput(input);
  if (normalized.kind === "lightning-address") {
    return normalized.value.slice(normalized.value.lastIndexOf("@") + 1).toLowerCase();
  }
  const url = normalized.kind === "bech32" ? decodeLnurlBech32(normalized.value) : normalized.value;
  return new URL(url).hostname.toLowerCase();
}

export type NormalizedLnurlInput =
  | { kind: "lightning-address"; value: string }
  | { kind: "bech32"; value: string }
  | { kind: "url"; value: string };

export function normalizeLnurlInput(input: string): NormalizedLnurlInput {
  let trimmed = input.trim();
  if (!trimmed) throw new Error("Input is not a Lightning address or LNURL");

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("web+lightning:")) {
    trimmed = trimmed.slice("web+lightning:".length);
  } else if (lower.startsWith("lightning:")) {
    trimmed = trimmed.slice("lightning:".length);
  }

  const strippedLower = trimmed.toLowerCase();
  if (isLightningAddress(trimmed)) {
    return { kind: "lightning-address", value: trimmed };
  }
  if (strippedLower.startsWith("lnurl:")) {
    trimmed = trimmed.slice("lnurl:".length);
  }
  if (trimmed.toLowerCase().startsWith("lnurl1")) {
    return { kind: "bech32", value: trimmed };
  }

  const schemeMatch = trimmed.match(/^lnurl[pwc]:(.+)$/i);
  if (schemeMatch) {
    return { kind: "url", value: normalizeLnurlUrlCandidate(schemeMatch[1]) };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return { kind: "url", value: normalizeLnurlUrlCandidate(trimmed) };
  }

  // Accept URL-ish inputs such as `example.com/.well-known/lnurlp/alice`.
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d{1,5})?(?:\/|$)/i.test(trimmed)) {
    return { kind: "url", value: normalizeLnurlUrlCandidate(trimmed) };
  }

  throw new Error("Input is not a Lightning address or LNURL");
}

function normalizeLnurlUrlCandidate(candidate: string): string {
  const raw = candidate.trim();
  if (!raw) throw new Error("Input is not a Lightning address or LNURL");
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/+/, "")}`;
  enforceSafeUrl(url, "LNURL");
  return new URL(url).toString();
}

export function isLnurl(input: string): boolean {
  try {
    return normalizeLnurlInput(input).kind !== "lightning-address";
  } catch {
    return false;
  }
}

export function isLightningAddress(input: string): boolean {
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(input.trim());
}

function assertValidCallback(callback: unknown): string {
  if (typeof callback !== "string" || !callback) {
    throw new Error("Invalid or missing callback URL from LNURL endpoint");
  }
  enforceSafeUrl(callback, "LNURL callback");
  return callback;
}

/** LUD-16: a `.onion` Lightning address is served over plain HTTP. */
function lightningAddressOrigin(host: string): string {
  return `${host.endsWith(".onion") ? "http" : "https"}://${host}`;
}

/** Browser redirects cannot be inspected before the next request. */
async function fetchLnurl(url: string): Promise<Response> {
  enforceSafeUrl(url, "LNURL");
  const response = await fetch(url, { redirect: "error", credentials: "omit" });
  if (response.redirected) throw new Error("Unexpected LNURL redirect");
  return response;
}

function assertValidK1(k1: unknown): string {
  if (typeof k1 !== "string" || !/^[0-9a-fA-F]{64}$/.test(k1)) {
    throw new Error("Invalid or missing k1 challenge from LNURL endpoint");
  }
  return k1.toLowerCase();
}

// ---------------------------------------------------------------------------
// LNURL-pay
// ---------------------------------------------------------------------------

export async function resolveLnurlPayParams(input: string): Promise<ResolvedLnurlPay> {
  const normalized = normalizeLnurlInput(input);

  if (normalized.kind === "lightning-address") {
    return resolveLightningAddress(normalized.value);
  }
  if (normalized.kind === "bech32" || normalized.kind === "url") {
    return resolveRawLnurl(input);
  }
  throw new Error("Input is not a Lightning address or LNURL");
}

/**
 * The service behind a well-formed Lightning address or LNURL could not be
 * reached, or did not answer with LNURL data. The address itself may be fine,
 * so a retry can succeed.
 */
export class LnurlUnreachableError extends Error {
  readonly host: string;
  /** HTTP status when the host answered; absent for a network failure. */
  readonly status?: number;

  constructor(message: string, host: string, status?: number) {
    super(message);
    this.name = "LnurlUnreachableError";
    this.host = host;
    this.status = status;
  }
}

async function fetchLnurlJson(
  url: string,
  unreachableMessage: (status: number | undefined, cause?: unknown) => string,
): Promise<{ data: Record<string, unknown> }> {
  enforceSafeUrl(url, "LNURL");
  const host = new URL(url).hostname;
  let response: Response;
  try {
    response = await fetchLnurl(url);
  } catch (err) {
    throw new LnurlUnreachableError(unreachableMessage(undefined, err), host);
  }
  if (!response.ok) {
    throw new LnurlUnreachableError(unreachableMessage(response.status), host, response.status);
  }
  try {
    return { data: await response.json() };
  } catch (err) {
    // Answered, but not with LNURL data (an HTML error page, a captive portal).
    throw new LnurlUnreachableError(unreachableMessage(undefined, err), host, response.status);
  }
}

async function resolveLightningAddress(address: string): Promise<ResolvedLnurlPay> {
  const lower = address.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  const requestUrl = `${lightningAddressOrigin(lower.slice(at + 1))}/.well-known/lnurlp/${encodeURIComponent(lower.slice(0, at))}`;
  const { data } = await fetchLnurlJson(
    requestUrl,
    () => `Could not resolve Lightning address: ${address}`,
  );
  return payRequestFrom(data, address, "lightning-address");
}

async function resolveRawLnurl(lnurl: string): Promise<ResolvedLnurlPay> {
  const url = decodeLnurlBech32(lnurl);

  const { data } = await fetchLnurlJson(url, (status, cause) =>
    status === undefined
      ? cause instanceof Error
        ? cause.message
        : String(cause)
      : `LNURL endpoint returned ${status}`,
  );
  if (data.tag === "withdrawRequest") {
    throw new Error("This is an LNURL-withdraw code. Use the Receive screen to redeem it.");
  }
  return payRequestFrom(data, lnurl, "lnurl-pay");
}

async function payRequestFrom(
  data: Record<string, unknown>,
  input: string,
  kind: ResolvedLnurlPay["kind"],
): Promise<ResolvedLnurlPay> {
  if (data.status === "ERROR") {
    throw new Error((data.reason as string | undefined) ?? "LNURL endpoint returned an error");
  }
  if (data.tag !== "payRequest") {
    throw new Error(`Unsupported LNURL tag: ${String(data.tag)}`);
  }
  const callback = assertValidCallback(data.callback);
  const params = await parseLnUrlPayResponse(data as Parameters<typeof parseLnUrlPayResponse>[0]);
  return { kind, params, input, _callbackUrl: callback };
}

/**
 * LNURL-pay limits in whole sats. `params.min`/`params.max` are msat (LUD-06
 * minSendable/maxSendable): round the min up and the max down so every sat
 * amount inside the range is payable.
 */
export function lnurlPayLimitsSat(params: Pick<LnUrlPayResponse, "min" | "max">): {
  minSat: number;
  maxSat: number;
} {
  return { minSat: Math.ceil(params.min / 1000), maxSat: Math.floor(params.max / 1000) };
}

/** The fixed amount in sats when the service accepts exactly one, else null. */
export function lnurlPayFixedAmountSat(
  params: Pick<LnUrlPayResponse, "min" | "max">,
): number | null {
  const { minSat, maxSat } = lnurlPayLimitsSat(params);
  return minSat === maxSat && minSat > 0 ? minSat : null;
}

/** What WithdrawAmountInput shows: its limits are labelled sats. */
export function lnurlPayDisplayData(resolved: ResolvedLnurlPay): {
  params: { min: number; max: number; description?: string };
} {
  const { minSat, maxSat } = lnurlPayLimitsSat(resolved.params);
  return { params: { min: minSat, max: maxSat, description: resolved.params.description } };
}

/**
 * Request an invoice from a resolved LNURL-pay service, verifying:
 *
 *   - amount is within `[minSendable, maxSendable]`
 *   - comment length ≤ `commentAllowed` (truncates if larger)
 *   - returned invoice's description hash matches sha256(metadata)  (LUD-06)
 *   - returned invoice amount matches the requested amount         (LUD-06)
 *
 * Failing any of these throws — never proceed to a sendPayment against an
 * invoice we can't tie back to the LNURL service's metadata.
 */
export async function requestLnurlPayInvoice(
  resolved: ResolvedLnurlPay,
  satoshi: number,
  comment?: string,
): Promise<ResolvedLnurlInvoice> {
  const amountMsat = Math.floor(satoshi * 1000);
  const min = resolved.params.min;
  const max = resolved.params.max;

  if (amountMsat < min || amountMsat > max) {
    const { minSat, maxSat } = lnurlPayLimitsSat(resolved.params);
    throw new Error(`Amount ${satoshi} sat is out of range [${minSat}, ${maxSat}]`);
  }

  let commentParam: string | undefined;
  const allowed = resolved.params.commentAllowed ?? 0;
  if (comment && allowed > 0) {
    commentParam = comment.length > allowed ? comment.slice(0, allowed) : comment;
  } else if (comment && allowed === 0) {
    // Service does not allow comments — silently drop rather than fail.
    commentParam = undefined;
  }

  const rawCallback = resolved._callbackUrl ?? resolved.params.callback;
  if (!rawCallback) {
    throw new Error("No callback URL available for invoice request");
  }
  const callbackUrl = assertValidCallback(rawCallback);

  const url = new URL(callbackUrl);
  url.searchParams.set("amount", String(amountMsat));
  if (commentParam) url.searchParams.set("comment", commentParam);

  const response = await fetchLnurl(url.toString());
  if (!response.ok) {
    throw new Error(`Invoice request failed with status ${response.status}`);
  }
  const data = await response.json();
  if (data.status === "ERROR") {
    throw new Error(data.reason ?? "Invoice request failed");
  }
  if (typeof data.pr !== "string" || !data.pr) {
    throw new Error("No payment request returned from LNURL service");
  }

  // ---- LUD-06 verification -------------------------------------------------
  const expectedHash = resolved.params.metadataHash;
  if (expectedHash) {
    const descHash = getInvoiceDescriptionHash(data.pr);
    if (descHash) {
      if (descHash.toLowerCase() !== expectedHash.toLowerCase()) {
        throw new Error(
          "LNURL-pay invoice description hash does not match service metadata — refusing to pay",
        );
      }
    } else {
      // LUD-06 says the invoice must carry `h` = sha256(metadata), but large
      // services (Wallet of Satoshi among them) send a plain `d` description
      // instead. Accept that only when it equals the text/plain entry of the
      // metadata we were served — the same binding, encoded weakly — and keep
      // refusing an invoice that carries neither.
      const description = getInvoiceDescription(data.pr);
      const expectedDescription = resolved.params.description;
      if (!description || !expectedDescription || description !== expectedDescription) {
        throw new Error("LNURL-pay invoice missing description hash — refusing to pay");
      }
    }
  }
  // `getInvoiceAmountMsat` returns null for an amountless invoice *and* for any
  // HRP it fails to parse — the two are indistinguishable here. Accepting null
  // as "no mismatch" would fail open: a malicious service could return an
  // invoice our parser can't read but the paying node can, skipping the cap
  // entirely (and on the allowance path, without any confirmation prompt).
  // LUD-06 requires the invoice amount to equal the requested amount, so an
  // undeterminable amount is refused — same posture as the hash check above.
  let invoiceMsat: number | null;
  try {
    invoiceMsat = getInvoiceAmountMsat(data.pr);
  } catch {
    invoiceMsat = null;
  }
  if (invoiceMsat === null) {
    throw new Error("LNURL-pay invoice amount could not be determined — refusing to pay");
  }
  if (invoiceMsat !== amountMsat) {
    throw new Error(
      `LNURL-pay invoice amount (${invoiceMsat} msat) does not match requested (${amountMsat} msat)`,
    );
  }

  const successAction = parseSuccessAction(data.successAction);

  return {
    paymentRequest: data.pr,
    paymentHash: "",
    amountMsat,
    successAction,
  };
}

/**
 * Parse a LUD-09 successAction payload. We surface `url` / `message` to the
 * caller; `aes` is forwarded as-is (decryption with the payment preimage
 * must happen after the invoice is paid). Returns `undefined` for shapes
 * we can't validate.
 */
export function parseSuccessAction(raw: unknown): LnurlSuccessAction | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.tag === "message" && typeof obj.message === "string") {
    return { tag: "message", message: obj.message.slice(0, 144) };
  }
  if (obj.tag === "url" && typeof obj.url === "string" && typeof obj.description === "string") {
    try {
      const parsed = new URL(obj.url);
      if (parsed.protocol !== "https:") return undefined; // refuse non-https
      return { tag: "url", url: parsed.toString(), description: obj.description.slice(0, 144) };
    } catch {
      return undefined;
    }
  }
  if (
    obj.tag === "aes" &&
    typeof obj.ciphertext === "string" &&
    typeof obj.iv === "string" &&
    typeof obj.description === "string"
  ) {
    return {
      tag: "aes",
      ciphertext: obj.ciphertext,
      iv: obj.iv,
      description: obj.description.slice(0, 144),
    };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// LNURL-auth (LUD-04 / LUD-05)
//
// The LNURL itself encodes a URL with `tag=login&k1=<hex>`; per LUD-04 the
// wallet does NOT need to GET it first — k1 is already in the query
// string. We append `sig=` + `key=` to that exact URL and GET it.
// ---------------------------------------------------------------------------

export async function resolveLnurlAuth(input: string): Promise<ResolvedLnurlAuth> {
  const url = decodeLnurlBech32(input);
  const parsed = new URL(url);

  // Common case: k1 in the URL query (per LUD-04).
  const queryTag = parsed.searchParams.get("tag");
  const queryK1 = parsed.searchParams.get("k1");
  if (queryTag === "login" && queryK1) {
    return {
      k1: assertValidK1(queryK1),
      url,
      host: parsed.hostname,
      tag: "loginRequest",
    };
  }

  // Fallback for services that return the login params via JSON.
  const response = await fetchLnurl(url);
  if (!response.ok) {
    throw new Error(`LNURL endpoint returned ${response.status}`);
  }
  const data = await response.json();
  if (data.status === "ERROR") {
    throw new Error(data.reason ?? "LNURL endpoint returned an error");
  }
  if (data.tag !== "login") {
    throw new Error(`Unsupported LNURL tag: ${data.tag}`);
  }
  return {
    k1: assertValidK1(data.k1),
    url,
    host: parsed.hostname,
    tag: "loginRequest",
  };
}

/**
 * Complete an LNURL-auth flow. The caller provides a **domain-scoped
 * linking key** (per LUD-04 derivation `m/138'/long1/long2/long3/long4`,
 * see `src/lib/wallet/lnurl-auth-key.ts`). Do NOT pass a general-purpose
 * wallet key — it would expose the wallet's identity to every LNURL-auth
 * service.
 */
export async function performLnurlAuth(
  resolved: ResolvedLnurlAuth,
  linkingPrivateKey: Uint8Array,
): Promise<void> {
  const k1Bytes = hexToBytes(resolved.k1);
  // DER-encoded ECDSA signature per LUD-04. `lowS: true` ensures canonical
  // form so strict servers accept it. `prehash: false` because k1 is already
  // a 32-byte hash that we sign over directly.
  const sigDer = secp256k1.sign(k1Bytes, linkingPrivateKey, {
    format: "der",
    prehash: false,
    lowS: true,
  });
  const sigDerHex = bytesToHex(sigDer);
  const pubkey = secp256k1.getPublicKey(linkingPrivateKey, true);

  // Append params to the ORIGINAL URL — preserving any existing query (e.g.
  // tag=login&k1=…) — rather than to a `callback` field, which LNURL-auth
  // services typically do not return. Per LUD-04 the only params are sig/key
  // (k1/tag already in the URL); we deliberately do NOT add extras like a
  // freshness `t`, since strict verifiers (e.g. bitrefill) can reject unknown
  // query params — k1 is already the anti-replay nonce.
  const loginURL = new URL(resolved.url);
  loginURL.searchParams.set("sig", sigDerHex);
  loginURL.searchParams.set("key", bytesToHex(pubkey));

  let response: Response;
  try {
    response = await fetchLnurl(loginURL.toString());
  } catch (err) {
    // A network/CORS TypeError almost always means we lack host permission for
    // this service — surface an actionable message instead of "Failed to fetch".
    if (!(await hasOriginPermission(resolved.url))) {
      log.warn("[LNURL-auth] callback fetch failed without host permission", err);
      // eslint-disable-next-line preserve-caught-error -- actionable hint replaces the opaque fetch TypeError; original logged above
      throw new Error(
        `Network permission needed for ${resolved.host}. Approve the access prompt and try again.`,
      );
    }
    throw err;
  }
  // LUD-04 success is `{status:"OK"}`, but real services deviate: some return a
  // bare 2xx, a redirect to a dashboard, or non-JSON. Treating anything that
  // isn't `{status:"OK"}` as failure made successful logins (e.g. LN Markets)
  // report an error. So: only an EXPLICIT `{status:"ERROR"}` or a non-2xx
  // response is a failure; any other 2xx is success.
  const data = (await response.json().catch(() => null)) as {
    status?: string;
    reason?: string;
  } | null;
  const status = typeof data?.status === "string" ? data.status.toUpperCase() : undefined;

  if (status === "ERROR") {
    throw new Error(data?.reason ?? "LNURL-auth rejected by the service");
  }
  if (!response.ok) {
    throw new Error(`LNURL-auth callback failed with status ${response.status}`);
  }
  log.info("[LNURL-auth] callback ok", {
    host: resolved.host,
    httpStatus: response.status,
    body: status ?? "(non-JSON 2xx)",
  });
}

// ---------------------------------------------------------------------------
// LNURL-withdraw
// ---------------------------------------------------------------------------

export async function resolveLnurlWithdraw(input: string): Promise<ResolvedLnurlWithdraw> {
  const url = decodeLnurlBech32(input);
  const response = await fetchLnurl(url);
  if (!response.ok) {
    throw new Error(`LNURL endpoint returned ${response.status}`);
  }
  const data = await response.json();
  if (data.status === "ERROR") {
    throw new Error(data.reason ?? "LNURL endpoint returned an error");
  }
  if (data.tag !== "withdrawRequest") {
    throw new Error(`Unsupported LNURL tag: ${data.tag}`);
  }

  const callback = assertValidCallback(data.callback);
  const k1 = assertValidK1(data.k1);
  const minWithdrawable =
    typeof data.minWithdrawable === "number" && Number.isFinite(data.minWithdrawable)
      ? data.minWithdrawable
      : 0;
  const maxWithdrawable =
    typeof data.maxWithdrawable === "number" && Number.isFinite(data.maxWithdrawable)
      ? data.maxWithdrawable
      : 0;
  if (maxWithdrawable < minWithdrawable) {
    throw new Error("LNURL-withdraw range is invalid (max < min)");
  }

  return {
    k1,
    callback,
    domain: new URL(callback).hostname,
    defaultDescription: typeof data.defaultDescription === "string" ? data.defaultDescription : "",
    minWithdrawable,
    maxWithdrawable,
    tag: "withdrawRequest",
  };
}

export async function requestLnurlWithdraw(
  resolved: ResolvedLnurlWithdraw,
  invoice: string,
  amountMsat?: number,
): Promise<void> {
  if (amountMsat !== undefined) {
    if (amountMsat < resolved.minWithdrawable || amountMsat > resolved.maxWithdrawable) {
      throw new Error(
        `Withdraw amount ${amountMsat} msat outside service range [${resolved.minWithdrawable}, ${resolved.maxWithdrawable}]`,
      );
    }
  }
  const url = new URL(resolved.callback);
  url.searchParams.set("k1", resolved.k1);
  url.searchParams.set("pr", invoice);

  const response = await fetchLnurl(url.toString());
  if (!response.ok) {
    throw new Error(`LNURL-withdraw callback failed with status ${response.status}`);
  }
  const data = await response.json();
  if (data.status !== "OK") {
    throw new Error(data.reason ?? "LNURL-withdraw failed");
  }
}

// ---------------------------------------------------------------------------
// LNURL-channel
// ---------------------------------------------------------------------------

/**
 * Parse a "pubkey@host:port" LN node URI.
 *
 * Host may be an IPv4 address, IPv6 in brackets, hostname or `.onion`.
 * Port is required by LUD-07 (services that omit it are non-compliant).
 */
export function parseNodeUri(uri: string): ResolvedLnurlChannelPeer {
  const at = uri.indexOf("@");
  if (at <= 0) throw new Error(`Invalid node URI (missing @): ${uri}`);
  const pubkey = uri.slice(0, at);
  if (!/^[0-9a-fA-F]{66}$/.test(pubkey)) {
    throw new Error("Invalid node URI (pubkey must be 33-byte compressed hex)");
  }
  const remainder = uri.slice(at + 1);
  const lastColon = remainder.lastIndexOf(":");
  if (lastColon < 0) throw new Error(`Invalid node URI (missing port): ${uri}`);
  const rawHost = remainder.slice(0, lastColon).replace(/^\[|\]$/g, "");
  // Canonicalised the way a resolver would read it, so `127.1` or `0x7f.1` is seen as loopback.
  const literal = rawHost.includes(":") ? `[${rawHost}]` : rawHost;
  if (!/^[a-z0-9.:-]+$/i.test(rawHost) || !URL.canParse(`http://${literal}`)) {
    throw new Error(`Invalid node URI host: ${remainder}`);
  }
  const host = new URL(`http://${literal}`).hostname.replace(/^\[|\]$/g, "");
  const port = Number(remainder.slice(lastColon + 1));
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`Invalid node URI port: ${remainder}`);
  }
  return { pubkey: pubkey.toLowerCase(), host, port };
}

export async function resolveLnurlChannel(input: string): Promise<ResolvedLnurlChannel> {
  const url = decodeLnurlBech32(input);
  const response = await fetchLnurl(url);
  if (!response.ok) {
    throw new Error(`LNURL endpoint returned ${response.status}`);
  }
  const data = await response.json();
  if (data.status === "ERROR") {
    throw new Error(data.reason ?? "LNURL endpoint returned an error");
  }
  if (data.tag !== "channelRequest") {
    throw new Error(`Unsupported LNURL tag: ${data.tag}`);
  }

  const callback = assertValidCallback(data.callback);
  const k1 = assertValidK1(data.k1);
  if (typeof data.uri !== "string" || !data.uri) {
    throw new Error("Invalid node URI from LNURL-channel endpoint");
  }
  const peer = parseNodeUri(data.uri);
  if (isLocalNetworkHost(peer.host) && !isLocalNetworkHost(new URL(url).hostname)) {
    throw new Error("LNURL-channel node must not be on a local or private network host");
  }

  return {
    uri: `${peer.pubkey}@${peer.host.includes(":") ? `[${peer.host}]` : peer.host}:${peer.port}`,
    k1,
    callback,
    domain: new URL(callback).hostname,
    peer,
    tag: "channelRequest",
  };
}

export async function requestLnurlChannel(
  resolved: ResolvedLnurlChannel,
  localPubkey: string,
  options: { private?: boolean; cancel?: boolean } = {},
): Promise<void> {
  const url = new URL(resolved.callback);
  url.searchParams.set("k1", resolved.k1);
  url.searchParams.set("remoteid", localPubkey);
  url.searchParams.set("private", options.private ? "1" : "0");
  if (options.cancel) url.searchParams.set("cancel", "1");

  const response = await fetchLnurl(url.toString());
  if (!response.ok) {
    throw new Error(`LNURL-channel callback failed with status ${response.status}`);
  }
  const data = await response.json();
  if (data.status !== "OK") {
    throw new Error(data.reason ?? "LNURL-channel failed");
  }
}
