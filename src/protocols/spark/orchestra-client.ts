/**
 * Flashnet Orchestra REST API Client
 *
 * Spark BTC ↔ USDB and cross-chain swaps: stablecoins (USDC/USDT) and native assets
 * (ETH/SOL/TRX) on EVM/Solana/Tron ↔ BTC/USDB on Spark.
 *
 * API docs: https://docs.flashnet.xyz/orchestra/quotes
 * Base URL: https://orchestration.flashnet.xyz
 */

const BASE_URL = "https://orchestration.flashnet.xyz";

// API key — set via VITE_FLASHNET_ORCHESTRA_KEY in .env.
// esbuild inlines the value via `define` at build time, Vite replaces
// import.meta.env.* the same way. Typed as `string | undefined` so the
// missing-env-var case is explicit.
// PUBLIC-by-design: the key is shipped in the bundle — see .env.example.
const _ESBUILD_KEY: string | undefined = process.env.VITE_FLASHNET_ORCHESTRA_KEY;
const API_KEY: string = _ESBUILD_KEY || "";

// Startup guard: if the key was not inlined at build time, every authed
// endpoint (createQuote/getOrder/submitOrder/getStatus) will 401. Surface
// this loudly in the SW console so a misbuild is immediately obvious instead
// of looking like a runtime/network failure.
if (!API_KEY) {
  console.error(
    "[Orchestra] VITE_FLASHNET_ORCHESTRA_KEY is not set — Orchestra quote/submit " +
      "calls will fail with HTTP 401. Set it in the build/CI environment.",
  );
}

/**
 * Stable marker embedded in the auth-error message. Only `Error.message`
 * survives the background-SW → UI message boundary (see background-protocol.ts:
 * `sendResponse({ error: error?.message })`), so the UI matches on this token
 * rather than `instanceof OrchestraAuthError`.
 */
export const ORCHESTRA_AUTH_ERROR_CODE = "ORCHESTRA_AUTH_FAILED";

/**
 * Thrown when an authed Orchestra call fails due to a missing/invalid API key
 * (HTTP 401/403). Callers can detect this to show a "Bridge unavailable /
 * not configured" message instead of a generic "Quote failed".
 */
export class OrchestraAuthError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(
      `${ORCHESTRA_AUTH_ERROR_CODE}: Bridge is not configured or unavailable. ` +
        "The cross-chain service rejected the request (authentication failed).",
    );
    this.name = "OrchestraAuthError";
    this.status = status;
  }
}

/**
 * Marker for the `origin_required` rejection, matched by the UI across the
 * SW → popup boundary (only `Error.message` survives it).
 */
export const ORCHESTRA_ORIGIN_ERROR_CODE = "ORCHESTRA_ORIGIN_MISSING";

/**
 * Thrown when Orchestra rejects an authed request because it carried no
 * `Origin` header (403 `origin_required`). Client keys (`fnp_*`) require one.
 *
 * `Origin` is a forbidden header for `fetch()`, so it is injected by a
 * declarativeNetRequest rule — see `src/background/orchestra-origin.ts`. This
 * error means that injection isn't in effect, which historically manifested as
 * a bridge/withdraw tracker frozen on a non-terminal status while the order
 * itself completed server-side.
 */
export class OrchestraOriginError extends Error {
  constructor() {
    super(
      `${ORCHESTRA_ORIGIN_ERROR_CODE}: The cross-chain service rejected the ` +
        "request (missing Origin header). Order tracking is unavailable — the " +
        "transfer itself may still complete.",
    );
    this.name = "OrchestraOriginError";
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface OrchestraRouteAsset {
  chain: string;
  asset: string;
  contractAddress?: string;
  decimals: number;
  chainId?: number;
}

export interface OrchestraRoute {
  sourceChain: string;
  sourceAsset: string;
  destinationChain: string;
  destinationAsset: string;
  source?: OrchestraRouteAsset;
  destination?: OrchestraRouteAsset;
  /** Route supports exact-out quoting (pin the destination amount). */
  exactOutEligible?: boolean;
  /** Route supports exact-in / fixed source amount quoting. */
  fixedEligible?: boolean;
}

/** Which side of the swap the user pinned. */
export type OrchestraAmountMode = "exact_in" | "exact_out";

/**
 * `/estimate` and `/quote` report `route` as the hop path (an array of tickers,
 * e.g. ["USDT","USDC","USDB","BTC"]), whereas `/routes` reports route objects.
 * Both shapes are typed here so callers can't assume the wrong one — use
 * `routeHops()` to read it.
 */
export type OrchestraRoutePath = OrchestraRoute | string[];

export interface OrchestraSparkRoute extends OrchestraRoute {
  limits: {
    exactIn: {
      supported: boolean;
      requestAmount?: {
        minAmountSmallest?: string | null;
        maxAmountSmallest?: string | null;
      } | null;
    };
  };
}

export interface OrchestraEstimate {
  source?: OrchestraRouteAsset;
  destination?: OrchestraRouteAsset;
  estimatedOut: string;
  feeAmount: string;
  feeBps: number;
  totalFeeAmount: string;
  /** Extra fee some routes add on top of feeAmount; already in totalFeeAmount. */
  roundingFeeAmount?: string;
  feeAsset: string;
  route: OrchestraRoutePath;
  /** exact_out only: source amount needed to deliver the requested output. */
  requiredAmountIn?: string;
  amountMode?: OrchestraAmountMode;
}

export interface OrchestraQuote {
  readToken?: string;
  source?: OrchestraRouteAsset;
  destination?: OrchestraRouteAsset;
  recipientAddress?: string;
  depositMemo?: string;
  slippageBps?: number;
  quoteId: string;
  depositAddress: string;
  amountIn: string;
  estimatedOut: string;
  feeAmount: string;
  feeBps: number;
  totalFeeAmount: string;
  /** Extra fee some routes add on top of feeAmount; already in totalFeeAmount. */
  roundingFeeAmount?: string;
  feeAsset: string;
  route: OrchestraRoutePath;
  expiresAt: string;
  priceValidUntil?: string;
  minimumAmountOut?: string;
  minAmountOut?: string;
  lockedMinAmountOut?: string;
  amountMode?: OrchestraAmountMode;
  /** exact_out: the output the user pinned. */
  targetAmountOut?: string;
  /** exact_out: source amount to send to hit the target (pay this). */
  requiredAmountIn?: string;
  /** exact_out: the most source the order will consume (slippage ceiling). */
  maxAcceptedAmountIn?: string;
}

export type OrchestraOrderStatus =
  | "processing"
  | "confirming"
  | "bridging"
  | "swapping"
  | "awaiting_approval"
  | "refunding"
  | "delivering"
  | "completed"
  | "failed"
  | "expired"
  | "refunded";

export interface OrchestraOrderStage {
  stage: string;
  timestamp: string;
}

export interface OrchestraOrder {
  id: string;
  quoteId: string;
  status: OrchestraOrderStatus;
  amountIn?: string;
  amountOut?: string;
  destinationTxHash?: string;
  sourceTxHash?: string;
  depositAddress?: string;
  recipientAddress?: string;
  route?: OrchestraRoute;
  stages?: OrchestraOrderStage[];
  createdAt?: string;
  updatedAt?: string;
  /**
   * Per-order read capability token. Client keys (fnp_*) cannot read an order
   * with the partner key alone — the status endpoint returns
   * `read_token_required` — so the readToken issued at submit time must be
   * supplied on every status poll. We carry it on the order so it survives
   * session persistence / popup reopen.
   */
  readToken?: string;
}

export interface OrchestraOrderLookup {
  quote: OrchestraQuote | null;
  order: OrchestraOrder | null;
  stages?: OrchestraOrderStage[];
}

export interface CreateQuoteParams {
  sourceChain: string;
  sourceAsset: string;
  destinationChain: string;
  destinationAsset: string;
  /** exact_in: the source amount to spend. Ignored when amountMode="exact_out". */
  amount: string;
  recipientAddress: string;
  refundAddress?: string;
  slippageBps?: number;
  /** Defaults to exact_in server-side. Pass exact_out to pin the output. */
  amountMode?: OrchestraAmountMode;
  /** Required when amountMode="exact_out": the destination amount to deliver. */
  targetAmountOut?: string;
}

export interface SubmitOrderParams {
  quoteId: string;
  txHash?: string;
  sourceAddress?: string;
  sparkTxHash?: string;
  sourceSparkAddress?: string;
  bitcoinTxid?: string;
  bitcoinVout?: number;
}

export interface EstimateParams {
  sourceChain: string;
  sourceAsset: string;
  destinationChain: string;
  destinationAsset: string;
  amount: string;
  amountMode?: OrchestraAmountMode;
  targetAmountOut?: string;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

function authHeaders(): Record<string, string> {
  if (!API_KEY) return {};
  return { Authorization: `Bearer ${API_KEY}` };
}

async function request<T>(
  method: "GET" | "POST",
  path: string,
  opts?: { params?: Record<string, string>; body?: unknown; auth?: boolean; idempotency?: string },
): Promise<T> {
  const url = new URL(path, BASE_URL);
  if (opts?.params) {
    for (const [k, v] of Object.entries(opts.params)) {
      if (v !== undefined) url.searchParams.set(k, v);
    }
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts?.auth) Object.assign(headers, authHeaders());
  if (opts?.idempotency) headers["X-Idempotency-Key"] = opts.idempotency;

  const res = await fetch(url.toString(), {
    method,
    headers,
    body: opts?.body ? JSON.stringify(opts.body) : undefined,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // 403 origin_required is NOT a key problem — the key is fine, the request
    // just reached the API without an Origin header (GETs don't get one from a
    // privileged extension fetch). Keep it distinct so the UI can say so.
    if (res.status === 403 && text.includes("origin_required")) {
      throw new OrchestraOriginError();
    }
    // An auth failure on an authed call almost always means the API key was
    // not inlined at build time (or is invalid). Throw a specific error so the
    // UI can distinguish "Bridge not configured" from a transient quote error.
    if (opts?.auth && (res.status === 401 || res.status === 403)) {
      throw new OrchestraAuthError(res.status);
    }
    throw new Error(`Orchestra API ${method} ${path} failed (${res.status}): ${text}`);
  }

  return res.json();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * One-shot self-test for the Origin-header injection (see
 * `src/background/orchestra-origin.ts`). Sends an authed status read for an
 * obviously-nonexistent order: the reply tells us whether the header made it.
 *
 *  - 403 `origin_required`  → injection NOT working; every status poll will fail
 *  - anything else (404 / read_token_required / …) → header present, we got past
 *    the origin gate
 *
 * Diagnostic only — never throws, so it can be fired and forgotten at startup.
 */
export async function probeOriginHeader(): Promise<boolean> {
  if (!API_KEY) return false;
  try {
    const url = new URL("/v1/orchestration/status", BASE_URL);
    url.searchParams.set("id", "ord_00000000-0000-0000-0000-000000000000");
    const res = await fetch(url.toString(), { method: "GET", headers: authHeaders() });
    if (res.status !== 403) return true;
    const text = await res.text().catch(() => "");
    return !text.includes("origin_required");
  } catch {
    // Network failure tells us nothing about the header — don't cry wolf.
    return true;
  }
}

/** List all available cross-chain routes. No auth required. */
export async function getRoutes(): Promise<OrchestraRoute[]> {
  const res = await request<{ routes: OrchestraRoute[] } | OrchestraRoute[]>(
    "GET",
    "/v1/orchestration/routes",
  );
  // API wraps in { routes: [...] }
  return Array.isArray(res) ? res : res.routes;
}

/** The filtered limits response includes both Spark route descriptors and exact-in bounds. */
export async function getSparkSwapRoutes(): Promise<OrchestraSparkRoute[]> {
  const { routes } = await request<{ routes: OrchestraSparkRoute[] }>(
    "GET",
    "/v1/orchestration/limits",
    {
      params: { sourceChain: "spark", destinationChain: "spark" },
      auth: true,
    },
  );
  return routes;
}

/** Get a lightweight price estimate. No auth required. */
export async function getEstimate(params: EstimateParams): Promise<OrchestraEstimate> {
  const query: Record<string, string> = {
    sourceChain: params.sourceChain,
    sourceAsset: params.sourceAsset,
    destinationChain: params.destinationChain,
    destinationAsset: params.destinationAsset,
    amount: params.amount,
  };
  if (params.amountMode) query.amountMode = params.amountMode;
  if (params.targetAmountOut) query.targetAmountOut = params.targetAmountOut;
  return request<OrchestraEstimate>("GET", "/v1/orchestration/estimate", { params: query });
}

/** Create a durable quote with deposit address. Auth required. Use the returned expiresAt. */
export async function createQuote(params: CreateQuoteParams): Promise<OrchestraQuote> {
  const body: Record<string, unknown> = {
    sourceChain: params.sourceChain,
    sourceAsset: params.sourceAsset,
    destinationChain: params.destinationChain,
    destinationAsset: params.destinationAsset,
    amount: params.amount,
    recipientAddress: params.recipientAddress,
    slippageBps: params.slippageBps ?? 100,
  };
  if (params.refundAddress) body.refundAddress = params.refundAddress;
  if (params.amountMode) body.amountMode = params.amountMode;
  if (params.targetAmountOut) body.targetAmountOut = params.targetAmountOut;
  return request<OrchestraQuote>("POST", "/v1/orchestration/quote", {
    body,
    auth: true,
    idempotency: `quote:create:${crypto.randomUUID()}`,
  });
}

/** Look up a quote and its associated order (if any). Auth required. */
export async function getOrder(quoteId: string): Promise<OrchestraOrderLookup> {
  return request<OrchestraOrderLookup>("GET", "/v1/orchestration/order", {
    params: { quoteId },
    auth: true,
  });
}

/**
 * Submit deposit proof to create an order from a quote. Auth required.
 *
 * The live API returns a per-order `readToken` alongside `{ orderId, status }`
 * (undocumented as of this writing). It is REQUIRED to read the order's status
 * with a client key — capture and persist it, or the order becomes untrackable.
 */
export async function submitOrder(
  params: SubmitOrderParams,
  idempotencyKey = `submit:${crypto.randomUUID()}`,
): Promise<{ orderId: string; status: string; readToken?: string }> {
  return request<{ orderId: string; status: string; readToken?: string }>(
    "POST",
    "/v1/orchestration/submit",
    {
      body: params,
      auth: true,
      idempotency: idempotencyKey,
    },
  );
}

/**
 * Check order status by ID, quoteId, or txHash.
 *
 * The Flashnet orchestration `/v1/orchestration/status` endpoint historically
 * returned a flat `OrchestraOrder`, but the live API now wraps the response
 * as `{ order: OrchestraOrder, stages?: OrchestraOrderStage[] }` (same shape
 * as `/order`). Both forms have been observed in the wild — we unwrap defensively
 * so the bridge tracking poller sees a real `status` field either way.
 * Without this, `status` is `undefined`, the poller silently keeps showing
 * the stale local status (e.g. "swapping") even after the order completes.
 */
export async function getStatus(query: {
  id?: string;
  quoteId?: string;
  txHash?: string;
  /** Per-order read token from submit — required for client-key status reads. */
  readToken?: string;
}): Promise<OrchestraOrder> {
  const params: Record<string, string> = {};
  if (query.id) params.id = query.id;
  else if (query.quoteId) params.quoteId = query.quoteId;
  else if (query.txHash) params.txHash = query.txHash;
  if (query.readToken) params.readToken = query.readToken;
  const raw = await request<OrchestraOrder | OrchestraOrderLookup>(
    "GET",
    "/v1/orchestration/status",
    { params, auth: true },
  );
  // Wrapped shape: pull the order, attach stages so callers can use them
  // for finer-grained progress UI without a second request.
  if (raw && typeof raw === "object" && "order" in raw && raw.order) {
    const wrapped = raw as OrchestraOrderLookup;
    return wrapped.stages ? { ...wrapped.order!, stages: wrapped.stages } : wrapped.order!;
  }
  return raw as OrchestraOrder;
}
