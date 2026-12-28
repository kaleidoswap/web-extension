import type { WalletAccountId } from "@/lib/wallet/accounts";
import { isLiquidPolicyAsset } from "@/lib/wallet/liquid-assets";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";
import {
  BTC_ASSET_PUBKEY,
  USDB_TOKEN_ADDRESS,
  USDB_TOKEN_ADDRESS_ALIASES,
} from "@/protocols/types/flashnet";

/** Liquid Testnet USDt (PEGx). The adapter only knows the mainnet id. */
export const LIQUID_TESTNET_USDT_ASSET_ID =
  "b612eb46313a2cd6ebabd8b7a8eed5696e29898b87a43bff41c94f51acef9d73";

export const LIQUID_MAINNET_USDT_ASSET_ID =
  "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2";

/**
 * UTEXO's bridged USDT (BFA, backed by USDT0 on Arbitrum One), one contract per
 * Bitcoin network. Sources: docs.utexo.com/usdt-on-bitcoin/overview (mainnet)
 * and the UTEXO team (signet, their sandbox).
 */
export const USDT_RGB_CONTRACT_IDS = {
  signet: "rgb:aLvfTddr-1JFgHMk-eWhCKg4-c3bKHdR-sXDrcGu-umKmTBw",
  mainnet: "rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58",
} as const;

/** The default USDT contract for a new RGB receive on this Bitcoin network. */
export function usdtRgbContractId(network: string): string | null {
  return network === "mainnet" || network === "signet" ? USDT_RGB_CONTRACT_IDS[network] : null;
}

/** Decimals of the contracts in {@link USDT_RGB_CONTRACT_IDS}. */
export const USDT_RGB_PRECISION = 6;

/** Whether this is one of UTEXO's USDT contracts. The id commits to the contract. */
export function isOfficialRgbUsdt(assetId: string | null | undefined): boolean {
  return Object.values<string | null | undefined>(USDT_RGB_CONTRACT_IDS).includes(assetId);
}

/**
 * The signet maker uses Mutinynet for RGB and Liquid Testnet for L-USDT. Its RGB USDT is the
 * faucet's bridged (BFA) asset, issued on the RGB 0.11.2-rc.4 BFA schema.
 */
const DEFAULT_MAKER_RGB_USDT_CONTRACT_ID = "rgb:rHl0WnFw-o_q5Ms6-iBo5mbV-v4V_Wmg-_UY93Ya-fQLQ7Vo";
const configuredMakerRgbUsdt = process.env.VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID?.trim();
const useConfiguredMakerRgbUsdt = Boolean(
  configuredMakerRgbUsdt &&
  /^rgb:[A-Za-z0-9_~]{8}(?:-[A-Za-z0-9_~]{7}){5}$/.test(configuredMakerRgbUsdt),
);
export const MAKER_RGB_USDT_CONTRACT_ID = useConfiguredMakerRgbUsdt
  ? configuredMakerRgbUsdt!
  : DEFAULT_MAKER_RGB_USDT_CONTRACT_ID;
/** The schema of {@link MAKER_RGB_USDT_CONTRACT_ID}, which an HTLC lock is checked against. */
export type MakerRgbUsdtSchema = "Nia" | "Ifa" | "Bfa";
const configuredMakerRgbUsdtSchema = process.env.VITE_SIGNET_MAKER_RGB_USDT_SCHEMA?.trim();
export const MAKER_RGB_USDT_SCHEMA: MakerRgbUsdtSchema = useConfiguredMakerRgbUsdt
  ? configuredMakerRgbUsdtSchema === "Bfa" || configuredMakerRgbUsdtSchema === "Ifa"
    ? configuredMakerRgbUsdtSchema
    : "Nia"
  : "Bfa";
/**
 * The Mutinynet faucet USDT issued before RGB 0.11.2-rc.4, which changed the BFA schema without
 * a migration: no wallet on the new version accepts it any more.
 */
export const RETIRED_MUTINYNET_USDT_ID = "rgb:2FB8lVZA-dnFf4ci-wdU9xin-Rjm72L1-LSOyAq3-KAICMoI";

export const MAKER_LIQUID_TESTNET_USDT_ASSET_ID =
  "5a061a1c68cb9f18c945d9d8cf24f5b9e1360fad120614eb6633113a04e22c1d";

interface KnownAsset {
  ticker: string;
  name: string;
  logoUri?: string;
  usdPeg?: true;
}

const RGB_USDT: KnownAsset = {
  ticker: "USDT",
  name: "Tether USD",
  logoUri: "/icons/crypto/usdt.png",
  usdPeg: true,
};
const LIQUID_USDT: KnownAsset = { ...RGB_USDT, ticker: "USDt" };
const SPARK_USDB: KnownAsset = {
  ticker: "USDB",
  name: "USD Bitcoin",
  logoUri: "/icons/crypto/usdb.png",
  usdPeg: true,
};
const RGB_XAUT: KnownAsset = { ticker: "XAUT", name: "Tether Gold" };

type KnownAssetAccount = "RGB" | "RGB_L1" | "LIQUID" | "SPARK";
type KnownAssetsByNetwork = Partial<Record<WalletAccountNetwork, ReadonlyMap<string, KnownAsset>>>;

const MUTINYNET_RGB_ASSETS = new Map<string, KnownAsset>([
  ["rgb:lX~ToKsO-Iup7dJ5-UM794sA-9WD21ge-VHYzBGb-E9PA_h0", RGB_USDT], // RGB Lightning maker.
  // Only the configured maker contract: after a maker reset the old one is just a token.
  [MAKER_RGB_USDT_CONTRACT_ID, RGB_USDT],
  ["rgb:Qk7UxhdW-SSeWzGK-r~_ujxS-PqGIAtt-qopmL0H-DBZNO5s", RGB_USDT], // maker NIA USDT, before BFA.
  ["rgb:rHl0WnFw-o_q5Ms6-iBo5mbV-v4V_Wmg-_UY93Ya-fQLQ7Vo", RGB_USDT], // BFA faucet.
  ["rgb:cSK9hbSI-_RG_rV4-GdsOfvq-aDquUGm-ASVMH90-It~k75g", RGB_XAUT], // NIA faucet.
  ["rgb:2UmWi5AH-YyLespW-xZQrN_e-xx8fFi_-L2kFYiE-FH2RsoI", RGB_XAUT], // NIA faucet, before rc.4.
]);

const KNOWN_ASSETS: Record<KnownAssetAccount, KnownAssetsByNetwork> = {
  RGB: {
    signet: MUTINYNET_RGB_ASSETS,
  },
  RGB_L1: {
    mainnet: new Map([[USDT_RGB_CONTRACT_IDS.mainnet, RGB_USDT]]),
    signet: new Map([[USDT_RGB_CONTRACT_IDS.signet, RGB_USDT]]),
    mutinynet: MUTINYNET_RGB_ASSETS,
  },
  LIQUID: {
    mainnet: new Map([[LIQUID_MAINNET_USDT_ASSET_ID, LIQUID_USDT]]),
    testnet: new Map([
      [LIQUID_TESTNET_USDT_ASSET_ID, LIQUID_USDT],
      [MAKER_LIQUID_TESTNET_USDT_ASSET_ID, LIQUID_USDT],
    ]),
  },
  SPARK: {
    mainnet: new Map([[USDB_TOKEN_ADDRESS.mainnet, SPARK_USDB]]),
    regtest: new Map(USDB_TOKEN_ADDRESS_ALIASES.map((id) => [id, SPARK_USDB])),
  },
};

/** Issuer-provided tickers and names never establish a known asset's identity. */
export function getKnownAsset(
  accountId: WalletAccountId,
  network: string | null | undefined,
  assetId: string | null | undefined,
): KnownAsset | undefined {
  if (!network || !assetId || accountId === "ARKADE" || accountId === "BARK") return undefined;
  // Hex and Bech32 identifiers are case insensitive. RGB ids are base64.
  const id = accountId === "LIQUID" || accountId === "SPARK" ? assetId.toLowerCase() : assetId;
  const networks = KNOWN_ASSETS[accountId];
  if (!Object.hasOwn(networks, network)) return undefined;
  return networks[network as WalletAccountNetwork]?.get(id);
}

export function isKnownUsdtAsset(
  accountId: WalletAccountId,
  network: string | null | undefined,
  assetId: string,
): boolean {
  const asset = getKnownAsset(accountId, network, assetId);
  return asset === RGB_USDT || asset === LIQUID_USDT;
}

/** Whether two Spark token ids name the same token on `network`, USDB aliases included. */
export function isSameSparkToken(
  network: string | null | undefined,
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const known = getKnownAsset("SPARK", network, a.trim());
  return known === SPARK_USDB && getKnownAsset("SPARK", network, b.trim()) === SPARK_USDB;
}

/** The asset id the Spark and Arkade adapters give native BTC. */
export const ADAPTER_BTC_ASSET_ID = "BTC";

export function isAdapterBtcAsset(asset: { id?: string | null } | null | undefined): boolean {
  return asset?.id === ADAPTER_BTC_ASSET_ID;
}

/** The generic RGB logo every unrecognized RGB asset shows. */
export const RGB_GENERIC_LOGO = "/icons/rgb/rgb-protocol.webp";

/** Always return bundled artwork so an unrecognized ticker cannot select a logo. */
export function trustedAssetLogo(
  accountId: WalletAccountId | null | undefined,
  network: string | null | undefined,
  assetId: string | null | undefined,
): string {
  if (
    assetId === "BTC" ||
    (accountId === "SPARK" && assetId === BTC_ASSET_PUBKEY) ||
    // L-BTC is bitcoin: the network badge says Liquid, not the coin.
    (accountId === "LIQUID" && !!assetId && isLiquidPolicyAsset(assetId))
  ) {
    return "/icons/crypto/btc.png";
  }
  const known = accountId ? getKnownAsset(accountId, network, assetId) : undefined;
  if (known?.logoUri) return known.logoUri;
  switch (accountId) {
    case "RGB":
    case "RGB_L1":
      return RGB_GENERIC_LOGO;
    case "LIQUID":
      return "/icons/liquid/logo-liquid.svg";
    case "SPARK":
      return "/icons/crypto/spark.png";
    case "ARKADE":
      return "/icons/arkade/arkade-icon.svg";
    default:
      return "/icons/icon32.png";
  }
}

export function rgbAssetLogoOverride(
  accountId: "RGB" | "RGB_L1",
  network: string | null | undefined,
  assetId: string | null | undefined,
): string | undefined {
  const asset = getKnownAsset(accountId, network, assetId);
  return asset ? asset.logoUri : RGB_GENERIC_LOGO;
}
