/**
 * Liquid's policy asset (L-BTC) per chain. Pinned here so a payment URI that
 * names it can be resolved before — and independently of — the wallet's asset
 * inventory, which only learns the id once the Liquid account has synced.
 */

const LIQUID_POLICY_ASSETS = {
  mainnet: "6f0279e9ed041c3d710a9f57d0c02928416460c4b722ae3457a11eec381c526d",
  testnet: "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49",
  regtest: "5ac9f65c0efcc4775e0baec4ec03abdde22473cd3cf33c0419ca290e0751b225",
} as const;

/** L-BTC's asset id on the Liquid chain a wallet network maps to. */
export function liquidPolicyAssetId(network: string | null | undefined): string {
  if (network === "mainnet") return LIQUID_POLICY_ASSETS.mainnet;
  if (network === "regtest") return LIQUID_POLICY_ASSETS.regtest;
  return LIQUID_POLICY_ASSETS.testnet;
}

/** Whether `assetId` is L-BTC on any Liquid chain. Case-insensitive. */
export function isLiquidPolicyAsset(assetId: string): boolean {
  const canonical = assetId.toLowerCase();
  return Object.values(LIQUID_POLICY_ASSETS).some((id) => id === canonical);
}

/** A 32-byte hex asset id, lowercased; null for anything else. */
export function canonicalLiquidAssetId(assetId: string | null | undefined): string | null {
  const trimmed = (assetId ?? "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : null;
}
