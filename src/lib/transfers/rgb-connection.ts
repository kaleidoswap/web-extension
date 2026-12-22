import { getDefaultRgbL1Indexer, resolveRgbL1TransportEndpoints } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { isLocalNetworkHost, resolveHostIpsViaDoh } from "@/lib/runtime/network-safety";

type RgbL1Network = Parameters<typeof getDefaultRgbL1Indexer>[0];

export interface RgbL1Endpoints {
  /** Consignment relay, as an https URL. */
  proxyUrl: string;
  indexerUrl: string;
}

/** A real RGB invoice needs very few relays; cap decoded input before any network work. */
export const MAX_DAPP_RGB_TRANSPORT_ENDPOINTS = 8;
const MAX_DAPP_RGB_TRANSPORT_ENDPOINT_LENGTH = 2048;
// eslint-disable-next-line no-control-regex
const RGB_ENDPOINT_CONTROL_CHARS = /[\x00-\x1f\x7f]/;

interface RgbTransportValidationOptions {
  resolveHostIps?: (hostname: string) => Promise<string[]>;
}

/** `rpcs://host/path` (rgb-lib's transport form) as the https URL it stands for. */
export function proxyHttpUrl(endpoint: string): string {
  return endpoint.replace(/^rpcs:\/\//i, "https://").replace(/^rpc:\/\//i, "http://");
}

function transportUrl(endpoint: string): URL {
  return new URL(proxyHttpUrl(endpoint));
}

/** Host (including a non-default port) shown in transfer confirmation. */
export function rgbTransportEndpointHost(endpoint: string): string {
  return transportUrl(endpoint).host;
}

/** HTTP(S) URLs used for exact Chrome host-permission checks and requests. */
export function rgbTransportHttpUrls(endpoints: string[]): string[] {
  return endpoints.map(proxyHttpUrl);
}

/**
 * Parse invoice-provided RGB relay endpoints into one canonical representation.
 * The adapter only understands rpc/rpcs transports; credentials and fragments
 * are never relay identity and can obscure the authority the user is approving.
 */
export function canonicalizeRgbTransportEndpoints(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("RGB transport endpoints must be an array");
  if (value.length > MAX_DAPP_RGB_TRANSPORT_ENDPOINTS) {
    throw new Error(
      `RGB invoice has too many transport endpoints (max ${MAX_DAPP_RGB_TRANSPORT_ENDPOINTS})`,
    );
  }

  return value.map((entry, index) => {
    if (typeof entry !== "string") {
      throw new Error(`RGB transport endpoint ${index + 1} must be a string`);
    }
    const endpoint = entry.trim();
    if (!endpoint || endpoint.length > MAX_DAPP_RGB_TRANSPORT_ENDPOINT_LENGTH) {
      throw new Error(`RGB transport endpoint ${index + 1} has an invalid length`);
    }
    if (RGB_ENDPOINT_CONTROL_CHARS.test(endpoint)) {
      throw new Error(`RGB transport endpoint ${index + 1} contains control characters`);
    }

    const scheme = endpoint.match(/^(rpcs?):\/\//i)?.[1]?.toLowerCase();
    if (scheme !== "rpc" && scheme !== "rpcs") {
      throw new Error(`RGB transport endpoint ${index + 1} must use rpc:// or rpcs://`);
    }

    let parsed: URL;
    try {
      const httpScheme = scheme === "rpcs" ? "https" : "http";
      parsed = new URL(`${httpScheme}://${endpoint.slice(endpoint.indexOf("://") + 3)}`);
    } catch {
      throw new Error(`RGB transport endpoint ${index + 1} is not a valid URL`);
    }
    if (!parsed.hostname) {
      throw new Error(`RGB transport endpoint ${index + 1} names no host`);
    }
    if (parsed.username || parsed.password) {
      throw new Error(`RGB transport endpoint ${index + 1} must not contain credentials`);
    }
    if (parsed.hash) {
      throw new Error(`RGB transport endpoint ${index + 1} must not contain a fragment`);
    }
    if (isLocalNetworkHost(parsed.hostname)) {
      throw new Error(
        `RGB transport endpoint ${index + 1} must not point to a local or private network host`,
      );
    }

    const canonicalHttp = parsed.toString();
    return canonicalHttp.replace(/^https:/, "rpcs:").replace(/^http:/, "rpc:");
  });
}

/**
 * Security validation for endpoints decoded from a dApp-provided invoice.
 * Literal private targets are rejected during canonicalization; hostnames also
 * need DNS evidence that every A/AAAA answer is public before reaching rgb-lib.
 */
export async function validateDappRgbTransportEndpoints(
  value: unknown,
  options: RgbTransportValidationOptions = {},
): Promise<string[]> {
  const endpoints = canonicalizeRgbTransportEndpoints(value);
  const resolveHostIps = options.resolveHostIps ?? resolveHostIpsViaDoh;
  const checked = new Set<string>();

  for (const endpoint of endpoints) {
    const hostname = transportUrl(endpoint).hostname.replace(/^\[|\]$/g, "");
    if (checked.has(hostname)) continue;
    checked.add(hostname);

    const literalIp = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":");
    let ips: string[];
    try {
      ips = literalIp ? [hostname] : await resolveHostIps(hostname);
    } catch {
      throw new Error(`Could not verify the RGB transport host ${hostname}`);
    }
    if (ips.length === 0) {
      throw new Error(`RGB transport host ${hostname} has no public network address`);
    }
    if (ips.some(isLocalNetworkHost)) {
      throw new Error(`RGB transport host ${hostname} resolves to a local or private address`);
    }
  }

  return endpoints;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The proxy and indexer this wallet's RGB account talks to on `network`. */
export async function readRgbL1Endpoints(network: string): Promise<RgbL1Endpoints> {
  const net = network as RgbL1Network;
  let stored: Record<string, unknown> = {};
  try {
    const result = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    stored = (result[STORAGE_KEYS.PROTOCOLS]?.rgbL1 as Record<string, unknown>) ?? {};
  } catch {
    // Defaults below.
  }
  const [proxy] = resolveRgbL1TransportEndpoints(stored.transportEndpoints, net);
  const indexer =
    typeof stored.indexerUrl === "string" && stored.indexerUrl
      ? stored.indexerUrl
      : getDefaultRgbL1Indexer(net);
  return { proxyUrl: proxyHttpUrl(proxy), indexerUrl: indexer };
}

export type RgbProxyHealth =
  | { state: "online"; version: string | null; protocolVersion: string | null }
  | { state: "unreachable"; reason: string };

/**
 * Ask the RGB proxy who it is. `server.info` is the cheapest call the proxy
 * protocol has and needs no credentials; an answer means consignments can be
 * exchanged with the sender right now.
 */
export async function checkRgbProxy(
  proxyUrl: string,
  { timeoutMs = 8000, fetchImpl = fetch }: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<RgbProxyHealth> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(proxyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "1", method: "server.info", params: null }),
      signal: controller.signal,
    });
    if (!response.ok) return { state: "unreachable", reason: `HTTP ${response.status}` };
    const body = (await response.json()) as {
      result?: { version?: unknown; protocol_version?: unknown };
      error?: { message?: unknown };
    };
    if (!body.result) {
      return {
        state: "unreachable",
        reason: typeof body.error?.message === "string" ? body.error.message : "No answer",
      };
    }
    return {
      state: "online",
      version: typeof body.result.version === "string" ? body.result.version : null,
      protocolVersion:
        typeof body.result.protocol_version === "string" ? body.result.protocol_version : null,
    };
  } catch {
    return {
      state: "unreachable",
      reason: controller.signal.aborted ? "Timed out" : "Not reachable",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The hostname of an RGB proxy endpoint, read by the platform URL parser. Null
 * for anything that is not a plain rpc/rpcs (or http/https) URL without
 * credentials: such an endpoint is never treated as a known proxy.
 */
function proxyHostname(endpoint: string): string | null {
  const trimmed = endpoint.trim();
  if (!/^(rpcs?|https?):\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(
      proxyHttpUrl(trimmed.replace(/^rpc(s?):/i, (_, s) => `rpc${s}:`.toLowerCase())),
    );
    if (url.username || url.password) return null;
    return url.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Operators of proxies the wallet can name, by hostname (or a parent domain). */
const KNOWN_RGB_PROXY_OPERATORS: Readonly<Record<string, string>> = {
  "iriswallet.com": "Iris Wallet",
};

function knownOperator(host: string): string | null {
  for (const [domain, operator] of Object.entries(KNOWN_RGB_PROXY_OPERATORS)) {
    if (host === domain || host.endsWith(`.${domain}`)) return operator;
  }
  return null;
}

export interface ThirdPartyRgbProxy {
  /** The hostname, or the endpoint as written when it doesn't parse cleanly. */
  host: string;
  /** Who runs it, when the wallet knows; never read from the proxy itself. */
  operator: string | null;
}

/**
 * Proxies the invoice names that are neither KaleidoSwap's nor the one set in
 * Settings. An endpoint that doesn't parse cleanly is listed as it is written.
 * Nothing is fetched: contacting the proxy before consent would already
 * reveal the user to it.
 */
export function thirdPartyRgbProxies(
  endpoints: string[],
  ownProxyUrl: string | null,
): ThirdPartyRgbProxy[] {
  const own = ownProxyUrl ? proxyHostname(ownProxyUrl) : null;
  const seen = new Set<string>();
  const out: ThirdPartyRgbProxy[] = [];
  for (const endpoint of endpoints) {
    if (endpoint.trim() === "") continue;
    const host = proxyHostname(endpoint);
    if (host !== null) {
      const ours = host === own || host === "kaleidoswap.com" || host.endsWith(".kaleidoswap.com");
      if (ours) continue;
    }
    const shown = host ?? endpoint.trim();
    if (seen.has(shown)) continue;
    seen.add(shown);
    out.push({ host: shown, operator: host ? knownOperator(host) : null });
  }
  return out;
}
