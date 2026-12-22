import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolType } from "@/protocols/types/base";
import { ProviderRequestError } from "./provider-errors";

/** Accounts that can be the wallet sites and NWC connections pay from. */
export const SITE_WALLET_PROTOCOLS = ["SPARK", "ARKADE", "RGB_LN", "RGB_L1"] as const;
export type SiteWalletProtocol = (typeof SITE_WALLET_PROTOCOLS)[number];

export function isSiteWalletProtocol(value: unknown): value is SiteWalletProtocol {
  return (SITE_WALLET_PROTOCOLS as readonly unknown[]).includes(value);
}

/** Accounts holding this wallet's plain on-chain BTC, in preference order. */
const ONCHAIN_BITCOIN_PROTOCOLS: ProtocolType[] = ["RGB_L1", "RGB_LN"];

interface ReceivedAddress {
  address?: string;
  format?: string;
}

function isConnected(protocolManager: ProtocolManager, protocol: ProtocolType): boolean {
  try {
    return protocolManager.getAdapter(protocol).isConnected();
  } catch {
    return false;
  }
}

export function noOnchainAccountError(): ProviderRequestError {
  return new ProviderRequestError(
    "No on-chain Bitcoin account is connected. Turn on the RGB account to get a Bitcoin address.",
    "NO_ONCHAIN_ACCOUNT",
  );
}

/**
 * The Bitcoin address `webbtc.getAddress()` hands a site: the on-chain BTC
 * account's receive address, never the active layer's Spark or Ark address.
 */
export async function getSiteOnchainAddress(
  protocolManager: ProtocolManager,
  ensureAdapterConnected: (protocol: ProtocolType) => Promise<void>,
): Promise<{ address: string }> {
  for (const connectFirst of [false, true]) {
    for (const protocol of ONCHAIN_BITCOIN_PROTOCOLS) {
      try {
        if (connectFirst) await ensureAdapterConnected(protocol);
        if (!isConnected(protocolManager, protocol)) continue;
        const received = (await protocolManager
          .getAdapter(protocol)
          .getReceiveAddress()) as ReceivedAddress;
        if (received?.address && received.format === "BTC_ADDRESS") {
          return { address: received.address };
        }
      } catch {
        /* not registered, offline or no address: try the next account */
      }
    }
  }
  throw noOnchainAccountError();
}

/**
 * `webbtc.getAddress({ protocol })`: an on-chain address of that account. Arkade
 * answers with its boarding address; an account with no on-chain address fails.
 */
export async function getSiteAccountOnchainAddress(
  protocolManager: ProtocolManager,
  protocol: ProtocolType,
): Promise<{ address: string }> {
  const adapter = protocolManager.getAdapter(protocol);
  const received = (await adapter.getReceiveAddress(
    protocol === "ARKADE" ? "boarding" : undefined,
  )) as ReceivedAddress;
  if (
    received?.address &&
    (received.format === "BTC_ADDRESS" || received.format === "LIQUID_ADDRESS")
  ) {
    return { address: received.address };
  }
  throw new ProviderRequestError(
    `The ${protocol} account has no on-chain address`,
    "METHOD_NOT_SUPPORTED",
  );
}
