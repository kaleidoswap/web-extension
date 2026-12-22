export type NormalizedRlnNetwork =
  "mainnet" | "testnet" | "testnet4" | "signet" | "signetcustom" | "regtest";

function formatNetwork(network: NormalizedRlnNetwork): string {
  if (network === "testnet4") return "Testnet4";
  if (network === "signetcustom") return "SignetCustom";
  return network.charAt(0).toUpperCase() + network.slice(1);
}

export class RlnMakerNetworkMismatchError extends Error {
  readonly nodeNetwork: NormalizedRlnNetwork;
  readonly makerNetwork: NormalizedRlnNetwork;

  constructor(nodeNetwork: NormalizedRlnNetwork, makerNetwork: NormalizedRlnNetwork) {
    super(
      `RLN node is on ${formatNetwork(nodeNetwork)}, but the maker is on ${formatNetwork(makerNetwork)}. ` +
        `Use a ${formatNetwork(nodeNetwork)} maker or connect a ${formatNetwork(makerNetwork)} RLN node.`,
    );
    this.name = "RlnMakerNetworkMismatchError";
    this.nodeNetwork = nodeNetwork;
    this.makerNetwork = makerNetwork;
  }
}

/** Normalize network labels exposed by RLN and maker APIs to wallet network names. */
export function normalizeRlnNetwork(raw: unknown): NormalizedRlnNetwork | null {
  if (typeof raw !== "string") return null;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (normalized === "mainnet" || normalized === "bitcoin") return "mainnet";
  if (normalized === "testnet") return "testnet";
  if (normalized === "testnet4") return "testnet4";
  if (normalized === "signet") return "signet";
  if (
    normalized === "signetcustom" ||
    normalized === "customsignet" ||
    normalized === "mutinynet"
  ) {
    return "signetcustom";
  }
  if (normalized === "regtest") return "regtest";
  return null;
}

async function fetchNetwork(
  url: string,
  options: RequestInit,
  fetchImpl: typeof fetch,
): Promise<NormalizedRlnNetwork | null> {
  try {
    const response = await fetchImpl(url, options);
    if (!response.ok) return null;
    const payload = (await response.json()) as { network?: unknown };
    return normalizeRlnNetwork(payload.network);
  } catch {
    // Compatibility probing must not replace the adapter's existing connection
    // diagnostics. Unknown/custom APIs continue through the normal connect path.
    return null;
  }
}

function makerAssetsUrl(makerUrl: string): string {
  const base = makerUrl.replace(/\/$/, "");
  return `${base}${/\/api\/v1$/i.test(base) ? "" : "/api/v1"}/market/assets?limit=1`;
}

/**
 * Reject a known node/maker network mismatch before persisting RGB_LN as connected.
 * Missing metadata intentionally fails open so custom and older endpoints retain
 * the adapter's existing connection behavior.
 */
export async function checkRlnMakerNetworkCompatibility(params: {
  nodeUrl: string;
  makerUrl: string;
  nodeJwt?: string;
  makerApiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  makerTimeoutMs?: number;
}): Promise<{
  nodeNetwork: NormalizedRlnNetwork | null;
  makerNetwork: NormalizedRlnNetwork | null;
}> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const nodeSignal = AbortSignal.timeout(params.timeoutMs ?? 5_000);
  const makerSignal = AbortSignal.timeout(params.makerTimeoutMs ?? params.timeoutMs ?? 1_000);
  const nodeBase = params.nodeUrl.replace(/\/$/, "");
  const nodeHeaders: HeadersInit = params.nodeJwt
    ? { Authorization: `Bearer ${params.nodeJwt}` }
    : {};
  const makerHeaders: HeadersInit = params.makerApiKey
    ? { Authorization: `Bearer ${params.makerApiKey}` }
    : {};

  const [nodeNetwork, makerNetwork] = await Promise.all([
    fetchNetwork(
      `${nodeBase}/networkinfo`,
      { headers: nodeHeaders, cache: "no-store", signal: nodeSignal },
      fetchImpl,
    ),
    fetchNetwork(
      makerAssetsUrl(params.makerUrl),
      { headers: makerHeaders, cache: "no-store", signal: makerSignal },
      fetchImpl,
    ),
  ]);

  if (nodeNetwork && makerNetwork && nodeNetwork !== makerNetwork) {
    throw new RlnMakerNetworkMismatchError(nodeNetwork, makerNetwork);
  }

  return { nodeNetwork, makerNetwork };
}
