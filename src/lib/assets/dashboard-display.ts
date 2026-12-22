const TRAILING_NETWORK_QUALIFIER =
  /(?:^|\s+)(?:over|on|via)\s+(?:liquid(?:\s+network)?|rgb(?:-(?:l1|ln))?|spark|arkade|lightning|bitcoin)\s*$/iu;

/**
 * Wallet providers may decorate an asset's metadata name with its transport,
 * for example "USDT over Liquid". Network identity is already represented by
 * the asset card's badges and selectors, so keep the name protocol-neutral.
 */
export function getDashboardAssetDisplayName(name: string | undefined, ticker: string): string {
  const normalized = (name ?? "").trim().replace(TRAILING_NETWORK_QUALIFIER, "").trim();
  return normalized || ticker;
}
