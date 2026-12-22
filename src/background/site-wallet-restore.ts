import { ProviderRequestError } from "./provider-errors";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolType } from "@/protocols/types/base";

/**
 * While the wallet unlocks, the engine makes the first account that finishes
 * connecting the active one (a local RGB on-chain wallet connects in moments,
 * Spark can take ~10s). The account the user chose for sites is put back only
 * once every account has settled. A site payment read in between would be
 * checked against, and paid from, whichever account connected first, so site
 * payments wait here for that restore.
 */
export const SITE_WALLET_RESTORE_TIMEOUT_MS = 30_000;

let pendingRestore: Promise<void> | null = null;

/** Hold site payments until this unlock's connect phase has restored the site wallet. */
export function trackSiteWalletRestore(connectPhase: Promise<unknown>): void {
  const settled = connectPhase.then(
    () => undefined,
    () => undefined,
  );
  pendingRestore = settled;
  void settled.then(() => {
    if (pendingRestore === settled) pendingRestore = null;
  });
}

/** Resolve once the wallet used by sites is in place; fail rather than pay from another account. */
export async function waitForSiteWallet(
  timeoutMs: number = SITE_WALLET_RESTORE_TIMEOUT_MS,
): Promise<void> {
  const pending = pendingRestore;
  if (!pending) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    pending.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  if (timedOut) {
    throw new ProviderRequestError(
      "The wallet is still connecting its accounts. Try again in a moment.",
      "CONNECTION_TIMED_OUT",
    );
  }
}

/** The account names the wallet shows, for errors a site passes on to the user. */
const SITE_WALLET_LABELS: Record<string, string> = {
  SPARK: "Spark",
  ARKADE: "Arkade",
  RGB_LN: "RGB & Lightning",
  RGB_L1: "RGB on-chain",
  LIQUID: "Liquid",
  BARK: "Bark",
};

export const CHOOSE_SITE_WALLET =
  "Choose another one under Settings → Connected Apps → Wallet used by sites.";

export function siteWalletLabel(protocol: string | null | undefined): string {
  return (protocol && SITE_WALLET_LABELS[protocol]) || protocol || "the selected account";
}

type SiteAdapter = ReturnType<ProtocolManager["getActiveAdapter"]>;

/** The account the user chose for sites, as saved; unlock fallbacks never overwrite it. */
async function savedSiteWallet(): Promise<ProtocolType | undefined> {
  try {
    const stored = await chrome.storage.local.get("activeProtocol");
    const value = stored?.activeProtocol;
    return typeof value === "string" && value ? (value as ProtocolType) : undefined;
  } catch {
    return undefined;
  }
}

function connectedAdapter(
  protocolManager: ProtocolManager,
  protocol: ProtocolType | null | undefined,
): SiteAdapter | undefined {
  if (!protocol) return undefined;
  try {
    const adapter =
      protocolManager.getActiveProtocol() === protocol
        ? protocolManager.getActiveAdapter()
        : protocolManager.getAdapter(protocol);
    return adapter.isConnected() ? adapter : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Make the wallet used by sites the active account, once an unlock has
 * settled. `adapter` is undefined when that account is not connected: a
 * caller then fails, never serving the site from another account.
 */
export async function resolveSiteWallet(
  protocolManager: ProtocolManager,
  ensureAdapterConnected?: (protocol: ProtocolType | null | undefined) => Promise<void>,
  onConnectError?: (error: unknown) => void,
): Promise<{ protocol: ProtocolType | null; adapter: SiteAdapter | undefined }> {
  await waitForSiteWallet();
  const protocol = (await savedSiteWallet()) ?? protocolManager.getActiveProtocol() ?? null;
  if (protocol && ensureAdapterConnected) {
    await ensureAdapterConnected(protocol).catch((error) => onConnectError?.(error));
  }
  const adapter = connectedAdapter(protocolManager, protocol);
  if (adapter && protocol && protocolManager.getActiveProtocol() !== protocol) {
    await protocolManager.setActiveProtocol(protocol);
  }
  return { protocol, adapter };
}

export function siteWalletNotConnectedError(
  protocol: string | null | undefined,
): ProviderRequestError {
  return new ProviderRequestError(
    `The wallet used by sites (${siteWalletLabel(protocol)}) is not connected. Reconnect it, or choose another one under Settings → Connected Apps → Wallet used by sites.`,
    "CONNECTION_CLOSED",
  );
}

/** The connected adapter of the wallet used by sites, or an error naming it. */
export async function connectedSiteWalletAdapter(
  protocolManager: ProtocolManager,
  ensureAdapterConnected: (protocol: ProtocolType | null | undefined) => Promise<void>,
  onConnectError?: (error: unknown) => void,
): Promise<SiteAdapter> {
  const { protocol, adapter } = await resolveSiteWallet(
    protocolManager,
    ensureAdapterConnected,
    onConnectError,
  );
  if (!adapter) throw siteWalletNotConnectedError(protocol);
  return adapter;
}

/** Test hook: forget any pending restore. */
export function resetSiteWalletRestoreForTests(): void {
  pendingRestore = null;
}
