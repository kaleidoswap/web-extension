/**
 * BFA burns made through window.rgb, kept per RGB-L1 wallet: the approved
 * payout destination stays with its burn, so a proof shared later names the
 * destination the user approved, never a value from the page or the UI.
 */
import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import type { BurnDestination } from "@/protocols/rgb-l1/burn-destination";
import { rgbL1WalletScope } from "./rgb-requests";

const PREFIX = "rgb:burns:v1:";

export interface RgbBurnRecord {
  txid: string;
  assetId: string;
  amount: string;
  destination: BurnDestination;
  minConfirmations: number;
  origin: string;
  createdAt: number;
  /** Origins the user allowed to receive this burn's proof. */
  proofSharedWith: string[];
}

async function keyOf(adapter: IProtocolAdapter): Promise<string> {
  const { fingerprint, network } = await rgbL1WalletScope(adapter);
  return `${PREFIX}${fingerprint}:${network}`;
}

async function readAll(key: string): Promise<RgbBurnRecord[]> {
  const stored = (await chrome.storage.local.get(key))[key];
  return Array.isArray(stored) ? (stored as RgbBurnRecord[]) : [];
}

export async function saveRgbBurn(
  adapter: IProtocolAdapter,
  record: Omit<RgbBurnRecord, "proofSharedWith" | "createdAt">,
): Promise<void> {
  const key = await keyOf(adapter);
  const burns = (await readAll(key)).filter((b) => b.txid !== record.txid);
  // The page that asked for the burn may read its proof without a second prompt.
  burns.push({ ...record, createdAt: Date.now(), proofSharedWith: [record.origin] });
  await chrome.storage.local.set({ [key]: burns });
}

export async function findRgbBurn(
  adapter: IProtocolAdapter,
  assetId: string,
  txid: string,
): Promise<RgbBurnRecord | null> {
  const burns = await readAll(await keyOf(adapter));
  return burns.find((b) => b.txid === txid && b.assetId === assetId) ?? null;
}

export async function allowRgbBurnProof(
  adapter: IProtocolAdapter,
  assetId: string,
  txid: string,
  origin: string,
): Promise<void> {
  const key = await keyOf(adapter);
  const burns = await readAll(key);
  const burn = burns.find((b) => b.txid === txid && b.assetId === assetId);
  if (!burn) return;
  if (!burn.proofSharedWith.includes(origin)) burn.proofSharedWith.push(origin);
  await chrome.storage.local.set({ [key]: burns });
}
