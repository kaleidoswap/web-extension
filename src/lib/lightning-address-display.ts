import type { LightningAddressHandleState } from "@/hooks/use-lightning-address-handle";

/**
 * Subtitle for a Lightning Address settings row.
 *
 * - While the stored handle is still loading, returns `undefined` so the row
 *   renders title-only instead of flashing the claim CTA for a wallet that
 *   already has an address (same no-flash rule as KaleidoswapHandle and
 *   LightningAddressCard).
 * - Once loaded, returns the real address when one is claimed or linked, and
 *   the claim call-to-action otherwise.
 */
export function lightningAddressRowDescription(
  { handle, loaded }: LightningAddressHandleState,
  claimCta: string,
): string | undefined {
  if (!loaded) return undefined;
  return handle?.lightningAddress || claimCta;
}
