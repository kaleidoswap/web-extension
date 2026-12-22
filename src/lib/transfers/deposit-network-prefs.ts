import { chromeStorage } from "../runtime/chrome-storage";
import { STORAGE_KEYS } from "../runtime/storage-keys";

type NetworkType = "onchain" | "lightning" | "spark" | "arkade";

type DefaultNetworks = Record<string, NetworkType>;

export async function getDepositDefaultNetwork(assetId: string): Promise<NetworkType | null> {
  const result = await chromeStorage.get<{ depositDefaultNetworks?: DefaultNetworks }>(
    STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS,
  );
  return result.depositDefaultNetworks?.[assetId] ?? null;
}

export async function setDepositDefaultNetwork(
  assetId: string,
  network: NetworkType,
): Promise<void> {
  const result = await chromeStorage.get<{ depositDefaultNetworks?: DefaultNetworks }>(
    STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS,
  );
  const existing = result.depositDefaultNetworks ?? {};
  await chromeStorage.set({
    [STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS]: { ...existing, [assetId]: network },
  });
}
