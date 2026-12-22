/**
 * Display metadata of Liquid assets this wallet issued. The registry does not
 * know a freshly issued asset, so without this the engine shows its id prefix
 * and formats it with 8 decimals. Asset ids are global and the metadata is
 * public (it is committed into the asset id), so one flat map serves every
 * wallet and network.
 */
export interface LiquidIssuedAssetMeta {
  ticker: string;
  name: string;
  precision: number;
}

const STORAGE_KEY = "liquidIssuedAssets";

export async function loadLiquidIssuedAssets(): Promise<Record<string, LiquidIssuedAssetMeta>> {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const value = stored[STORAGE_KEY];
  return value && typeof value === "object" ? (value as Record<string, LiquidIssuedAssetMeta>) : {};
}

export async function rememberLiquidIssuedAsset(
  assetId: string,
  meta: LiquidIssuedAssetMeta,
): Promise<void> {
  const current = await loadLiquidIssuedAssets();
  await chrome.storage.local.set({ [STORAGE_KEY]: { ...current, [assetId]: meta } });
}
