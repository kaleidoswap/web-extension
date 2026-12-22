import { decodeSparkAddressNetwork } from "@/lib/transfers/spark-address";
import { sha256 } from "@noble/hashes/sha2.js";
import { base58check } from "@scure/base";

export type WalletAccountProtocol = "RGB" | "RGB_L1" | "SPARK" | "ARKADE" | "BARK" | "LIQUID";
/** Only RGB-L1 has `mutinynet`; the other accounts still use `signet` for it (Bark: the public signet). */
export type WalletAccountNetwork = BaseAccountNetwork | "mutinynet";
export type BaseAccountNetwork = "mainnet" | "testnet" | "regtest" | "signet";
export type AccountNetworkOf<P extends WalletAccountProtocol> = P extends "RGB_L1"
  ? WalletAccountNetwork
  : BaseAccountNetwork;
export type WalletNetworkTone = "mainnet" | "testchain" | "regtest";

export interface WalletAccountNetworkState<N extends WalletAccountNetwork = WalletAccountNetwork> {
  network: N;
  networkChangedAt: number | null;
}

export type WalletAccountNetworkMap = {
  [P in WalletAccountProtocol]: WalletAccountNetworkState<AccountNetworkOf<P>>;
};

export const SUPPORTED_ACCOUNT_NETWORKS: { [P in WalletAccountProtocol]: AccountNetworkOf<P>[] } = {
  RGB: ["regtest", "testnet", "signet"],
  // RGB-L1 (node-less, rgb-lib WASM) also supports mainnet — the user supplies
  // their own Esplora indexer URL in settings.
  RGB_L1: ["mutinynet", "signet", "mainnet", "testnet", "regtest"],
  SPARK: ["regtest", "mainnet"],
  ARKADE: ["signet", "mainnet"],
  // bark is signet-only in the wallet until the account has run on mainnet.
  BARK: ["signet"],
  // Liquid has no signet/regtest in the wallet UI — mainnet + Liquid Testnet.
  LIQUID: ["mainnet", "testnet"],
};

export const DEFAULT_ACCOUNT_NETWORKS: WalletAccountNetworkMap = {
  // RGB has no mainnet support yet (experimental, test-network only).
  RGB: { network: "regtest", networkChangedAt: null },
  // RGB-L1 defaults to mainnet; users can switch to Signet/Mutinynet/Testnet/Regtest in settings.
  RGB_L1: { network: "mainnet", networkChangedAt: null },
  // Spark/Arkade default to mainnet; users switch networks in settings.
  // Build-time overrides `VITE_SPARK_DEFAULT_NETWORK=regtest` /
  // `VITE_ARKADE_DEFAULT_NETWORK=signet` seed a fresh wallet's account on the
  // test network instead — used by the integration-e2e suite so the popup
  // matches the test faucet. Unset (every production build) they stay mainnet.
  // Same pattern as LIQUID below.
  SPARK: {
    network: process.env.VITE_SPARK_DEFAULT_NETWORK === "regtest" ? "regtest" : "mainnet",
    networkChangedAt: null,
  },
  ARKADE: {
    network: process.env.VITE_ARKADE_DEFAULT_NETWORK === "signet" ? "signet" : "mainnet",
    networkChangedAt: null,
  },
  BARK: { network: "signet", networkChangedAt: null },
  // Liquid defaults to mainnet. Build-time override
  // `VITE_LIQUID_DEFAULT_NETWORK=testnet` is what the integration-e2e suite
  // sets, so the popup matches the testnet faucet. Kept in step with config.ts's
  // DEFAULT_LIQUID_NETWORK (the SW connect fallback reads that one).
  LIQUID: {
    network: process.env.VITE_LIQUID_DEFAULT_NETWORK === "testnet" ? "testnet" : "mainnet",
    networkChangedAt: null,
  },
};

export type OnboardingNetworkSet = "mainnet" | "test";

/** Test-network counterpart of DEFAULT_ACCOUNT_NETWORKS, offered when creating or restoring a wallet. */
export const TEST_ACCOUNT_NETWORKS: WalletAccountNetworkMap = {
  RGB: { network: "regtest", networkChangedAt: null },
  // Mutinynet: where the KaleidoSwap test faucet and makers run.
  RGB_L1: { network: "mutinynet", networkChangedAt: null },
  SPARK: { network: "regtest", networkChangedAt: null },
  ARKADE: { network: "signet", networkChangedAt: null },
  BARK: { network: "signet", networkChangedAt: null },
  LIQUID: { network: "testnet", networkChangedAt: null },
};

export function getOnboardingAccountNetworks(set: OnboardingNetworkSet): WalletAccountNetworkMap {
  return set === "test" ? TEST_ACCOUNT_NETWORKS : DEFAULT_ACCOUNT_NETWORKS;
}

type RawStoredProtocolConfig = {
  connected?: boolean;
  network?: string;
  networkChangedAt?: number | null;
  [key: string]: unknown;
};

export function sanitizeAccountNetwork<P extends WalletAccountProtocol>(
  protocol: P,
  rawNetwork: unknown,
): AccountNetworkOf<P> {
  return sanitizeAnyAccountNetwork(protocol, rawNetwork) as AccountNetworkOf<P>;
}

function sanitizeAnyAccountNetwork(
  protocol: WalletAccountProtocol,
  rawNetwork: unknown,
): WalletAccountNetwork {
  const normalized = typeof rawNetwork === "string" ? rawNetwork.trim().toLowerCase() : "";
  const supported: readonly WalletAccountNetwork[] = SUPPORTED_ACCOUNT_NETWORKS[protocol];

  if (supported.includes(normalized as WalletAccountNetwork)) {
    return normalized as WalletAccountNetwork;
  }

  if (protocol === "RGB_L1" && (normalized === "signetcustom" || normalized === "customsignet")) {
    return "mutinynet";
  }

  if (
    protocol === "ARKADE" &&
    (normalized === "testnet" || normalized === "regtest" || normalized === "mutinynet")
  ) {
    return "signet";
  }

  // bark ships signet-only; fold every other network onto it rather than
  // silently opening a wallet against the mainnet Bark server.
  if (protocol === "BARK") {
    return "signet";
  }

  if (protocol === "SPARK" && (normalized === "testnet" || normalized === "signet")) {
    return "regtest";
  }

  // Liquid has only mainnet + testnet; fold any test-network alias to testnet.
  if (protocol === "LIQUID" && (normalized === "signet" || normalized === "regtest")) {
    return "testnet";
  }

  return DEFAULT_ACCOUNT_NETWORKS[protocol].network;
}

export function sanitizeAccountNetworkChangedAt(rawValue: unknown): number | null {
  return typeof rawValue === "number" && Number.isFinite(rawValue) && rawValue > 0
    ? rawValue
    : null;
}

export function sanitizeStoredProtocolConfigs(
  rawProtocols: Record<string, RawStoredProtocolConfig> | undefined,
  options: { preserveLegacyRgbCredentials?: boolean } = {},
): Record<
  "rgb" | "spark" | "arkade" | "bark" | "liquid",
  RawStoredProtocolConfig & WalletAccountNetworkState<BaseAccountNetwork>
> &
  Record<"rgbL1", RawStoredProtocolConfig & WalletAccountNetworkState> {
  const rgbRaw = rawProtocols?.rgb ?? {};
  const {
    apiKey: _apiKey,
    jwt: _jwt,
    nwcUri: _nwcUri,
    mnemonic: _mnemonic,
    ...rgbWithoutPlaintextCredentials
  } = rgbRaw;
  const rgbStored = options.preserveLegacyRgbCredentials ? rgbRaw : rgbWithoutPlaintextCredentials;
  const rgbL1Raw = rawProtocols?.rgbL1 ?? {};
  const sparkRaw = rawProtocols?.spark ?? {};
  const arkadeRaw = rawProtocols?.arkade ?? {};
  const barkRaw = rawProtocols?.bark ?? {};
  const liquidRaw = rawProtocols?.liquid ?? {};

  return {
    rgb: {
      ...rgbStored,
      network: sanitizeAccountNetwork("RGB", rgbRaw.network),
      networkChangedAt: sanitizeAccountNetworkChangedAt(rgbRaw.networkChangedAt),
    },
    rgbL1: {
      ...rgbL1Raw,
      network: sanitizeAccountNetwork("RGB_L1", rgbL1Raw.network),
      networkChangedAt: sanitizeAccountNetworkChangedAt(rgbL1Raw.networkChangedAt),
    },
    spark: {
      ...sparkRaw,
      network: sanitizeAccountNetwork("SPARK", sparkRaw.network),
      networkChangedAt: sanitizeAccountNetworkChangedAt(sparkRaw.networkChangedAt),
    },
    arkade: {
      ...arkadeRaw,
      network: sanitizeAccountNetwork("ARKADE", arkadeRaw.network),
      networkChangedAt: sanitizeAccountNetworkChangedAt(arkadeRaw.networkChangedAt),
    },
    bark: {
      ...barkRaw,
      network: sanitizeAccountNetwork("BARK", barkRaw.network),
      networkChangedAt: sanitizeAccountNetworkChangedAt(barkRaw.networkChangedAt),
    },
    liquid: {
      ...liquidRaw,
      network: sanitizeAccountNetwork("LIQUID", liquidRaw.network),
      networkChangedAt: sanitizeAccountNetworkChangedAt(liquidRaw.networkChangedAt),
    },
  };
}

export function extractAccountNetworkMap(
  rawProtocols: Record<string, RawStoredProtocolConfig> | undefined,
): WalletAccountNetworkMap {
  const sanitized = sanitizeStoredProtocolConfigs(rawProtocols);

  return {
    RGB: {
      network: sanitized.rgb.network,
      networkChangedAt: sanitized.rgb.networkChangedAt,
    },
    RGB_L1: {
      network: sanitized.rgbL1.network,
      networkChangedAt: sanitized.rgbL1.networkChangedAt,
    },
    SPARK: {
      network: sanitized.spark.network,
      networkChangedAt: sanitized.spark.networkChangedAt,
    },
    ARKADE: {
      network: sanitized.arkade.network,
      networkChangedAt: sanitized.arkade.networkChangedAt,
    },
    BARK: {
      network: sanitized.bark.network,
      networkChangedAt: sanitized.bark.networkChangedAt,
    },
    LIQUID: {
      network: sanitized.liquid.network,
      networkChangedAt: sanitized.liquid.networkChangedAt,
    },
  };
}

/** kaleido-ui only knows `signet`. */
export function toUiAccountNetwork(network: WalletAccountNetwork): BaseAccountNetwork {
  return network === "mutinynet" ? "signet" : network;
}

export function getAccountNetworkTone(network: WalletAccountNetwork): WalletNetworkTone {
  if (network === "mainnet") return "mainnet";
  if (network === "regtest") return "regtest";
  return "testchain";
}

export function getAccountNetworkLabel(
  network: WalletAccountNetwork,
  account?: WalletAccountProtocol,
): string {
  switch (network) {
    case "mainnet":
      return "Mainnet";
    case "testnet":
      return "Testnet";
    case "regtest":
      return "Regtest";
    case "mutinynet":
      return "Mutinynet";
    case "signet":
      // Elsewhere `signet` still means Mutinynet.
      return account === "BARK" || account === "RGB_L1" ? "Signet" : "Mutinynet";
  }
}

export function getAccountNetworkUi(network: WalletAccountNetwork): {
  bannerClassName: string;
  badgeClassName: string;
  borderClassName: string;
  subtleClassName: string;
  label: string;
} {
  const label = getAccountNetworkLabel(network);
  const tone = getAccountNetworkTone(network);

  if (tone === "mainnet") {
    return {
      label,
      bannerClassName: "border-success/35 bg-success/10 text-success",
      badgeClassName: "border-success/35 bg-success/12 text-success",
      borderClassName: "border-success/30",
      subtleClassName: "text-success",
    };
  }

  if (tone === "regtest") {
    return {
      label,
      bannerClassName: "border-danger/35 bg-danger/10 text-danger",
      badgeClassName: "border-danger/35 bg-danger/12 text-danger",
      borderClassName: "border-danger/30",
      subtleClassName: "text-danger",
    };
  }

  return {
    label,
    bannerClassName: "border-warning/35 bg-warning/10 text-warning",
    badgeClassName: "border-warning/35 bg-warning/12 text-warning",
    borderClassName: "border-warning/30",
    subtleClassName: "text-warning",
  };
}

export function wasNetworkRecentlyChanged(
  changedAt: number | null | undefined,
  withinMs = 10 * 60 * 1000,
): boolean {
  if (!changedAt) return false;
  return Date.now() - changedAt <= withinMs;
}

function detectBitcoinAddressNetwork(input: string): "mainnet" | "testchain" | "regtest" | null {
  const lower = input.trim().toLowerCase();

  if (!lower) return null;
  if (lower.startsWith("bc1") || lower.startsWith("1") || lower.startsWith("3")) return "mainnet";
  if (
    lower.startsWith("tb1") ||
    lower.startsWith("m") ||
    lower.startsWith("n") ||
    lower.startsWith("2")
  )
    return "testchain";
  if (lower.startsWith("bcrt1")) return "regtest";

  return null;
}

function stripLightningUriScheme(input: string): string {
  const trimmed = input.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("web+lightning:")) return trimmed.slice("web+lightning:".length);
  if (lower.startsWith("lightning:")) return trimmed.slice("lightning:".length);
  return trimmed;
}

function detectLightningInvoiceNetwork(input: string): "mainnet" | "testchain" | "regtest" | null {
  const lower = stripLightningUriScheme(input).toLowerCase();

  if (lower.startsWith("lnbcrt")) return "regtest";
  if (lower.startsWith("lnbc")) return "mainnet";
  if (lower.startsWith("lntb") || lower.startsWith("lnsb")) return "testchain";

  return null;
}

function detectArkadeAddressNetwork(input: string): "mainnet" | "testchain" | null {
  const lower = input.trim().toLowerCase();
  if (!lower) return null;
  if (lower.startsWith("ark1")) return "mainnet";
  if (lower.startsWith("tark1")) return "testchain";
  return null;
}

// Checksum-verified base58 decoder (double-SHA256), as rust-elements uses.
const base58checkDecode = base58check(sha256).decode;

// Liquid "blinded" (confidential) base58 version bytes, per rust-elements
// AddressParams: 12 = Liquid mainnet, 23 = Liquid testnet, 4 = Elements regtest.
const LIQUID_CONFIDENTIAL_BASE58_NETWORK: Record<number, "mainnet" | "testchain" | "regtest"> = {
  12: "mainnet",
  23: "testchain",
  4: "regtest",
};

/** The bare address of a `liquidnetwork:`/`liquidtestnet:` URI, else the input. */
function stripLiquidUriScheme(input: string): string {
  const trimmed = input.trim();
  const match = /^liquid(?:network|testnet):/i.exec(trimmed);
  if (!match) return trimmed;
  const rest = trimmed.slice(match[0].length);
  const query = rest.indexOf("?");
  return query === -1 ? rest : rest.slice(0, query);
}

/**
 * The chain a Liquid address belongs to. Bech32/blech32 by HRP — confidential
 * (CT) `lq1`/`tlq1`/`el1`, unconfidential `ex1`/`tex1`/`ert1` — and legacy
 * confidential base58 (`VJL…`/`VT…`, `CT…`) by its checksummed version byte.
 * A URI scheme around the address is removed first, so a wrapped address is
 * judged by the address itself and never by the scheme that claims it.
 */
export function detectLiquidAddressNetwork(
  input: string,
): "mainnet" | "testchain" | "regtest" | null {
  const bare = stripLiquidUriScheme(input);
  const lower = bare.toLowerCase();
  if (!lower) return null;
  if (lower.startsWith("tlq1") || lower.startsWith("tex1")) return "testchain";
  if (lower.startsWith("el1") || lower.startsWith("ert1")) return "regtest";
  if (lower.startsWith("lq1") || lower.startsWith("ex1")) return "mainnet";
  try {
    const payload = base58checkDecode(bare);
    if (payload.length === 55) return LIQUID_CONFIDENTIAL_BASE58_NETWORK[payload[0]] ?? null;
  } catch {
    // Not base58check: nothing more to read from it.
  }
  return null;
}

/**
 * Whether a Liquid address is confidential (carries a blinding key): bech32
 * `lq1`/`tlq1`/`el1`, or a legacy base58 form with a blinded version byte.
 * A drain to an explicit (`ex1`/`tex1`/`ert1`) recipient has no blinded
 * output for lwk to blind, so send-max is only offered for these.
 */
export function isLiquidConfidentialAddress(input: string): boolean {
  const bare = stripLiquidUriScheme(input);
  const lower = bare.toLowerCase();
  if (lower.startsWith("lq1") || lower.startsWith("tlq1") || lower.startsWith("el1")) return true;
  if (lower.startsWith("ex1") || lower.startsWith("tex1") || lower.startsWith("ert1")) return false;
  try {
    const payload = base58checkDecode(bare);
    return payload.length === 55 && payload[0] in LIQUID_CONFIDENTIAL_BASE58_NETWORK;
  } catch {
    return false;
  }
}

export function validateDestinationNetworkCompatibility(args: {
  destination: string;
  addressType:
    | "bitcoin"
    | "lightning"
    | "lightning-address"
    | "lnurl-pay"
    | "arkade"
    | "rgb"
    | "spark"
    | "liquid"
    | "unknown"
    | "invalid";
  accountNetwork: WalletAccountNetwork;
}): string | null {
  const { destination, addressType, accountNetwork } = args;

  const detectedNetwork =
    addressType === "bitcoin"
      ? detectBitcoinAddressNetwork(destination)
      : addressType === "lightning"
        ? detectLightningInvoiceNetwork(destination)
        : addressType === "arkade"
          ? detectArkadeAddressNetwork(destination)
          : addressType === "liquid"
            ? detectLiquidAddressNetwork(destination)
            : addressType === "spark"
              ? decodeSparkAddressNetwork(destination)
              : null;

  // A Liquid address whose chain cannot be read is refused rather than let
  // through: unlike the other rails there is no later parse that would catch
  // a wrong-chain recipient before signing.
  if (!detectedNetwork && addressType === "liquid") {
    return "Error: Could not determine which Liquid network this address belongs to.";
  }
  if (!detectedNetwork) return null;

  if (detectedNetwork === "mainnet" && accountNetwork !== "mainnet") {
    return `Error: This destination is mainnet, but the selected account is on ${getAccountNetworkLabel(accountNetwork)}.`;
  }

  if (detectedNetwork === "regtest" && accountNetwork !== "regtest") {
    return `Error: This destination is regtest, but the selected account is on ${getAccountNetworkLabel(accountNetwork)}.`;
  }

  if (
    detectedNetwork === "testchain" &&
    accountNetwork !== "testnet" &&
    accountNetwork !== "signet" &&
    accountNetwork !== "mutinynet"
  ) {
    return `Error: This destination is a testnet/signet address, but the selected account is on ${getAccountNetworkLabel(accountNetwork)}.`;
  }

  if (detectedNetwork !== "mainnet" && accountNetwork === "mainnet") {
    return "Error: Test-chain destinations are blocked while the selected account is on Mainnet.";
  }

  return null;
}

/** Spark and Arkade connect on unlock unless the user turned them off. */
export function isOptionalAccountEnabled(config: RawStoredProtocolConfig | undefined): boolean {
  return config?.enabled !== false;
}
