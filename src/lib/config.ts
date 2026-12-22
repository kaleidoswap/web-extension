import { NEXT_ORIGIN } from "./swap/maker-endpoints";
import { CONFIRMATION_TIMEOUT_MS } from "./confirmation-timing";

/**
 * Application-level configuration constants.
 * Single source of truth for URLs and other environment-level values
 * that should not be scattered as magic strings across the codebase.
 */

// Node/maker defaults are env-overridable so external contributors and
// self-hosters can build without depending on KaleidoSwap infrastructure.
// `process.env.VITE_*` is replaced at build time (vite + esbuild `define`);
// the literal fallbacks keep the default build behaviour unchanged.
export const DEFAULT_NODE_URL = process.env.VITE_DEFAULT_NODE_URL || "http://localhost:3001";
export const DEFAULT_MAKER_URL =
  process.env.VITE_DEFAULT_MAKER_URL || "https://api.signet.kaleidoswap.com";
export const LEGACY_ARKADE_SERVER_URL = "https://mutinynet.arkade.sh";
export const DEPRECATED_SIGNET_ARKADE_SERVER_URL = "https://signet.arkade.sh";
export const ARKADE_SERVER_URLS = {
  signet: "https://mutinynet.arkade.sh",
  mainnet: "https://arkade.computer",
} as const;
export const ARKADE_DELEGATOR_URLS = {
  signet: "https://delegator.mutinynet.arkade.sh",
  mainnet: "https://delegate.arkade.money",
} as const;
/**
 * Chain source for Arkade's on-chain side (boarding deposits). The wallet
 * engine falls back to a mainnet Esplora when none is given, whatever the
 * network, so one is always passed. mempool.space is no substitute on mainnet:
 * it rate-limits the deposit lookups themselves.
 */
export const ARKADE_ESPLORA_URLS = {
  signet: "https://mempool.mutinynet.arkade.sh/api",
  mainnet: "https://mempool.arkade.sh/api",
} as const;
export const DEFAULT_ARKADE_SERVER_URL = ARKADE_SERVER_URLS.mainnet;
/**
 * Bark's servers (Second). A separate network from `ARKADE_SERVER_URLS` with
 * no interop between them. The SDK has no default chain source, so the Esplora
 * URL is required, not optional. Signet-only until the account has run on
 * mainnet (`SUPPORTED_ACCOUNT_NETWORKS.BARK`).
 */
export const BARK_SERVER_URLS = {
  signet: "https://ark.signet.2nd.dev",
  mainnet: "https://ark.second.tech",
} as const;
export const BARK_ESPLORA_URLS = {
  signet: "https://esplora.signet.2nd.dev",
  mainnet: "https://mempool.second.tech/api",
} as const;
export const DEFAULT_BARK_NETWORK: "signet" | "mainnet" = "signet";
export const DEFAULT_DELEGATOR_URL = ARKADE_DELEGATOR_URLS.mainnet;
/**
 * Ark Labs' Nostr solver, the default on mainnet (signet uses ours over HTTP,
 * below): the RFQ rendezvous relay and the solver's key. On unless turned
 * off; the flag lives in storage under ARKADE_INTENTS_CONFIG. Per-swap limits
 * come from the solver's card.
 */
export const ARKADE_INTENTS_DEFAULT_RELAYS = ["wss://nostr.arkade.sh"] as const;
export const ARKADE_INTENTS_DEFAULT_SOLVER_PUBKEY =
  "66422c952f8dcb96e4d0c3f049cd1e265b8461b916d9913c65c2494b64b4e3ce";

/**
 * KaleidoSwap's own corridor solver. RFQs go over Nostr, the way any stock
 * `@arkade-os/swap` client finds it from its card; the card itself is still
 * read over HTTP (`/v1/card`), which is where the limits and the paused state
 * come from. Setting `VITE_KALEIDOSWAP_SOLVER_URL` sends RFQs over HTTP to that
 * maker instead, for a local one with no relay.
 *
 * Signet only. There is no mainnet ARKD corridor to point at yet, so mainnet
 * keeps the pinned Ark Labs developer-preview solver over Nostr, unchanged.
 */
export const KALEIDOSWAP_SOLVER_URLS = {
  signet: process.env.VITE_KALEIDOSWAP_SOLVER_URL || NEXT_ORIGIN,
} as const;
export const KALEIDOSWAP_SOLVER_RELAYS = ["wss://relay.kaleidoswap.com"] as const;
export const KALEIDOSWAP_SOLVER_PUBKEYS = {
  signet: "2183da8692e3ba0f96656b3bf84c59cd7e47b2e786a398a49390ce86e4d87346",
} as const;

/** One Intents solver and how to reach it. */
export interface ArkadeIntentsSolverSpec {
  /** Stable id, also the `provider` value that pins this solver alone. */
  id: string;
  name: string;
  /** Holds the funds mid-swap without being us — the rail has to say so. */
  thirdParty: boolean;
  transport:
    | { kind: "http"; url: string }
    | { kind: "nostr"; relays: readonly string[]; solverPubkey: string };
  /** Where a Nostr solver's card is read over HTTP, when it serves one. */
  cardUrl?: string;
}

/**
 * Every solver asked for a quote on each network. Each Arkade ↔ Lightning
 * swap goes to whichever quotes best, so adding a solver is one entry here.
 */
export const ARKADE_INTENTS_SOLVERS: Record<
  "signet" | "mainnet",
  readonly ArkadeIntentsSolverSpec[]
> = {
  signet: [
    {
      id: "kaleidoswap",
      name: "KaleidoSwap",
      thirdParty: false,
      transport: process.env.VITE_KALEIDOSWAP_SOLVER_URL
        ? { kind: "http", url: KALEIDOSWAP_SOLVER_URLS.signet }
        : {
            kind: "nostr",
            relays: KALEIDOSWAP_SOLVER_RELAYS,
            solverPubkey: KALEIDOSWAP_SOLVER_PUBKEYS.signet,
          },
      cardUrl: KALEIDOSWAP_SOLVER_URLS.signet,
    },
  ],
  mainnet: [
    {
      id: "arkade-labs",
      name: "Ark Labs",
      thirdParty: true,
      transport: {
        kind: "nostr",
        relays: ARKADE_INTENTS_DEFAULT_RELAYS,
        solverPubkey: ARKADE_INTENTS_DEFAULT_SOLVER_PUBKEY,
      },
    },
  ],
};

// ── RGB-L1 (node-less, rgb-lib WASM) defaults ──────────────────────────────
// The browser adapter requires an Esplora HTTP base URL for each network.
// RGB-L1 defaults to Bitcoin mainnet. Mutinynet and public Signet use
// distinct indexers.
// Users can override the indexer/proxy in the RGB-L1 account settings.
export const MUTINYNET_ESPLORA = "https://esplora.mutinynet.kaleidoswap.com";
const RGB_L1_INDEXER_URLS = {
  mainnet: process.env.VITE_RGB_L1_MAINNET_INDEXER_URL || "https://blockstream.info/api",
  mutinynet: process.env.VITE_RGB_L1_INDEXER_URL || MUTINYNET_ESPLORA,
  signet: "https://esplora.signet-next.kaleidoswap.com",
  regtest: "http://localhost:8094/regtest/api",
  testnet: "https://blockstream.info/testnet/api",
} as const;
/**
 * Esplora the RGB wallet connects through while the mainnet default is unavailable.
 * mempool.space is the fallback, not the default: it throttles a wallet sync by
 * answering slowly rather than refusing, which the reachability probe cannot see.
 */
export const RGB_L1_MAINNET_FALLBACK_INDEXER = "https://mempool.space/api";
// The RGB proxy relays consignments and is network-agnostic, so the same
// transport serves mainnet as the test networks. rgb-lib-wasm speaks proxy
// protocol 1.0 only, which a 0.2 proxy refuses. /0.4/ routes to the 1.0 proxy;
// the same host without it is still the 0.2 proxy.
const RGB_L1_PROXY_V1 = "rpcs://proxy.kaleidoswap.com/0.4/json-rpc";
const RGB_L1_PROXY_ENDPOINTS = {
  mainnet: process.env.VITE_RGB_L1_MAINNET_PROXY_ENDPOINT || RGB_L1_PROXY_V1,
  mutinynet: process.env.VITE_RGB_L1_PROXY_ENDPOINT || RGB_L1_PROXY_V1,
  signet: RGB_L1_PROXY_V1,
  regtest: RGB_L1_PROXY_V1,
  testnet: RGB_L1_PROXY_V1,
} as const;

/**
 * Proxy for RGB-LN node invoices: rgb-lightning-node, like every native rgb-lib,
 * still speaks proxy protocol 0.2.
 */
export const RGB_LN_PROXY_ENDPOINT = "rpcs://proxy.iriswallet.com/0.2/json-rpc";

/** Proxies that speak protocol 0.2 only, as stored by earlier versions. */
export function isLegacyRgbL1Proxy(endpoint: string): boolean {
  return (
    /\/0\.2\//.test(endpoint) || /^rpcs?:\/\/proxy\.kaleidoswap\.com\/(?!0\.4\/)/.test(endpoint)
  );
}
type RgbL1Net = keyof typeof RGB_L1_INDEXER_URLS;
export const DEFAULT_RGB_L1_NETWORK = "mainnet" as const;

export function getDefaultRgbL1Indexer(network: RgbL1Net): string {
  return RGB_L1_INDEXER_URLS[network] ?? RGB_L1_INDEXER_URLS.mutinynet;
}
export function getDefaultRgbL1Proxy(network: RgbL1Net): string {
  return RGB_L1_PROXY_ENDPOINTS[network] ?? RGB_L1_PROXY_ENDPOINTS.mutinynet;
}

/** An EVM chain rgb-lib checks the mint locks of received BFA assets on. */
export interface RgbL1EvmChain {
  rpcUrl: string;
  minMintLockBlocks: number;
  maxMintLockBlocks: number;
}
// Mint checks trust the EVM endpoint. Mainnet carries no default; development
// builds know the regtest stack's anvil chain. Mutinynet, in every build, checks
// on Ethereum Sepolia through a third-party public RPC: an accepted test-network
// risk, as the only BFA there is the KaleidoSwap RGB faucet's, whose bridge stub
// reports every lock as made anyway.
// VITE_RGB_L1_EVM_CHAINS ({ network: { chainId: chain } }, JSON) replaces the
// chains of the networks it names, e.g. for the live BFA e2e suite.
const IS_PRODUCTION_BUILD = process.env.NODE_ENV === "production";
export const SEPOLIA_EVM_CHAIN: RgbL1EvmChain = {
  rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
  minMintLockBlocks: 10,
  maxMintLockBlocks: 100_000,
};
// UTEXO's USDT is locked as USDT0 on Arbitrum One for both the public Signet
// and the mainnet asset. Arbitrum's own public RPC needs no key and answers
// CORS. The lock window is the UTEXO SDKs' default.
export const ARBITRUM_ONE_EVM_CHAIN: RgbL1EvmChain = {
  rpcUrl: "https://arb1.arbitrum.io/rpc",
  minMintLockBlocks: 1200,
  maxMintLockBlocks: 28_800,
};
const RGB_L1_EVM_CHAINS: Partial<Record<RgbL1Net, Record<string, RgbL1EvmChain>>> = {
  mutinynet: { "11155111": SEPOLIA_EVM_CHAIN },
  signet: { "42161": ARBITRUM_ONE_EVM_CHAIN },
  // Used only once the user accepted the mainnet risks (allowBfaOnMainnet).
  mainnet: { "42161": ARBITRUM_ONE_EVM_CHAIN },
  ...(IS_PRODUCTION_BUILD
    ? {}
    : {
        regtest: {
          "31337": {
            rpcUrl: "http://127.0.0.1:8545",
            minMintLockBlocks: 2,
            maxMintLockBlocks: 100,
          },
        },
      }),
  ...parseRgbL1EvmChains(process.env.VITE_RGB_L1_EVM_CHAINS, IS_PRODUCTION_BUILD),
};

/** https; plain http only in development builds (local EVM test chains). */
function isUsableEvmRpcUrl(rpcUrl: string, production: boolean): boolean {
  let url: URL;
  try {
    url = new URL(rpcUrl);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  return !production;
}

/** The `{ network: { chainId: chain } }` JSON of VITE_RGB_L1_EVM_CHAINS; `{}` when unusable. */
export function parseRgbL1EvmChains(
  raw: string | undefined,
  production = false,
): Partial<Record<RgbL1Net, Record<string, RgbL1EvmChain>>> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Partial<Record<RgbL1Net, Record<string, RgbL1EvmChain>>> = {};
    for (const [network, chains] of Object.entries(parsed)) {
      if (!Object.hasOwn(RGB_L1_INDEXER_URLS, network) || !chains || typeof chains !== "object")
        continue;
      const valid: Record<string, RgbL1EvmChain> = {};
      for (const [chainId, c] of Object.entries(chains as Record<string, Partial<RgbL1EvmChain>>)) {
        if (
          /^[0-9]+$/.test(chainId) &&
          typeof c?.rpcUrl === "string" &&
          isUsableEvmRpcUrl(c.rpcUrl, production) &&
          Number.isSafeInteger(c.minMintLockBlocks) &&
          Number.isSafeInteger(c.maxMintLockBlocks) &&
          (c.minMintLockBlocks as number) >= 0 &&
          (c.minMintLockBlocks as number) <= (c.maxMintLockBlocks as number)
        ) {
          valid[chainId] = {
            rpcUrl: c.rpcUrl,
            minMintLockBlocks: c.minMintLockBlocks as number,
            maxMintLockBlocks: c.maxMintLockBlocks as number,
          };
        }
      }
      out[network as RgbL1Net] = valid;
    }
    return out;
  } catch {
    return {};
  }
}

export function getDefaultRgbL1EvmChains(network: RgbL1Net): Record<string, RgbL1EvmChain> {
  return Object.hasOwn(RGB_L1_EVM_CHAINS, network) ? (RGB_L1_EVM_CHAINS[network] ?? {}) : {};
}

/** The stored RGB-L1 transport endpoints, without 0.2 proxies; the default when none is left. */
export function resolveRgbL1TransportEndpoints(stored: unknown, network: RgbL1Net): string[] {
  const usable = Array.isArray(stored)
    ? stored.filter((e): e is string => typeof e === "string" && !isLegacyRgbL1Proxy(e))
    : [];
  return usable.length > 0 ? usable : [getDefaultRgbL1Proxy(network)];
}

// --- Liquid Network ------------------------------------------------------
// lwk (Liquid Wallet Kit) syncs against an Esplora REST base URL. Blockstream's
// public Esplora is the default (already in the manifest host_permissions);
// users can override it in the Liquid account settings. Liquid has no signet —
// its test network is "testnet" (Liquid Testnet).
const LIQUID_ESPLORA_URLS = {
  mainnet: process.env.VITE_LIQUID_MAINNET_ESPLORA_URL || "https://blockstream.info/liquid/api",
  testnet:
    process.env.VITE_LIQUID_TESTNET_ESPLORA_URL || "https://blockstream.info/liquidtestnet/api",
} as const;
type LiquidNet = keyof typeof LIQUID_ESPLORA_URLS;
/**
 * Default Liquid network — mainnet. Overridable at build time via
 * `VITE_LIQUID_DEFAULT_NETWORK=testnet`, which the integration-e2e suite sets so
 * the popup and the testnet faucet agree. Only the DEFAULT for a fresh account
 * changes here — a wallet that already has a Liquid network configured keeps
 * reading its own stored `network` value everywhere this constant is used as a
 * fallback, so this does not touch existing accounts. Kept in step with
 * `networks.ts`'s `DEFAULT_ACCOUNT_NETWORKS.LIQUID`.
 */
export const DEFAULT_LIQUID_NETWORK: LiquidNet =
  process.env.VITE_LIQUID_DEFAULT_NETWORK === "testnet" ? "testnet" : "mainnet";

export function getDefaultLiquidEsplora(network: LiquidNet): string {
  return LIQUID_ESPLORA_URLS[network] ?? LIQUID_ESPLORA_URLS.mainnet;
}

// "Waterfalls" quick-sync. A plain Esplora sync does a client-side gap-limit
// scan (~40 requests → ~10-15s cold); a waterfalls server derives the addresses
// and returns the whole wallet history in ONE request (sub-second). lwk enables
// it via the `waterfalls` flag on its Esplora client, but ONLY against a server
// that exposes the endpoint — public Blockstream Esplora does not. Both networks
// now point at our own self-hosted waterfalls servers (GCloud VM `liquid-mainnet`),
// replacing the community server run by the LWK author. Privacy note: the
// descriptor is sent to the server (it can link the wallet's addresses) — a
// self-hosted server, or lwk's optional descriptor encryption, removes that
// exposure; self-hosting keeps it within our own infrastructure.
const LIQUID_WATERFALLS_URLS = {
  mainnet: process.env.VITE_LIQUID_MAINNET_WATERFALLS_URL || "https://waterfalls.kaleidoswap.com",
  testnet:
    process.env.VITE_LIQUID_TESTNET_WATERFALLS_URL || "https://waterfalls-testnet.kaleidoswap.com",
} as const;
/** Quick sync (waterfalls) is on by default; users can turn it off in Liquid settings. */
export const DEFAULT_LIQUID_WATERFALLS = true;

export function getDefaultLiquidWaterfalls(network: LiquidNet): string {
  return LIQUID_WATERFALLS_URLS[network] ?? LIQUID_WATERFALLS_URLS.mainnet;
}

/**
 * The default Liquid sync target: the waterfalls quick-sync server + flag when
 * enabled, otherwise the plain Esplora endpoint. Used when a wallet has not
 * stored its own custom endpoint.
 */
export function getDefaultLiquidSync(network: LiquidNet): {
  esploraUrl: string;
  waterfalls: boolean;
} {
  return DEFAULT_LIQUID_WATERFALLS
    ? { esploraUrl: getDefaultLiquidWaterfalls(network), waterfalls: true }
    : { esploraUrl: getDefaultLiquidEsplora(network), waterfalls: false };
}

/**
 * Resolves the effective Liquid sync target from a (possibly partial) stored
 * config. A custom `esploraUrl` with no explicit `waterfalls` flag defaults to
 * OFF — we can't assume an arbitrary endpoint speaks waterfalls (it might be a
 * plain Blockstream Esplora). Nothing stored → the quick-sync default.
 */
export function resolveLiquidSync(
  network: LiquidNet,
  stored?: { esploraUrl?: string; waterfalls?: boolean },
): { esploraUrl: string; waterfalls: boolean } {
  const url = stored?.esploraUrl?.trim();
  if (!url) return getDefaultLiquidSync(network);
  return { esploraUrl: url, waterfalls: stored?.waterfalls ?? false };
}

// VSS cloud backup for RGB-L1 wallet state. One server serves all networks —
// the store is namespaced per wallet (+ network) by `store_id`, and rgb-lib
// encrypts client-side, so the server only stores ciphertext. On by default;
// users can disable it (or point at their own server) in RGB-L1 settings.
export const DEFAULT_VSS_SERVER_URL =
  process.env.VITE_VSS_SERVER_URL || "https://vss.kaleidoswap.com/vss";
export const DEFAULT_VTXO_THRESHOLD_SECONDS = 259200; // 3 days

// ---------------------------------------------------------------------------
// Timing constants
// ---------------------------------------------------------------------------

export { CONFIRMATION_TIMEOUT_MS };
/** Pending confirmation expiry cleanup window (ms) — a backstop past the popup timeout. */
export const CONFIRMATION_EXPIRY_MS = CONFIRMATION_TIMEOUT_MS + 30_000;
/** Default auto-lock timeout (ms) — 10 minutes */
export const DEFAULT_LOCK_TIMEOUT_MS = 600_000;

// ---------------------------------------------------------------------------
// Protocol defaults
// ---------------------------------------------------------------------------

/** Default invoice/address expiry (seconds) */
export const DEFAULT_INVOICE_EXPIRY_SEC = 3600;
/**
 * Default confirmations for an incoming RGB transfer. The receive form allows
 * a user-selected minimum of 1; dApp requests retain their own confirmation floor.
 */
export const RGB_RECEIVE_MIN_CONFIRMATIONS = 3;
/**
 * Default lifetime of a generated RGB invoice (seconds). One day — long enough
 * that a sender can pay whenever they get to it. User-adjustable on the receive
 * screen.
 */
export const RGB_INVOICE_DEFAULT_EXPIRY_SEC = 86_400;
/**
 * Minimum BTC (sats) that must accompany an RGB asset moved over Lightning.
 * An RGB HTLC always carries a small Bitcoin amount alongside the asset; this
 * is the floor used when the user doesn't specify a larger BTC leg.
 */
export const RGB_HTLC_MIN_SAT = 3000;
/** Default max slippage for Flashnet swaps (basis points) */
export const DEFAULT_MAX_SLIPPAGE_BPS = 100;

function normalizeArkadeServerUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string") return "";

  try {
    return new URL(rawUrl.trim()).origin;
  } catch {
    return rawUrl.trim().replace(/\/+$/, "");
  }
}

function isKnownArkadeServerUrl(rawUrl: unknown): boolean {
  const normalized = normalizeArkadeServerUrl(rawUrl);
  return new Set([
    normalizeArkadeServerUrl(LEGACY_ARKADE_SERVER_URL),
    normalizeArkadeServerUrl(DEPRECATED_SIGNET_ARKADE_SERVER_URL),
    normalizeArkadeServerUrl(ARKADE_SERVER_URLS.signet),
    normalizeArkadeServerUrl(ARKADE_SERVER_URLS.mainnet),
  ]).has(normalized);
}

export function getDefaultArkadeServerUrl(network: "signet" | "mainnet"): string {
  return ARKADE_SERVER_URLS[network];
}

/**
 * Arkade servers that once served a test network and are no longer the one we
 * point at. `signet.arkade.sh` was the default before the move to Mutinynet
 * (where our solver and maker run); wallets created then still carry it.
 */
const LEGACY_TEST_ARKADE_SERVER_URLS = [DEPRECATED_SIGNET_ARKADE_SERVER_URL] as const;

const TEST_NETWORK_HOST_LABELS = new Set(["mutinynet", "signet", "testnet", "regtest"]);

/** True for a stored URL naming a legacy test-network Arkade server. */
export function isLegacyTestArkadeServerUrl(rawUrl: unknown): boolean {
  const normalized = normalizeArkadeServerUrl(rawUrl);
  return LEGACY_TEST_ARKADE_SERVER_URLS.some(
    (legacy) => normalizeArkadeServerUrl(legacy) === normalized,
  );
}

/**
 * True when the URL is evidence of a test network: our signet default, a
 * legacy test server, or any host carrying a test-network label
 * (`mutinynet`, `signet`, …). A wallet holding such a URL is never treated as
 * mainnet — doing so would route it to a mainnet solver with real sats.
 */
export function isTestNetworkArkadeServerUrl(rawUrl: unknown): boolean {
  const normalized = normalizeArkadeServerUrl(rawUrl);
  if (!normalized) return false;
  if (normalized === normalizeArkadeServerUrl(ARKADE_SERVER_URLS.signet)) return true;
  if (isLegacyTestArkadeServerUrl(normalized)) return true;
  try {
    const labels = new URL(normalized).hostname.toLowerCase().split(".");
    return labels.some((label) => TEST_NETWORK_HOST_LABELS.has(label));
  } catch {
    return false;
  }
}

/**
 * The network an Arkade wallet is actually on. A stored test-network server
 * URL outranks the network label: older builds stored `signet.arkade.sh` next
 * to a defaulted `mainnet` label, and believing the label silently moved
 * those wallets onto the mainnet server and the mainnet solver.
 */
export function inferArkadeNetwork(
  rawNetwork: unknown,
  ...rawUrls: unknown[]
): "signet" | "mainnet" {
  if (rawUrls.some((url) => isTestNetworkArkadeServerUrl(url))) return "signet";
  const normalized = typeof rawNetwork === "string" ? rawNetwork.trim().toLowerCase() : "";
  if (normalized === "signet" || normalized === "testnet" || normalized === "regtest") {
    return "signet";
  }
  return "mainnet";
}

/** Network + server for an auto-connect, from whatever storage holds. */
export function resolveArkadeConnectTarget(
  rawNetwork: unknown,
  ...rawUrls: unknown[]
): { network: "signet" | "mainnet"; arkServerUrl: string } {
  const network = inferArkadeNetwork(rawNetwork, ...rawUrls);
  const rawUrl = rawUrls.find((url) => typeof url === "string" && url.trim().length > 0);
  return { network, arkServerUrl: resolveArkadeServerUrl(network, rawUrl) };
}

export function resolveArkadeServerUrl(network: "signet" | "mainnet", rawUrl: unknown): string {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) return getDefaultArkadeServerUrl(network);
  if (isKnownArkadeServerUrl(trimmed)) return getDefaultArkadeServerUrl(network);
  // A custom test-network server under a mainnet label is a contradiction; the
  // URL is the stronger evidence, so keep it rather than "fixing" it to mainnet.
  return trimmed;
}
