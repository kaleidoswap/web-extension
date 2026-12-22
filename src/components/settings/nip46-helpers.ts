import type { OriginPermissionView } from "@/lib/runtime/background-api-protocol";
import { ensureAllSitesPermission } from "@/lib/runtime/host-permissions";

// Matches bunkerConsentOrigin() in src/protocols/nostr/nip46.ts — duplicated
// (rather than imported) because that module pulls in background-only code
// (chrome.alarms, relay sockets) that has no business in the popup bundle.
const NIP46_SCOPE_PREFIX = "nip46:";

/**
 * NIP-46 bunker clients are stored under a synthetic "nip46:<clientPubkey>"
 * pseudo-origin, so Connected Apps shows them in their own display-only
 * section instead of the generic site list.
 */
export function isNip46Scope(origin: string): boolean {
  return origin.startsWith(NIP46_SCOPE_PREFIX);
}

export interface Nip46ConnectedAppView {
  origin: string;
  clientPubkey: string;
  approvedAt: number;
}

/** Convert NIP-46 permission-store pseudo-origins into displayable app rows. */
export function getNip46ConnectedApps(
  permissions: OriginPermissionView[],
): Nip46ConnectedAppView[] {
  return permissions
    .filter((permission) => isNip46Scope(permission.origin))
    .map((permission) => ({
      origin: permission.origin,
      clientPubkey: permission.origin.slice(NIP46_SCOPE_PREFIX.length),
      approvedAt: permission.approvedAt,
    }))
    .filter((connection) => connection.clientPubkey.length > 0)
    .sort((a, b) => b.approvedAt - a.approvedAt);
}

/**
 * Relay WebSockets need the all-sites host permission (MV3). Always ask instead
 * of trusting cached UI state: the request is a no-op returning true when the
 * permission is already held, and must run inside the click's user gesture.
 */
export async function ensureBunkerHostPermission(
  ensurePermission: () => Promise<boolean> = ensureAllSitesPermission,
): Promise<boolean> {
  return ensurePermission();
}
