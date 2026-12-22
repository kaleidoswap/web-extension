import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

/** Whole USDT we recommend one wallet hold over RGB on mainnet during the beta. Advice, not enforced. */
export const USDT_MAINNET_CAP = 100;

export const RGB_MAINNET_RISK_TITLE = "Turn on RGB mainnet?";

export const RGB_MAINNET_RISK_TEXT =
  "RGB on mainnet is a reckless mode. RGB assets live only in this wallet's own data: if it is lost and not backed up, the assets are gone, and the recovery phrase alone cannot bring them back. Bugs can lose real funds. You alone are responsible for the funds and their backups. During the beta we recommend holding at most 100 USDT per wallet, of the official USDT contract only. The wallet warns you above that, but it cannot stop a sender from paying more.";

/** When the user accepted the mainnet risks, or null if never. */
export async function readRgbMainnetAck(): Promise<number | null> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_MAINNET_ACK);
    const at = stored[STORAGE_KEYS.RGB_L1_MAINNET_ACK];
    return typeof at === "number" && at > 0 ? at : null;
  } catch {
    return null;
  }
}

export async function acceptRgbMainnetRisk(now = Date.now()): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_MAINNET_ACK]: now });
}

export interface UsdtMainnetCap {
  /** Whole USDT already held, incoming included. */
  held: number;
  /** Whole USDT left under the recommended amount. */
  remaining: number;
}

/** How much of the mainnet USDT allowance a balance of `heldRaw` base units leaves. */
export function usdtMainnetCap(heldRaw: number, precision: number): UsdtMainnetCap {
  const held = Math.max(0, heldRaw) / 10 ** Math.max(0, precision);
  return { held, remaining: Math.max(0, USDT_MAINNET_CAP - held) };
}
