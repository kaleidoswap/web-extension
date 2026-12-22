import {
  arkadeClientManager,
  arkadeIntentsClientManager,
} from "@kaleidoswap/wallet-engine/adapters/arkade";

export type IntentsWallet = ReturnType<typeof arkadeClientManager.getWallet>;

export function hasArkadeIntentsVenue(): boolean {
  return (
    arkadeClientManager.isInitialized() &&
    arkadeIntentsClientManager.isInitialized(arkadeClientManager.getWallet())
  );
}

/** Use the same wallet before and after an asynchronous operation. */
export function requireArkadeIntentsVenue(wallet: IntentsWallet = arkadeClientManager.getWallet()) {
  if (wallet === arkadeClientManager.getWallet()) {
    const venue = arkadeIntentsClientManager.getVenue(wallet);
    if (venue) return venue;
  }
  throw new Error("Arkade wallet changed. Unlock the wallet and try again.");
}
