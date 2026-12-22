import { log } from "@/lib/log";
export interface BtknTokenMetadata {
  address: string;
  identifier?: string;
  name: string;
  symbol: string;
  decimals: number;
  logoURI?: string;
}

export interface BtknTokenMetadataIndex {
  byAddress: Map<string, BtknTokenMetadata>;
  byIdentifier: Map<string, BtknTokenMetadata>;
}

interface BtknTokenList {
  tokens?: unknown[];
}

const BTKN_TOKEN_LIST_REGISTRY_URL =
  "https://raw.githubusercontent.com/flashnetxyz/btkn-info/master/lib/token-lists.json";

const DEFAULT_BTKN_TOKEN_LIST_URLS = [
  "https://flashnet.xyz/api/tokenlist",
  "https://sparksat.app/sparksat.json",
  "https://bitbit.bot/bitbit.json",
  "https://sparkmoneybot.com/sparkmoneybot.json",
];

const CACHE_TTL_MS = 15 * 60 * 1000;

let cachedIndex: { expiresAt: number; index: BtknTokenMetadataIndex } | null = null;

function normalizeString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeLogoUri(value: unknown): string | undefined {
  const normalized = normalizeString(value);
  if (!normalized) return undefined;

  if (normalized.startsWith("ipfs://")) {
    const ipfsPath = normalized.slice("ipfs://".length).replace(/^ipfs\//, "");
    return ipfsPath ? `https://ipfs.io/ipfs/${ipfsPath}` : undefined;
  }

  // Icon URIs are issuer-controlled and rendered in the privileged popup —
  // allow only https: and data: so a token entry can't point the UI at
  // plaintext or exotic schemes.
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "https:" && parsed.protocol !== "data:") return undefined;
  } catch {
    return undefined;
  }

  return normalized;
}

export function normalizeBtknLookupKey(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function normalizeTokenMetadata(token: unknown): BtknTokenMetadata | null {
  if (!token || typeof token !== "object") return null;

  const address = normalizeString((token as { address?: unknown }).address);
  const name = normalizeString((token as { name?: unknown }).name);
  const symbol = normalizeString((token as { symbol?: unknown }).symbol);
  const decimalsValue = (token as { decimals?: unknown }).decimals;
  const decimals =
    typeof decimalsValue === "number" && Number.isFinite(decimalsValue)
      ? Math.max(0, Math.floor(decimalsValue))
      : Number.NaN;

  if (!address || !name || !symbol || !Number.isFinite(decimals)) {
    return null;
  }

  const identifier = normalizeString((token as { identifier?: unknown }).identifier);
  const logoURI = normalizeLogoUri((token as { logoURI?: unknown }).logoURI);

  return {
    address,
    identifier,
    name,
    symbol,
    decimals,
    logoURI,
  };
}

async function fetchJson<T>(url: string, fetcher: typeof fetch): Promise<T> {
  const response = await fetcher(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} when fetching ${url}`);
  }

  return response.json() as Promise<T>;
}

async function getRegistryUrls(fetcher: typeof fetch): Promise<string[]> {
  try {
    const registry = await fetchJson<Record<string, unknown>>(
      BTKN_TOKEN_LIST_REGISTRY_URL,
      fetcher,
    );
    const urls = Object.keys(registry ?? {})
      .map((url) => normalizeString(url))
      .filter((url): url is string => Boolean(url));

    return urls.length > 0 ? Array.from(new Set(urls)) : DEFAULT_BTKN_TOKEN_LIST_URLS;
  } catch (error) {
    log.warn("[BTKN] Failed to load token list registry, using built-in defaults:", error);
    return DEFAULT_BTKN_TOKEN_LIST_URLS;
  }
}

function buildTokenMetadataIndex(lists: BtknTokenList[]): BtknTokenMetadataIndex {
  const byAddress = new Map<string, BtknTokenMetadata>();
  const byIdentifier = new Map<string, BtknTokenMetadata>();

  for (const list of lists) {
    for (const token of list.tokens ?? []) {
      const metadata = normalizeTokenMetadata(token);
      if (!metadata) continue;

      const addressKey = normalizeBtknLookupKey(metadata.address);
      if (addressKey && !byAddress.has(addressKey)) {
        byAddress.set(addressKey, metadata);
      }

      const identifierKey = normalizeBtknLookupKey(metadata.identifier);
      if (identifierKey && !byIdentifier.has(identifierKey)) {
        byIdentifier.set(identifierKey, metadata);
      }
    }
  }

  return { byAddress, byIdentifier };
}

export function getBtknTokenMetadataFromIndex(
  index: BtknTokenMetadataIndex,
  tokenRef: string | null | undefined,
): BtknTokenMetadata | undefined {
  const key = normalizeBtknLookupKey(tokenRef);
  if (!key) return undefined;
  return index.byAddress.get(key) ?? index.byIdentifier.get(key);
}

export async function getBtknTokenMetadataIndex(
  fetcher: typeof fetch = fetch,
): Promise<BtknTokenMetadataIndex> {
  if (cachedIndex && cachedIndex.expiresAt > Date.now()) {
    return cachedIndex.index;
  }

  const urls = await getRegistryUrls(fetcher);
  const listResponses = await Promise.allSettled(
    urls.map((url) => fetchJson<BtknTokenList>(url, fetcher)),
  );

  const lists = listResponses.flatMap((result) => {
    if (result.status === "fulfilled") return [result.value];
    log.warn("[BTKN] Failed to load token list:", result.reason);
    return [];
  });

  const index = buildTokenMetadataIndex(lists);
  cachedIndex = {
    expiresAt: Date.now() + CACHE_TTL_MS,
    index,
  };

  return index;
}

export async function getBtknTokenMetadata(
  tokenRef: string | null | undefined,
  fetcher: typeof fetch = fetch,
): Promise<BtknTokenMetadata | undefined> {
  const index = await getBtknTokenMetadataIndex(fetcher);
  return getBtknTokenMetadataFromIndex(index, tokenRef);
}

export function clearBtknTokenMetadataCache(): void {
  cachedIndex = null;
}
