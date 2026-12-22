/**
 * Persistent per-origin dApp permission store (chrome.storage.local, so
 * approvals survive extension reloads).
 *
 * Security stance: the default is NO standing allowance — every payment from
 * an origin without an explicit user-granted allowance still confirms.
 */
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { createSerialQueue } from "@/lib/runtime/serial-queue";
import {
  assertDappAuthorityCurrent,
  invalidateDappOriginAuthority,
  type DappAuthority,
} from "./dapp-authority";

const DAY_MS = 24 * 60 * 60 * 1000;
const BLOCKED_ATTEMPT_NOTICE_MS = 60 * 60 * 1000;

/**
 * Serializes read-modify-write cycles on the permission record.
 * `chrome.storage` get/set are async, so without this two concurrent dApp
 * requests from the same origin could both read the allowance, both pass the
 * budget check, and both spend — a TOCTOU double-spend that lets a malicious
 * dApp bypass the cap with parallel requests. Every mutator runs through here.
 */
const withLock = createSerialQueue();

/** Allowance key for sats-denominated Lightning spending budgets. */
export const BTC_ALLOWANCE_ASSET = "BTC";

/**
 * A rolling spending cap for one asset. `assetId` is "BTC" for sats-denominated
 * Lightning payments, or an RGB asset id for asset sends; `limit` and `spent`
 * share that unit.
 */
export interface SpendingAllowance {
  assetId: string;
  /** Stable across windows. May be absent on allowances stored by older releases. */
  allowanceId?: string;
  limit: number;
  spent: number;
  windowMs: number;
  windowStart: number;
}

/**
 * Standing "don't ask again" consent a user granted an origin for Nostr
 * operations. Absent ⇒ every Nostr request confirms (the safe default).
 * `all` short-circuits everything; otherwise consent is per-operation, and
 * signing is scoped to the specific event kinds the user approved (so a site
 * remembered for kind-1 notes still prompts for a kind-30023 long-form post).
 */
export interface NostrConsent {
  all?: boolean;
  signKinds?: number[];
  nip04Encrypt?: boolean;
  nip04Decrypt?: boolean;
  nip44Encrypt?: boolean;
  nip44Decrypt?: boolean;
  /** Auto-rejected without a prompt (Alby "Always reject" / nos2x reject-forever). */
  blockedSignKinds?: number[];
  blockedOps?: Partial<
    Record<"nip04Encrypt" | "nip04Decrypt" | "nip44Encrypt" | "nip44Decrypt", boolean>
  >;
  /** Temporary allows; lazily pruned once expired. Sign kinds and op names share one bucket/expiry. */
  temp?: { signKinds?: number[]; ops?: string[]; expiresAt: number };
  /**
   * Temporary denies — the deny-side mirror of `temp` ("reject for 1 hour").
   * Auto-rejected without a prompt until `expiresAt`, then lazily pruned so the
   * op reverts to its underlying posture (usually "ask"). Outranked only by the
   * permanent block lists.
   */
  tempBlocked?: { signKinds?: number[]; ops?: string[]; expiresAt: number };
  /**
   * The sign kinds the Settings "Routine event signing" switch added, so
   * turning it off removes those and keeps kinds granted some other way.
   */
  routineSignKinds?: number[];
  /**
   * The site may call `signSchnorr` / `hashAndSignSchnorr`. Off unless the
   * user turns it on for this site; each request still confirms.
   */
  schnorr?: boolean;
}

/** The four non-signing Nostr op names that carry per-op consent/blocks. */
const NOSTR_OP_NAMES = ["nip04Encrypt", "nip04Decrypt", "nip44Encrypt", "nip44Decrypt"] as const;

/**
 * What the store says about one origin+op:
 * - `allow` — skip the prompt and proceed (standing, `all`, or unexpired temp).
 * - `deny` — auto-reject without a prompt (the user chose "always reject").
 * - `ask` — no standing decision; show the confirmation prompt.
 */
export type NostrConsentDecision = "allow" | "deny" | "ask";

/** A Nostr operation that can carry standing per-origin consent. */
export type NostrConsentOp =
  | {
      type: "sign";
      kind: number;
    }
  | { type: "nip04Encrypt" }
  | { type: "nip04Decrypt" }
  | { type: "nip44Encrypt" }
  | { type: "nip44Decrypt" };

/**
 * Connect-time Nostr permission preset (Alby parity):
 * - `all` — legacy full-trust value. Still honoured for old installs but no
 *   longer offered in the UI.
 * - `reasonable` — pre-authorise a safe whitelist of common signing kinds;
 *   message encrypt/decrypt still prompts unless explicitly allowed.
 * - `paranoid` — grant nothing; every request prompts ("ask every time").
 *
 * A Nostr connect defaults to `reasonable`; `paranoid` must be picked.
 */
export type NostrConsentPreset = "all" | "reasonable" | "paranoid";

/**
 * Event kinds the "reasonable" preset pre-authorises for signing: relay
 * sign-in only. Notes, deletions, Nostr Connect and HTTP auth all prompt.
 * Message encryption/decryption is controlled separately.
 */
export const REASONABLE_NOSTR_SIGN_KINDS: readonly number[] = [22242];

/**
 * The 19-kind list "reasonable" granted up to 0.4.0-beta.1, which beta.1 also
 * auto-granted to sites connected only through WebLN/WebBTC. Kept so the v2
 * storage migration can recognise and drop it.
 */
const LEGACY_REASONABLE_NOSTR_SIGN_KINDS: readonly number[] = [
  0, 1, 3, 5, 6, 7, 16, 1111, 9734, 10000, 10002, 10003, 22242, 24133, 27235, 30008, 30009, 30023,
  30078,
];

export interface OriginPermission {
  origin: string;
  approvedAt: number;
  /** Distinguishes a bunker client that was revoked and later approved again. */
  nip46ApprovalId?: string;
  /** The signer identity a bunker client's remembered choices apply to. */
  nip46ConsentSignerPubkey?: string;
  /**
   * The NIP-07 identity (hex public key) `nostrConsent` was given for. Consent
   * recorded for another key is treated as absent. Unset until the first
   * Nostr request after the consent was recorded, which binds it.
   */
  nostrConsentPubkey?: string;
  nip46ConsentSessionId?: string;
  allowances?: Record<string, SpendingAllowance>;
  /**
   * Capabilities this origin was granted. Only the listed keys are allowed;
   * any other funds/sign request is rejected before reaching the adapter. A
   * missing list grants nothing (records from before 0.4.0-beta.2 are given an
   * explicit list by the v2 storage migration). Any capability other than
   * `nostr` marks a wallet connection, which node info and address reads
   * require; balances and payment history also need `readWallet`.
   */
  methods?: string[];
  /**
   * Standing Nostr "remember this" consent. Absent ⇒ every sign/encrypt/
   * decrypt confirms. Gated separately from `methods`: the `nostr` capability
   * lets a site *ask*; this records which asks it may skip.
   */
  nostrConsent?: NostrConsent;
}

/** Grantable capability keys for the per-origin method allowlist. */
export const GRANTABLE_CAPABILITIES = [
  "readWallet",
  "makeInvoice",
  "sendPayment",
  "signMessage",
  "signPsbt",
  "sendBitcoin",
  "issueAsset",
  "trade",
  "nostr",
] as const;
export type GrantableCapability = (typeof GRANTABLE_CAPABILITIES)[number];

type PermissionRecord = Record<string, OriginPermission>;
export interface BlockedWebAppAttempt {
  origin: string;
  lastAttemptAt: number;
  lastNotifiedAt?: number;
  type?: string;
}
type BlockedAttemptRecord = Record<string, BlockedWebAppAttempt>;

/** Granted by a Nostr-only connect: NIP-07 signing, no wallet access. */
export const NOSTR_ONLY_CAPABILITIES: readonly GrantableCapability[] = ["nostr"];

/**
 * Whether a capability list includes wallet access, i.e. came from a wallet
 * (WebLN/WebBTC/window.bitcoin) connect rather than a Nostr-only one.
 */
export function hasWalletCapability(methods: readonly string[] | undefined): boolean {
  return Array.isArray(methods) && methods.some((m) => m !== "nostr");
}

function sanitizeMethods(methods: readonly string[] | undefined): string[] | undefined {
  if (!Array.isArray(methods)) return undefined;
  const allowed = new Set<string>(GRANTABLE_CAPABILITIES);
  const filtered = [...new Set(methods.filter((m) => allowed.has(m)))];
  return filtered;
}

/** Dedupe + sort a sign-kind list, keeping only valid Nostr kinds (0..65535). */
function sanitizeSignKinds(kinds: unknown): number[] | undefined {
  if (!Array.isArray(kinds)) return undefined;
  return [
    ...new Set(
      kinds.filter((kind): kind is number => Number.isInteger(kind) && kind >= 0 && kind <= 65535),
    ),
  ].sort((a, b) => a - b);
}

/** One temporary bucket (allow or deny side) — `temp` / `tempBlocked` share this shape. */
type NostrTempBucket = NonNullable<NostrConsent["temp"]>;

/** Sanitize a temp/tempBlocked bucket; undefined when empty or malformed. */
function sanitizeTempBucket(bucket: NostrTempBucket | undefined): NostrTempBucket | undefined {
  if (
    !bucket ||
    typeof bucket !== "object" ||
    typeof bucket.expiresAt !== "number" ||
    !Number.isFinite(bucket.expiresAt)
  ) {
    return undefined;
  }
  const signKinds = sanitizeSignKinds(bucket.signKinds);
  const ops = Array.isArray(bucket.ops)
    ? [
        ...new Set(
          bucket.ops.filter((op): op is string =>
            (NOSTR_OP_NAMES as readonly string[]).includes(op),
          ),
        ),
      ]
    : undefined;
  if (!signKinds?.length && !ops?.length) return undefined;
  return {
    ...(signKinds?.length ? { signKinds } : {}),
    ...(ops?.length ? { ops } : {}),
    expiresAt: bucket.expiresAt,
  };
}

function sanitizeNostrConsent(consent: NostrConsent): NostrConsent {
  const sanitized: NostrConsent = {};
  if (consent.all === true) sanitized.all = true;
  const signKinds = sanitizeSignKinds(consent.signKinds);
  if (signKinds) sanitized.signKinds = signKinds;
  if (consent.nip04Encrypt === true) sanitized.nip04Encrypt = true;
  if (consent.nip04Decrypt === true) sanitized.nip04Decrypt = true;
  if (consent.nip44Encrypt === true) sanitized.nip44Encrypt = true;
  if (consent.nip44Decrypt === true) sanitized.nip44Decrypt = true;
  const blockedSignKinds = sanitizeSignKinds(consent.blockedSignKinds);
  if (blockedSignKinds) sanitized.blockedSignKinds = blockedSignKinds;
  if (consent.blockedOps && typeof consent.blockedOps === "object") {
    const blockedOps: NostrConsent["blockedOps"] = {};
    for (const op of NOSTR_OP_NAMES) {
      if (consent.blockedOps[op] === true) blockedOps[op] = true;
    }
    if (Object.keys(blockedOps).length > 0) sanitized.blockedOps = blockedOps;
  }
  const temp = sanitizeTempBucket(consent.temp);
  if (temp) sanitized.temp = temp;
  const tempBlocked = sanitizeTempBucket(consent.tempBlocked);
  if (tempBlocked) sanitized.tempBlocked = tempBlocked;
  const routineSignKinds = sanitizeSignKinds(consent.routineSignKinds);
  if (routineSignKinds?.length) sanitized.routineSignKinds = routineSignKinds;
  if (consent.schnorr === true) sanitized.schnorr = true;
  return sanitized;
}

async function readAll(): Promise<PermissionRecord> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.WEBAPP_PERMISSIONS);
  const value = stored[STORAGE_KEYS.WEBAPP_PERMISSIONS];
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as PermissionRecord;
}

async function writeAll(record: PermissionRecord): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.WEBAPP_PERMISSIONS]: record });
}

async function readBlocked(): Promise<string[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.WEBAPP_BLOCKED_ORIGINS);
  const value = stored[STORAGE_KEYS.WEBAPP_BLOCKED_ORIGINS];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

async function writeBlocked(origins: string[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.WEBAPP_BLOCKED_ORIGINS]: origins });
}

async function readBlockedAttempts(): Promise<BlockedAttemptRecord> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.WEBAPP_BLOCKED_ATTEMPTS);
  const value = stored[STORAGE_KEYS.WEBAPP_BLOCKED_ATTEMPTS];
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as BlockedAttemptRecord;
}

async function writeBlockedAttempts(record: BlockedAttemptRecord): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.WEBAPP_BLOCKED_ATTEMPTS]: record });
}

export async function getApprovedWebAppOrigins(): Promise<string[]> {
  return Object.keys(await readAll());
}

export async function isApprovedWebAppOrigin(origin: string): Promise<boolean> {
  const record = await readAll();
  return Object.prototype.hasOwnProperty.call(record, origin);
}

/**
 * Approve an origin with an explicit capability list. Omitting `methods`
 * ("full access") stores every grantable capability. `nostr` only lets a site
 * ask: Nostr consent is recorded separately, from the Nostr connect prompt.
 * Re-approving an existing origin replaces its list only when one is supplied.
 */
export function approveWebAppOrigin(origin: string, methods?: readonly string[]): Promise<void> {
  if (methods !== undefined) invalidateDappOriginAuthority(origin);
  return withLock(async () => {
    // Block-list takes precedence over any approve path that may reach here.
    if ((await readBlocked()).includes(origin)) return;
    const record = await readAll();
    const existing = record[origin];
    if (existing) {
      // Preserve allowances; refresh the method allowlist when one was supplied.
      if (methods !== undefined) existing.methods = sanitizeMethods(methods) ?? [];
      record[origin] = existing;
    } else {
      record[origin] = {
        origin,
        approvedAt: Date.now(),
        ...(origin.startsWith("nip46:") ? { nip46ApprovalId: crypto.randomUUID() } : {}),
        methods: sanitizeMethods(methods ?? GRANTABLE_CAPABILITIES) ?? [],
      };
    }
    await writeAll(record);
  });
}

export async function getOriginPermission(origin: string): Promise<OriginPermission | null> {
  const record = await readAll();
  return record[origin] ?? null;
}

/** Whether `origin` holds a wallet connection (any capability besides `nostr`). */
export async function isWalletConnectedOrigin(origin: string): Promise<boolean> {
  return hasWalletCapability((await readAll())[origin]?.methods);
}

/**
 * Whether `origin` may invoke a request mapped to `capability`: only when its
 * list includes it. A read-only request maps to no capability and is checked
 * by the caller.
 */
export async function isMethodAllowed(origin: string, capability: string): Promise<boolean> {
  const perm = (await readAll())[origin];
  return perm?.methods?.includes(capability) === true;
}

/** Serialize the final authority read with changes to grants and block state. */
export function hasDappAuthority(origin: string, capability: string): Promise<boolean> {
  return withLock(
    async () =>
      !(await readBlocked()).includes(origin) && (await isMethodAllowed(origin, capability)),
  );
}

/**
 * Replace an origin's method allowlist. `null` resets it to every grantable
 * capability. Used by the Connected Sites UI.
 */
export function setOriginMethods(origin: string, methods: readonly string[] | null): Promise<void> {
  invalidateDappOriginAuthority(origin);
  return withLock(async () => {
    const record = await readAll();
    const perm = record[origin];
    if (!perm) return;
    perm.methods = sanitizeMethods(methods ?? GRANTABLE_CAPABILITIES) ?? [];
    record[origin] = perm;
    await writeAll(record);
  });
}

export function revokeWebAppOrigin(origin: string): Promise<void> {
  invalidateDappOriginAuthority(origin);
  return withLock(async () => {
    const record = await readAll();
    if (!record[origin]) return;
    delete record[origin];
    await writeAll(record);
  });
}

// Standing Nostr consent ("don't ask again"). Lives on the per-origin record,
// so revoking or blocking an origin (which deletes the record) also drops it.

/** Is `op` on the consent's explicit block-list ("always reject")? */
function isBlockedByConsent(consent: NostrConsent, op: NostrConsentOp): boolean {
  if (op.type === "sign") return consent.blockedSignKinds?.includes(op.kind) === true;
  return consent.blockedOps?.[op.type] === true;
}

/** Does the (unexpired) temp/tempBlocked bucket cover `op`? Expiry is checked by the caller. */
function tempCovers(temp: NostrTempBucket, op: NostrConsentOp): boolean {
  if (op.type === "sign") return temp.signKinds?.includes(op.kind) === true;
  return temp.ops?.includes(op.type) === true;
}

/**
 * Strip `op` from one temporary bucket (`temp` or `tempBlocked`), dropping the
 * bucket entirely once it's emptied. Used when the opposite decision is
 * recorded — a deny strips the temp allow, an allow strips the temp deny.
 */
function stripFromTempBucket(
  consent: NostrConsent,
  key: "temp" | "tempBlocked",
  op: NostrConsentOp,
): void {
  const bucket = consent[key];
  if (!bucket) return;
  if (op.type === "sign") {
    if (bucket.signKinds) {
      bucket.signKinds = bucket.signKinds.filter((k) => k !== op.kind);
      if (bucket.signKinds.length === 0) delete bucket.signKinds;
    }
  } else if (bucket.ops) {
    bucket.ops = bucket.ops.filter((o) => o !== op.type);
    if (bucket.ops.length === 0) delete bucket.ops;
  }
  if (!bucket.signKinds?.length && !bucket.ops?.length) delete consent[key];
}

/** Does the permanent allow side (signKinds / per-op booleans) cover `op`? */
function standingAllows(consent: NostrConsent, op: NostrConsentOp): boolean {
  if (op.type === "sign") {
    return Array.isArray(consent.signKinds) && consent.signKinds.includes(op.kind);
  }
  return consent[op.type] === true;
}

/** Remove `op` from the consent's block-list (used when the user re-allows it). */
function unblockOp(consent: NostrConsent, op: NostrConsentOp): void {
  if (op.type === "sign") {
    if (!consent.blockedSignKinds) return;
    consent.blockedSignKinds = consent.blockedSignKinds.filter((k) => k !== op.kind);
    if (consent.blockedSignKinds.length === 0) delete consent.blockedSignKinds;
  } else if (consent.blockedOps) {
    delete consent.blockedOps[op.type];
    if (Object.keys(consent.blockedOps).length === 0) delete consent.blockedOps;
  }
}

/**
 * What the store says about `origin` performing `op`. Precedence:
 * blocked (deny) > unexpired tempBlocked (deny) > `all` (allow) >
 * unexpired temp (allow) > standing allow > "ask". A block deliberately
 * outranks `all`, so an "always reject" (and a live "reject for 1 hour")
 * survives a blanket trust. Expired `temp`/`tempBlocked` buckets are lazily
 * pruned here (write-back under the lock) so they never linger in storage.
 */
export async function getNostrConsentDecision(
  origin: string,
  op: NostrConsentOp,
  nip46SignerPubkey?: string,
  nip46SessionId?: string,
  nostrPubkey?: string,
): Promise<NostrConsentDecision> {
  const perm = (await readAll())[origin];
  if (
    (nip46SignerPubkey && perm?.nip46ConsentSignerPubkey !== nip46SignerPubkey) ||
    (nip46SessionId && perm?.nip46ConsentSessionId !== nip46SessionId)
  ) {
    return "ask";
  }
  // Consent given for another NIP-07 identity does not carry over to this one.
  if (nostrPubkey && perm?.nostrConsentPubkey && perm.nostrConsentPubkey !== nostrPubkey) {
    return "ask";
  }
  const consent = perm?.nostrConsent;
  if (!consent) return "ask";
  const now = Date.now();

  if (
    (consent.temp && consent.temp.expiresAt <= now) ||
    (consent.tempBlocked && consent.tempBlocked.expiresAt <= now)
  ) {
    // Lazy prune: re-read under the lock so we can't clobber a concurrent
    // mutation, and re-check expiry against the record we're about to write.
    await withLock(async () => {
      const record = await readAll();
      const live = record[origin]?.nostrConsent;
      if (!live) return;
      const t = Date.now();
      let changed = false;
      if (live.temp && live.temp.expiresAt <= t) {
        delete live.temp;
        changed = true;
      }
      if (live.tempBlocked && live.tempBlocked.expiresAt <= t) {
        delete live.tempBlocked;
        changed = true;
      }
      if (changed) await writeAll(record);
    });
  }

  if (isBlockedByConsent(consent, op)) return "deny";
  if (
    consent.tempBlocked &&
    consent.tempBlocked.expiresAt > now &&
    tempCovers(consent.tempBlocked, op)
  ) {
    return "deny";
  }
  if (consent.all) return "allow";
  if (consent.temp && consent.temp.expiresAt > now && tempCovers(consent.temp, op)) {
    return "allow";
  }
  if (standingAllows(consent, op)) return "allow";
  return "ask";
}

/**
 * Whether the user turned on `signSchnorr` / `hashAndSignSchnorr` for this
 * site. Off by default, including for sites with legacy full trust (`all`).
 */
export async function isNostrSchnorrEnabled(origin: string): Promise<boolean> {
  return (await readAll())[origin]?.nostrConsent?.schnorr === true;
}

/** Does `origin` hold standing consent for `op` (i.e. skip the confirm prompt)? */
export async function hasNostrConsent(origin: string, op: NostrConsentOp): Promise<boolean> {
  return (await getNostrConsentDecision(origin, op)) === "allow";
}

/**
 * Record a "remember this" decision for an origin.
 *
 * - Default (`action: "allow"`, no `ttlMs`): permanent allow. `scope: "all"`
 *   remembers every Nostr operation; `scope: "op"` remembers just this one
 *   (the specific event kind, for signing). Also lifts any block on the op —
 *   an explicit re-allow undoes an earlier "always reject".
 * - `action: "allow"` + `ttlMs`: temporary allow. Merged into the shared
 *   `temp` bucket; `expiresAt` extends to `max(existing unexpired, now+ttl)`.
 *   `scope: "all"` is not representable in `temp`, so a ttl grant always
 *   applies to just this op (never silently over-grants).
 * - `action: "deny"` (no `ttlMs`): "always reject" — the op is auto-denied
 *   without a prompt from now on. The op is removed from the allow side and
 *   from `temp`. `scope: "all"` deny is NOT supported (it throws): blanket
 *   rejection is what blocking the origin is for, and the popup only offers
 *   per-op deny.
 * - `action: "deny"` + `ttlMs`: temporary deny. Merged into the shared
 *   `tempBlocked` bucket (mirror of the temp allow: expiry extends to
 *   `max(existing unexpired, now+ttl)`), and the op is stripped from the temp
 *   allow bucket. It does NOT touch the permanent block lists — once expired
 *   the op reverts to its prior posture. An allow grant (permanent or ttl)
 *   lifts a live temp deny on the op.
 *
 * No-op if the origin isn't approved — we never create an approval as a side
 * effect of remembering.
 */
export function grantNostrConsent(
  origin: string,
  op: NostrConsentOp,
  scope: "op" | "all",
  opts?: {
    action?: "allow" | "deny";
    ttlMs?: number;
    authority?: DappAuthority;
    nip46SignerPubkey?: string;
    nip46SessionId?: string;
    /** The NIP-07 identity the decision is for; consent for another key is replaced. */
    nostrPubkey?: string;
    isCurrent?: () => boolean;
  },
): Promise<void> {
  return withLock(async () => {
    const action = opts?.action ?? "allow";
    if (action === "deny" && scope === "all") {
      throw new Error("scope 'all' deny not supported — block the origin instead");
    }
    const record = await readAll();
    assertDappAuthorityCurrent(opts?.authority);
    const perm = record[origin];
    if (!perm || (opts?.isCurrent && !opts.isCurrent())) return;
    if (
      opts?.nip46SignerPubkey &&
      (perm.nip46ConsentSignerPubkey !== opts.nip46SignerPubkey ||
        perm.nip46ConsentSessionId !== opts.nip46SessionId)
    ) {
      delete perm.nostrConsent;
      perm.nip46ConsentSignerPubkey = opts.nip46SignerPubkey;
      perm.nip46ConsentSessionId = opts.nip46SessionId;
    }
    if (opts?.nostrPubkey && perm.nostrConsentPubkey !== opts.nostrPubkey) {
      // Choices remembered for another identity start over for this one; an
      // unbound record (older release, or a fresh preset) is adopted as is.
      if (perm.nostrConsentPubkey) perm.nostrConsent = {};
      perm.nostrConsentPubkey = opts.nostrPubkey;
    }
    const consent: NostrConsent = perm.nostrConsent ?? {};
    const ttlMs =
      typeof opts?.ttlMs === "number" && Number.isFinite(opts.ttlMs) && opts.ttlMs > 0
        ? opts.ttlMs
        : undefined;

    if (action === "deny" && ttlMs !== undefined) {
      // Temporary deny: merge into the shared tempBlocked bucket (the deny-side
      // mirror of the temp allow — an already-expired bucket is discarded
      // rather than merged into) and strip the op from the temp allow bucket.
      // Deliberately does NOT touch the permanent block lists.
      const now = Date.now();
      const prior =
        consent.tempBlocked && consent.tempBlocked.expiresAt > now
          ? consent.tempBlocked
          : undefined;
      const signKinds = new Set(prior?.signKinds ?? []);
      const ops = new Set(prior?.ops ?? []);
      if (op.type === "sign") signKinds.add(op.kind);
      else ops.add(op.type);
      consent.tempBlocked = {
        ...(signKinds.size > 0 ? { signKinds: [...signKinds].sort((a, b) => a - b) } : {}),
        ...(ops.size > 0 ? { ops: [...ops] } : {}),
        expiresAt: Math.max(prior?.expiresAt ?? 0, now + ttlMs),
      };
      stripFromTempBucket(consent, "temp", op);
    } else if (action === "deny") {
      // Permanent deny: block the op and strip it from both allow sides
      // (permanent + temp).
      if (op.type === "sign") {
        const blocked = new Set(consent.blockedSignKinds ?? []);
        blocked.add(op.kind);
        consent.blockedSignKinds = [...blocked].sort((a, b) => a - b);
        if (consent.signKinds) {
          consent.signKinds = consent.signKinds.filter((k) => k !== op.kind);
          if (consent.signKinds.length === 0) delete consent.signKinds;
        }
      } else {
        consent.blockedOps = { ...consent.blockedOps, [op.type]: true };
        delete consent[op.type];
      }
      stripFromTempBucket(consent, "temp", op);
    } else if (ttlMs !== undefined) {
      // Temporary allow: merge into the shared bucket. An already-expired
      // bucket is discarded rather than merged into (its contents are dead).
      const now = Date.now();
      const prior = consent.temp && consent.temp.expiresAt > now ? consent.temp : undefined;
      const signKinds = new Set(prior?.signKinds ?? []);
      const ops = new Set(prior?.ops ?? []);
      if (op.type === "sign") signKinds.add(op.kind);
      else ops.add(op.type);
      consent.temp = {
        ...(signKinds.size > 0 ? { signKinds: [...signKinds].sort((a, b) => a - b) } : {}),
        ...(ops.size > 0 ? { ops: [...ops] } : {}),
        expiresAt: Math.max(prior?.expiresAt ?? 0, now + ttlMs),
      };
      unblockOp(consent, op);
      stripFromTempBucket(consent, "tempBlocked", op);
    } else {
      // Permanent allow (the original behaviour), plus lifting any block —
      // permanent or temporary — on this specific op. Blocks on OTHER ops
      // survive a scope-"all" grant — blocked outranks `all` by design.
      if (scope === "all") {
        consent.all = true;
      } else if (op.type === "sign") {
        const kinds = new Set(consent.signKinds ?? []);
        kinds.add(op.kind);
        consent.signKinds = [...kinds].sort((a, b) => a - b);
      } else {
        consent[op.type] = true;
      }
      unblockOp(consent, op);
      stripFromTempBucket(consent, "tempBlocked", op);
    }

    perm.nostrConsent = consent;
    record[origin] = perm;
    await writeAll(record);
  });
}

/** Clear all standing Nostr consent for an origin (keeps the approval itself). */
export function clearNostrConsent(origin: string): Promise<void> {
  invalidateDappOriginAuthority(origin);
  return withLock(async () => {
    const record = await readAll();
    const perm = record[origin];
    if (!perm?.nostrConsent) return;
    delete perm.nostrConsent;
    delete perm.nostrConsentPubkey;
    record[origin] = perm;
    await writeAll(record);
  });
}

/** Replace an origin's granular standing Nostr consent. */
export function setNostrConsent(origin: string, consent: NostrConsent): Promise<void> {
  invalidateDappOriginAuthority(origin);
  return withLock(async () => {
    const record = await readAll();
    const perm = record[origin];
    if (!perm) return;
    perm.nostrConsent = sanitizeNostrConsent(consent);
    record[origin] = perm;
    await writeAll(record);
  });
}

/**
 * The standing consent the explicit "reasonable" preset grants: relay sign-in
 * only. Message encrypt/decrypt remains separate because decrypting can expose
 * private messages to the site.
 */
function reasonableNostrConsent(): NostrConsent {
  return { signKinds: [...REASONABLE_NOSTR_SIGN_KINDS] };
}

/**
 * Apply a connect-time Nostr permission preset to an origin's standing
 * consent, replacing whatever was there. No-op if the origin isn't approved —
 * presets never create an approval as a side effect.
 *
 * `paranoid` records an explicit empty marker (`{}`) rather than deleting the
 * field, so an origin that deliberately chose "ask every time" (`{}`) stays
 * distinguishable from one that was never configured (`undefined`) — only the
 * latter gets the Nostr connect prompt on its first Nostr call.
 */
export function setNostrConsentPreset(
  origin: string,
  preset: NostrConsentPreset,
  nostrPubkey?: string,
): Promise<void> {
  invalidateDappOriginAuthority(origin);
  return withLock(async () => {
    const record = await readAll();
    const perm = record[origin];
    if (!perm) return;
    // Bound to the identity in use now; while locked, to the identity in use
    // at the site's next Nostr request (an identity change settles it first).
    if (nostrPubkey) perm.nostrConsentPubkey = nostrPubkey;
    else delete perm.nostrConsentPubkey;
    if (preset === "paranoid") {
      perm.nostrConsent = {};
    } else if (preset === "all") {
      perm.nostrConsent = { all: true };
    } else {
      perm.nostrConsent = reasonableNostrConsent();
    }
    record[origin] = perm;
    await writeAll(record);
  });
}

/**
 * Bind an origin's standing Nostr consent to the identity now in use, when it
 * is not bound to one yet (consent from an older release, or a preset chosen
 * while the wallet was locked). A consent already bound to another identity is
 * left alone: getNostrConsentDecision treats it as absent. Unbound consent
 * never outlives an identity change (settleUnboundNostrConsents), so the
 * identity adopting it here is the one it was given under.
 */
export function bindNostrConsentPubkey(origin: string, nostrPubkey: string): Promise<void> {
  return withLock(async () => {
    const record = await readAll();
    const perm = record[origin];
    if (!perm || perm.nostrConsentPubkey) return;
    perm.nostrConsentPubkey = nostrPubkey;
    record[origin] = perm;
    await writeAll(record);
  });
}

/**
 * Before the active Nostr identity changes: bind every unbound standing
 * consent to the identity it was given under, so the next identity cannot
 * adopt it. With no previous identity (the account was removed) the unbound
 * consent drops to "ask every time".
 */
export function settleUnboundNostrConsents(previousPubkey: string | null): Promise<void> {
  return withLock(async () => {
    const record = await readAll();
    let changed = false;
    for (const perm of Object.values(record)) {
      if (!perm || perm.nostrConsent === undefined || perm.nostrConsentPubkey) continue;
      if (previousPubkey) perm.nostrConsentPubkey = previousPubkey;
      else perm.nostrConsent = {};
      changed = true;
    }
    if (changed) await writeAll(record);
  });
}

/**
 * Whether an approved origin has a Nostr posture on record — i.e. it went
 * through the Nostr connect prompt (the explicit `{}` "ask every time" marker
 * counts). Read-only: a WebLN/WebBTC-only origin answers false and must be
 * prompted before any Nostr call.
 */
export async function hasNostrPosture(origin: string): Promise<boolean> {
  return (await readAll())[origin]?.nostrConsent !== undefined;
}

// Block-list: a blocked origin is rejected at the top of the dApp request
// handler before any other processing.

export async function getBlockedWebAppOrigins(): Promise<string[]> {
  return readBlocked();
}

export async function getBlockedWebAppAttempts(): Promise<BlockedAttemptRecord> {
  return readBlockedAttempts();
}

export async function isBlockedWebAppOrigin(origin: string): Promise<boolean> {
  return (await readBlocked()).includes(origin);
}

export function recordBlockedWebAppAttempt(
  origin: string,
  type?: string,
): Promise<{ shouldNotify: boolean; attempt: BlockedWebAppAttempt }> {
  return withLock(async () => {
    const record = await readBlockedAttempts();
    const now = Date.now();
    const prior = record[origin];
    const shouldNotify =
      !prior?.lastNotifiedAt || now - prior.lastNotifiedAt >= BLOCKED_ATTEMPT_NOTICE_MS;
    const attempt: BlockedWebAppAttempt = {
      origin,
      lastAttemptAt: now,
      ...(shouldNotify ? { lastNotifiedAt: now } : { lastNotifiedAt: prior?.lastNotifiedAt }),
      ...(type ? { type } : prior?.type ? { type: prior.type } : {}),
    };
    record[origin] = attempt;
    await writeBlockedAttempts(record);
    return { shouldNotify, attempt };
  });
}

/**
 * Block an origin: add it to the block-list and revoke any approval /
 * permissions it currently holds. Both mutations happen under one lock so a
 * blocked origin can't retain a live permission record.
 */
export function blockWebAppOrigin(origin: string): Promise<void> {
  invalidateDappOriginAuthority(origin);
  return withLock(async () => {
    const blocked = await readBlocked();
    if (!blocked.includes(origin)) {
      await writeBlocked([...blocked, origin]);
    }
    const record = await readAll();
    if (record[origin]) {
      delete record[origin];
      await writeAll(record);
    }
  });
}

/** Remove an origin from the block-list. Does not re-grant any approval. */
export function unblockWebAppOrigin(origin: string): Promise<void> {
  return withLock(async () => {
    const blocked = await readBlocked();
    if (!blocked.includes(origin)) return;
    await writeBlocked(blocked.filter((o) => o !== origin));
  });
}

/**
 * Grant (or replace) a spending allowance for an origin+asset. Approves the
 * origin as a side effect. `limit <= 0` removes the allowance.
 */
export function setSpendingAllowance(
  origin: string,
  assetId: string,
  limit: number,
  windowMs: number = DAY_MS,
): Promise<void> {
  invalidateDappOriginAuthority(origin);
  return withLock(async () => {
    const record = await readAll();
    const perm: OriginPermission = record[origin] ?? { origin, approvedAt: Date.now() };
    const allowances = perm.allowances ?? {};

    if (limit <= 0) {
      delete allowances[assetId];
    } else {
      allowances[assetId] = {
        assetId,
        allowanceId: crypto.randomUUID(),
        limit,
        spent: 0,
        windowMs,
        windowStart: Date.now(),
      };
    }

    perm.allowances = allowances;
    record[origin] = perm;
    await writeAll(record);
  });
}

function rolledOver(allowance: SpendingAllowance, now: number): SpendingAllowance {
  if (now - allowance.windowStart >= allowance.windowMs) {
    return { ...allowance, spent: 0, windowStart: now };
  }
  return allowance;
}

export interface AllowanceCheck {
  withinBudget: boolean;
  remaining: number;
  hasAllowance: boolean;
}

/**
 * Read-only query — does NOT mutate storage and is NOT race-safe against a
 * concurrent spend. Use `reserveSpend` on the spend path; it checks and
 * deducts atomically. `withinBudget` is false when no allowance is configured.
 */
export async function checkAllowance(
  origin: string,
  assetId: string,
  amount: number,
): Promise<AllowanceCheck> {
  const record = await readAll();
  const allowance = record[origin]?.allowances?.[assetId];
  if (!allowance) {
    return { withinBudget: false, remaining: 0, hasAllowance: false };
  }

  const now = Date.now();
  const current = rolledOver(allowance, now);
  const remaining = current.limit - current.spent;
  const safeAmount = Number.isFinite(amount) && amount > 0 ? amount : Infinity;

  return {
    withinBudget: safeAmount <= remaining,
    remaining: Math.max(0, remaining - (safeAmount === Infinity ? 0 : safeAmount)),
    hasAllowance: true,
  };
}

/** Record a spend; no-op if the origin has no allowance. Rolls the window first. */
export function recordSpend(origin: string, assetId: string, amount: number): Promise<void> {
  return withLock(async () => {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const record = await readAll();
    const perm = record[origin];
    const allowance = perm?.allowances?.[assetId];
    if (!perm || !allowance) return;

    const updated = rolledOver(allowance, Date.now());
    updated.spent += amount;
    perm.allowances![assetId] = updated;
    await writeAll(record);
  });
}

export type AllowanceWindow = Pick<SpendingAllowance, "allowanceId" | "windowStart">;

/** An approved reservation carries the exact allowance and window it charged. */
export type SpendReservation =
  | (AllowanceWindow & {
      reserved: true;
      hasAllowance: true;
      remaining: number;
      feeCapSats?: number;
    })
  | { reserved: false; hasAllowance: boolean; remaining: number; feeCapSats?: undefined };

/**
 * Atomic check-and-deduct under `withLock`. Closes the TOCTOU double-spend
 * window that a separate check-then-record pair opens for parallel dApp
 * requests. `reserved: false` ⇒ the caller must fall back to a confirmation
 * prompt (no allowance, over budget, or a non-positive/non-finite amount).
 */
export function reserveSpend(
  origin: string,
  assetId: string,
  amount: number,
  maxFeeSats?: number,
): Promise<SpendReservation> {
  return withLock(async () => {
    if (maxFeeSats !== undefined && (!Number.isSafeInteger(maxFeeSats) || maxFeeSats < 0)) {
      throw new Error("The fee cap must be a non-negative safe integer");
    }
    const record = await readAll();
    const perm = record[origin];
    const allowance = perm?.allowances?.[assetId];
    if (!perm || !allowance) {
      return { reserved: false, hasAllowance: false, remaining: 0 };
    }

    const current = rolledOver(allowance, Date.now());
    const remaining = Math.max(0, current.limit - current.spent);
    const safeAmount = Number.isFinite(amount) && amount > 0 ? amount : Infinity;

    const feeCapSats = maxFeeSats;
    const reservedAmount = safeAmount + (feeCapSats ?? 0);
    if (reservedAmount > remaining) {
      // Persist the rolled-over window (if any) so later reads stay accurate.
      perm.allowances![assetId] = current;
      await writeAll(record);
      return { reserved: false, hasAllowance: true, remaining };
    }

    current.spent += reservedAmount;
    perm.allowances![assetId] = current;
    await writeAll(record);
    return {
      reserved: true,
      hasAllowance: true,
      remaining: remaining - reservedAmount,
      allowanceId: current.allowanceId,
      windowStart: current.windowStart,
      ...(feeCapSats === undefined ? {} : { feeCapSats }),
    };
  });
}

/** Return a reserved amount to the budget after a payment failure. Clamped at zero. */
export function releaseSpend(
  origin: string,
  assetId: string,
  amount: number,
  window: AllowanceWindow,
): Promise<boolean> {
  if (!Number.isFinite(amount) || amount <= 0) return Promise.resolve(false);
  return adjustSpend(origin, assetId, -amount, window);
}

/** Reconcile the reserved fee with the settled fee in its original window. */
export function adjustSpend(
  origin: string,
  assetId: string,
  change: number,
  window: AllowanceWindow,
): Promise<boolean> {
  return withLock(async () => {
    if (!Number.isFinite(change) || change === 0) return false;
    const record = await readAll();
    const allowance = record[origin]?.allowances?.[assetId];
    if (
      !allowance ||
      allowance.allowanceId !== window.allowanceId ||
      allowance.windowStart !== window.windowStart ||
      rolledOver(allowance, Date.now()) !== allowance
    ) {
      return false;
    }
    allowance.spent = Math.max(0, allowance.spent + change);
    await writeAll(record);
    return true;
  });
}

function sameKinds(a: readonly number[] | undefined, b: readonly number[]): boolean {
  if (!a || a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((k) => set.has(k));
}

/**
 * Storage v7: balances and payment history now need `readWallet`. Grant it to
 * every wallet-connected origin and NWC scope (any capability besides
 * `nostr`), so existing connections keep the reads they had. Idempotent.
 */
export function migrateGrantWalletReads(): Promise<void> {
  return withLock(async () => {
    const record = await readAll();
    let changed = false;
    for (const perm of Object.values(record)) {
      if (!perm || !Array.isArray(perm.methods)) continue;
      if (hasWalletCapability(perm.methods) && !perm.methods.includes("readWallet")) {
        perm.methods = ["readWallet", ...perm.methods];
        changed = true;
      }
    }
    if (changed) await writeAll(record);
  });
}

/**
 * Storage v2: give every origin an explicit capability list, and drop the
 * 19-kind Nostr consent beta.1 granted (silently, for WebLN/WebBTC sites).
 * Those origins have no Nostr posture afterwards, so their next Nostr call
 * asks again under the new preset.
 */
export function migratePermissionsToExplicitGrants(): Promise<void> {
  return withLock(async () => {
    const record = await readAll();
    for (const perm of Object.values(record)) {
      const consent = perm.nostrConsent;
      if (consent && sameKinds(consent.signKinds, LEGACY_REASONABLE_NOSTR_SIGN_KINDS)) {
        delete consent.signKinds;
        const rest = Object.keys(consent).filter(
          (k) => (consent as Record<string, unknown>)[k] !== undefined,
        );
        if (rest.length === 0) delete perm.nostrConsent;
      }
      if (!Array.isArray(perm.methods)) perm.methods = [...GRANTABLE_CAPABILITIES];
    }
    await writeAll(record);
  });
}
