export type FlashnetNetwork = "mainnet" | "regtest";

// Mainnet and regtest share one canonical USDB token address.
export const USDB_TOKEN_ADDRESS: Record<"mainnet" | "regtest", string> = {
  mainnet: "btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87",
  regtest: "btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87",
};

export const USDB_TOKEN_ADDRESS_ALIASES = [
  USDB_TOKEN_ADDRESS.mainnet,
  "btknrt1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qp48s74",
];

export const BTC_ASSET_PUBKEY =
  "020202020202020202020202020202020202020202020202020202020202020202";

export const USDB_DECIMALS = 6;
export const BTC_DECIMALS = 8;

export const FLASHNET_REWARDS_API_URL = "https://rewards.flashnet.xyz";
export const FLASHNET_USDB_REWARDS_DOC_URL = "https://docs.flashnet.xyz/usdb/rewards";
export const SPARK_BALANCES_DOC_URL = "https://docs.spark.money/wallets/balances";

export const DEFAULT_SLIPPAGE_BPS = 100;

export function getFlashnetNetworkForSpark(
  sparkNetwork: string | null | undefined,
): FlashnetNetwork | null {
  const normalized = sparkNetwork?.trim().toLowerCase();
  if (normalized === "mainnet") return "mainnet";
  if (normalized === "regtest") return "regtest";
  return null;
}

export function getFlashnetUsdbTokenAddress(network: FlashnetNetwork): string {
  return USDB_TOKEN_ADDRESS[network];
}

export function isUsdbTokenAddress(value: string | null | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return USDB_TOKEN_ADDRESS_ALIASES.some((alias) => alias.toLowerCase() === normalized);
}
