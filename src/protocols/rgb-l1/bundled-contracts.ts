import { USDT_RGB_CONTRACT_IDS } from "@/lib/assets/known-assets";
import { log } from "@/lib/log";

/**
 * RGB contracts shipped with the wallet, by contract id, so that a first invoice
 * can name an asset the wallet has never held. Base64 of the issuer's .rgb file:
 * the id commits to the content and rgb-lib checks the network and schema, so a
 * wrong file cannot stand in for the asset.
 *
 * Mainnet USDT: github.com/UTEXO-Protocol/docs, files/usdt-on-bitcoin,
 * SHA-256 9f6c2d8c334dbb29a2c10482c883b55ab35edaf180076ba667839ea042de0654.
 * Signet USDT: sent by the UTEXO team,
 * SHA-256 cfe87f2178c1241b2b2e1c219ec5beaf84d5fe9c6e43ca6e12e05217fc978c5c.
 */
const BUNDLED_CONTRACTS: Readonly<Record<string, string>> = {
  [USDT_RGB_CONTRACT_IDS.mainnet]:
    "UkdCAENPTgEAAADxtdnVZPFZuyIbqJodcmmkQ6VM9XjoFZu3JziYcI4EiYT+K2sAAAAADQBzc2k6YW5vbnltb3VzAAAABtEHAQADAAAAALkLAQAMAAtVU0RUQml0Y29pbr0LAQABAAbACwEAHQAAsaQAAAAAAACjt4FTEckvxOWzIrmkIQOw2I9oFcILAQAdAAGxpAAAAAAAAKXm9JGk57l8MNGRk2y0U7pKqEZKwwsBAAwAC1VTRFRCaXRjb2luAgCsDwABAAC+bpYZ+A0RVntGUZn8MeLx+b0OVd8dFVnfaMB7K5K6fAIAAAAT8HEA62OYYa0PAAIAAL5ulhn4DRFWe0ZRmfwx4vH5vQ5V3x0VWd9owHsrkrp8AAAAAF6IlB109+08AL5ulhn4DRFWe0ZRmfwx4vH5vQ5V3x0VWd9owHsrkrp8AQAAAPceVpd3ue0YAAAAAA==",
  [USDT_RGB_CONTRACT_IDS.signet]:
    "UkdCAENPTgEAAADxtdnVZPFZuyIbqJodcmmkQ6VM9XjoFZu3JziYcI4EiU/IK2sAAAAADQBzc2k6YW5vbnltb3VzAwAABtEHAQADAAAAALkLAQAMAAtVU0RUQml0Y29pbr0LAQABAAbACwEAHQAAsaQAAAAAAAB2NgHZYaF+tM1q+sSWzCe2Ow4a78ILAQAdAAGxpAAAAAAAAMwaLb+IskSlcBNxJVXF3fuXX9iEwwsBAAwAC1VTRFRCaXRjb2luAgCsDwABAADgQzif/QEkXotR+/W/3xu2WQwSd9/LEUW6AthSTpzD3gAAAACsWZyIm41ax60PAAoAAHvXdHWscj5rXT/TeoyLc37yYLCJnX0gpp0h1Tmi1NqmBAAAAA1dNnNOLcmNAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfAAAAAJ6TjlMb2qTpAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfAQAAAAzA6mw4CFlOAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfAgAAAA9ZFuP43oRtAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfBQAAACY7N0Pn9sTXAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfBgAAAN3tssF5J1m1AJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfBwAAABVRIGTrQRw4AJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfCQAAAJcpg+z2VkmzAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfCgAAAKaIhf/ETWE0AMWF3F9Nmukzed1ZW8a0iJ0943m5//A1sjXzxON+HySVBAAAABz0y9PIuFD3AAAAAA==",
};

export interface ContractWallet {
  getAssetMetadata?: (assetId: string) => unknown;
  importContract?: (contract: Uint8Array, media: Uint8Array[]) => unknown;
}

export function bundledContract(assetId: string): Uint8Array | null {
  if (!Object.hasOwn(BUNDLED_CONTRACTS, assetId)) return null;
  return Uint8Array.from(atob(BUNDLED_CONTRACTS[assetId]), (c) => c.charCodeAt(0));
}

/**
 * Imports the shipped contract of `assetId` if the wallet does not know it yet.
 *
 * Called for an invoice that names the asset, not when the wallet opens: a wallet
 * just restored from its seed must stay empty until its backup is restored. A
 * refused import changes nothing, and the invoice then fails as for any unknown
 * asset.
 */
export async function ensureBundledContract(
  wallet: ContractWallet | null | undefined,
  assetId: unknown,
): Promise<void> {
  if (typeof assetId !== "string" || !wallet?.importContract) return;
  const contract = bundledContract(assetId);
  if (!contract) return;
  try {
    await wallet.getAssetMetadata?.(assetId);
    return;
  } catch {
    /* not known yet */
  }
  try {
    await wallet.importContract(contract, []);
    log.info("[RGB-L1] Imported the shipped contract", assetId);
  } catch (error) {
    log.warn("[RGB-L1] Could not import the shipped contract:", assetId, error);
  }
}

/**
 * A shipped contract with nothing held is not state worth a backup. Only a
 * balance that states every amount as zero says so; any other shape counts.
 */
export function isUnusedBundledAsset(asset: { id: string; balance?: unknown }): boolean {
  if (!Object.hasOwn(BUNDLED_CONTRACTS, asset.id)) return false;
  const balance = (asset.balance ?? {}) as Record<string, unknown>;
  return ["total", "settled", "future", "spendable", "pending", "locked"].every(
    (field) => balance[field] === 0,
  );
}
