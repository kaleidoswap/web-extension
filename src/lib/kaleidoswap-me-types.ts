// Shared kaleidoswap.me handle record shape + validator. Lives apart from
// kaleidoswap-me.ts so UI surfaces can validate storage values without
// pulling the Spark client manager (background-only) into the popup bundle.

export interface StoredHandle {
  name: string;
  lightningAddress: string;
  sparkAddress: string;
  claimedAt: number;
  /** Whether this wallet owns the registry entry or is only its payment target. */
  access?: "owner" | "target";
  /** The Nostr public key (hex) the registry's NIP-05 record points to; null for none. */
  nostrPubkey?: string | null;
  /**
   * The wallet's Nostr identity changed or was removed and the registry still
   * points the NIP-05 record at the previous key.
   */
  nostrStale?: boolean;
}

export function isStoredHandle(value: unknown): value is StoredHandle {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<StoredHandle>;
  return (
    typeof v.name === "string" &&
    typeof v.lightningAddress === "string" &&
    typeof v.sparkAddress === "string" &&
    typeof v.claimedAt === "number" &&
    (v.access === undefined || v.access === "owner" || v.access === "target") &&
    (v.nostrPubkey === undefined || v.nostrPubkey === null || typeof v.nostrPubkey === "string") &&
    (v.nostrStale === undefined || typeof v.nostrStale === "boolean")
  );
}
