import type { NostrConsentView } from "@/lib/runtime/background-api-protocol";

/**
 * Event kinds the "Routine event signing" switch auto-approves. Profile
 * metadata (0), the follow list (3) and deletions (5) replace or remove the
 * user's data, so they are left out and keep prompting.
 */
export const ROUTINE_NOSTR_SIGN_KINDS: readonly number[] = [
  1, 6, 7, 16, 1111, 9734, 10000, 10002, 10003, 22242, 24133, 27235, 30008, 30009, 30023, 30078,
];

/**
 * The list the switch granted before it recorded what it added. Turning the
 * switch off on such a site removes these kinds.
 */
const LEGACY_ROUTINE_NOSTR_SIGN_KINDS: readonly number[] = [
  0, 1, 3, 5, 6, 7, 16, 1111, 9734, 10000, 10002, 10003, 22242, 24133, 27235, 30008, 30009, 30023,
  30078,
];

export function hasRoutineSigning(consent: NostrConsentView): boolean {
  if (consent.all) return true;
  const kinds = new Set(consent.signKinds ?? []);
  return ROUTINE_NOSTR_SIGN_KINDS.every((kind) => kinds.has(kind));
}

/** A live temporary bucket, or undefined once expired or empty. */
function liveBucket<T extends { signKinds?: number[]; ops?: string[]; expiresAt: number }>(
  bucket: T | undefined,
  now: number,
): T | undefined {
  if (!bucket || bucket.expiresAt <= now) return undefined;
  if (!bucket.signKinds?.length && !bucket.ops?.length) return undefined;
  return bucket;
}

export function consentWithPatch(
  consent: NostrConsentView,
  patch: Partial<NostrConsentView>,
  now = Date.now(),
): NostrConsentView {
  const next: NostrConsentView = { ...consent, ...patch };
  if (!next.all) delete next.all;
  if (!next.signKinds?.length) delete next.signKinds;
  if (!next.nip04Encrypt) delete next.nip04Encrypt;
  if (!next.nip04Decrypt) delete next.nip04Decrypt;
  if (!next.nip44Encrypt) delete next.nip44Encrypt;
  if (!next.nip44Decrypt) delete next.nip44Decrypt;
  if (!next.blockedSignKinds?.length) delete next.blockedSignKinds;
  if (next.blockedOps && !Object.values(next.blockedOps).some(Boolean)) delete next.blockedOps;
  if (!liveBucket(next.temp, now)) delete next.temp;
  if (!liveBucket(next.tempBlocked, now)) delete next.tempBlocked;
  if (!next.routineSignKinds?.length) delete next.routineSignKinds;
  if (!next.schnorr) delete next.schnorr;
  return next;
}

/**
 * The consent after turning "Routine event signing" on or off. On adds the
 * routine kinds and records which ones were new; off removes only those, so
 * kinds granted some other way stay granted. Either way a legacy full-trust
 * grant is replaced by scoped permissions.
 */
export function routineSigningConsent(
  consent: NostrConsentView,
  enabled: boolean,
): NostrConsentView {
  const current = consent.signKinds ?? [];
  if (enabled) {
    const have = new Set(current);
    const added = ROUTINE_NOSTR_SIGN_KINDS.filter((kind) => !have.has(kind));
    return consentWithPatch(
      { ...consent, all: false },
      {
        signKinds: [...current, ...added].sort((a, b) => a - b),
        routineSignKinds: [...new Set([...(consent.routineSignKinds ?? []), ...added])].sort(
          (a, b) => a - b,
        ),
      },
    );
  }
  const added = new Set(consent.routineSignKinds ?? LEGACY_ROUTINE_NOSTR_SIGN_KINDS);
  return consentWithPatch(
    { ...consent, all: false },
    {
      signKinds: current.filter((kind) => !added.has(kind)),
      routineSignKinds: [],
    },
  );
}

/** The consent's temporary rejection ("reject for 1 hour"), while it lasts. */
export function activeTempBlock(
  consent: NostrConsentView,
  now = Date.now(),
): NostrConsentView["tempBlocked"] | undefined {
  return liveBucket(consent.tempBlocked, now);
}

/** Lift one temporary rejection (a sign kind or an encrypt/decrypt op). */
export function consentWithoutTempBlock(
  consent: NostrConsentView,
  entry: { kind: number } | { op: string },
  now = Date.now(),
): NostrConsentView {
  const bucket = activeTempBlock(consent, now);
  if (!bucket) return consentWithPatch(consent, { tempBlocked: undefined }, now);
  const tempBlocked = {
    ...bucket,
    signKinds:
      "kind" in entry ? (bucket.signKinds ?? []).filter((k) => k !== entry.kind) : bucket.signKinds,
    ops: "op" in entry ? (bucket.ops ?? []).filter((o) => o !== entry.op) : bucket.ops,
  };
  if (!tempBlocked.signKinds?.length) delete tempBlocked.signKinds;
  if (!tempBlocked.ops?.length) delete tempBlocked.ops;
  return consentWithPatch(consent, { tempBlocked }, now);
}
