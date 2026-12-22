import { signingEvent } from "@/protocols/nostr/signing-event";
import type { DappQueueLocation } from "@/lib/runtime/dapp-request-queue";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  resolveActiveNostrKeys,
  resolveSchnorrDigest,
  signSchnorrDigest,
  DEFAULT_NOSTR_RELAYS,
} from "@/protocols/nostr/nostr";
import {
  isFreshHttpAuthTimestamp,
  NOSTR_HTTP_AUTH_KIND,
  readHttpAuthTags,
} from "@/protocols/nostr/http-auth";
import { recordSignedZapRequest, validateZapRequestDraft } from "@/protocols/nostr/zap-context";
import { recordNostrDappActivity } from "@/protocols/nostr/dapp-activity";
import { getNostrIdentitySecret, isNostrIdentityRemovedInSession } from "./session";
import {
  bindNostrConsentPubkey,
  getNostrConsentDecision,
  grantNostrConsent,
  isNostrSchnorrEnabled,
  type NostrConsentOp,
} from "./permission-store";
// showUserConfirmation: a window closed without an answer throws POPUP_CLOSED instead of reading as a denial.
import {
  showDappConfirmation,
  showDappConfirmationDetailed,
  type ConfirmationRequest,
} from "./confirmations";
import type { DappAuthority, RunWithDappAuthority } from "./dapp-authority";
import { popupClosedError, ProviderRequestError } from "./provider-errors";
import { hexToBytes, bytesToHex } from "@noble/hashes/utils.js";
import { finalizeEvent } from "nostr-tools/pure";
import { encrypt as nip04Encrypt, decrypt as nip04Decrypt } from "nostr-tools/nip04";
import {
  getConversationKey,
  encrypt as nip44Encrypt,
  decrypt as nip44Decrypt,
} from "nostr-tools/nip44";

/**
 * Confirm a Nostr operation, honouring standing "remember this site" consent.
 * Returns true if the op may proceed. When the popup comes back with a
 * `remember` flag we persist the decision — an allow so the next identical
 * request skips the prompt, or a deny ("always reject", Alby/nos2x parity) so
 * it is auto-rejected without one. `rememberTtlMs` makes either decision
 * expire: a temporary allow on approve, a temporary block on deny. This is
 * what turns the extension from "popup per event" into a usable NIP-07
 * signer. The default stays prompt-every-time: nothing is remembered unless
 * the user opts in.
 */
async function confirmNostrOp(
  origin: string,
  op: NostrConsentOp,
  confirmationData: ConfirmationRequest,
  authority: DappAuthority,
  runWithAuthority: RunWithDappAuthority,
  nostrPubkey: string,
): Promise<boolean> {
  // Auto-allow only when the origin holds *standing* consent for this exact op.
  // For nip04/nip44 decrypt this is what stops DM clients firing one popup per
  // unread message — but it is gated on the user having opted in (the
  // "reasonable"/"all" connect presets, or a per-op "remember"). It must NOT be
  // an unconditional bypass: decrypt runs the user's identity key against
  // attacker-supplied ciphertext, so a blanket allow turns any nostr-capable
  // site into a decryption oracle over the user's DMs. Under the default
  // "paranoid" posture (no standing consent) every decrypt still prompts.
  const requiresReview = op.type === "sign" && op.kind === NOSTR_HTTP_AUTH_KIND;
  // Remembered choices belong to the identity they were made for.
  await bindNostrConsentPubkey(origin, nostrPubkey);
  const decision = await getNostrConsentDecision(origin, op, undefined, undefined, nostrPubkey);
  if (decision === "allow" && !requiresReview) return true;
  // The user chose "always reject" for this op: auto-deny, no prompt.
  if (decision === "deny") return false;
  const { approved, data, closed } = await runWithAuthority(() =>
    showDappConfirmationDetailed(confirmationData, origin, authority),
  );
  if (closed) throw popupClosedError();
  if (data?.remember === true && !requiresReview) {
    // Scope-"all" deny is unsupported at the store level (blocking the origin
    // is the blanket-rejection tool), so a remembered denial is always per-op.
    const scope = approved && data.rememberScope === "all" ? "all" : "op";
    // The TTL applies to denials too — "deny for 1 hour" writes an expiring
    // tempBlocked entry instead of a permanent block.
    await runWithAuthority(() =>
      grantNostrConsent(origin, op, scope, {
        action: approved ? "allow" : "deny",
        ttlMs: typeof data.rememberTtlMs === "number" ? data.rememberTtlMs : undefined,
        authority,
        nostrPubkey,
      }),
    );
  }
  return approved;
}

/**
 * Hex public key of the Nostr identity in use, or undefined when locked,
 * removed, or not derivable (unbound consent then falls back to asking).
 */
export function activeNostrPubkey(mnemonic: string | null): string | undefined {
  if (!mnemonic || isNostrIdentityRemovedInSession()) return undefined;
  try {
    return resolveActiveNostrKeys({ mnemonic, importedIdentitySecret: getNostrIdentitySecret() })
      .publicKey;
  } catch {
    return undefined;
  }
}

/** The user removed their Nostr account; nothing signs until one is added again. */
export function nostrAccountRemovedError(): ProviderRequestError {
  return new ProviderRequestError(
    "No Nostr account is set up in this wallet.",
    "NOSTR_ACCOUNT_REMOVED",
  );
}

/** Called after the dispatcher has validated params, authorized the origin and unlocked. */
export async function handleNostrRequest({
  type,
  params,
  origin,
  domain,
  getWalletMnemonic,
  authority,
  runWithAuthority,
  dappQueue,
}: {
  type: string;
  params: Record<string, unknown>;
  origin: string;
  domain?: string;
  getWalletMnemonic: () => string | null;
  authority: DappAuthority;
  runWithAuthority: RunWithDappAuthority;
  dappQueue?: DappQueueLocation;
}): Promise<unknown> {
  // Active Nostr identity: an imported nsec when the user set one,
  // otherwise NIP-06 derived from the mnemonic (or, for legacy nsec-rooted
  // wallets, the nsec itself). Funds keys never flow through here.
  // Resolved lazily *after* user confirmation so locking the wallet while a
  // popup is open prevents signing/decryption with pre-captured key material.
  const resolveUnlockedNostrKeys = () => {
    const mnemonic = getWalletMnemonic();
    if (!mnemonic) throw new Error("Wallet is locked");
    if (isNostrIdentityRemovedInSession()) throw nostrAccountRemovedError();
    return resolveActiveNostrKeys({
      mnemonic,
      importedIdentitySecret: getNostrIdentitySecret(),
    });
  };

  switch (type) {
    case "NOSTR_GET_PUBLIC_KEY":
      return { pubkey: resolveUnlockedNostrKeys().publicKey };

    case "NOSTR_GET_RELAYS": {
      // NIP-07: return the user's configured relays (or canonical defaults)
      // as a { url: { read, write } } map. Returning {} silently breaks any
      // client that relies on getRelays() to know where to publish.
      const stored = await chrome.storage.local.get(STORAGE_KEYS.NOSTR_RELAYS);
      const list = stored[STORAGE_KEYS.NOSTR_RELAYS];
      const relayUrls =
        Array.isArray(list) && list.length > 0 ? (list as string[]) : DEFAULT_NOSTR_RELAYS;
      const relays: Record<string, { read: boolean; write: boolean }> = {};
      for (const url of relayUrls) {
        if (typeof url === "string" && url) relays[url] = { read: true, write: true };
      }
      return { relays };
    }

    case "NOSTR_SIGN_EVENT": {
      const event = signingEvent(params.event);
      const tags = event.tags;
      const signer = resolveUnlockedNostrKeys().publicKey;
      const httpAuth = event.kind === NOSTR_HTTP_AUTH_KIND ? readHttpAuthTags(tags) : null;
      if (event.kind === NOSTR_HTTP_AUTH_KIND && !httpAuth) {
        throw new ProviderRequestError(
          "HTTP authorization needs one valid URL and method.",
          "INVALID_PARAMS",
        );
      }
      const assertFreshHttpAuth = () => {
        if (httpAuth && !isFreshHttpAuthTimestamp(event.created_at)) {
          throw new ProviderRequestError(
            "HTTP authorization timestamp has expired.",
            "INVALID_PARAMS",
          );
        }
      };
      assertFreshHttpAuth();
      // NIP-57 zap request (kind 9734): the sats figure lives in the
      // `amount` tag (millisats) and the recipient in the `p` tag — surface
      // both so the user sees what they're zapping instead of an opaque
      // event. The `amount` tag is optional; omit when absent/invalid.
      let zapAmountSats: number | undefined;
      let zapRecipient: string | undefined;
      let zapRelays: string[] | undefined;
      let zapLnurl: string | undefined;
      let zapTargetEvent: string | undefined;
      let zapTargetKind: string | undefined;
      let zapWarnings: string[] | undefined;
      if (event.kind === 9734) {
        const zap = validateZapRequestDraft({
          kind: event.kind,
          content: event.content,
          tags,
          pubkey: event.pubkey,
        });
        if (zap?.errors.length) {
          throw new Error(`Invalid NIP-57 zap request: ${zap.errors.join("; ")}`);
        }
        zapAmountSats = zap?.summary.amountSats;
        zapRecipient = zap?.summary.recipient;
        zapRelays = zap?.summary.relays;
        zapLnurl = zap?.summary.lnurl;
        zapTargetEvent = zap?.summary.eventId || zap?.summary.addressableCoordinate;
        zapTargetKind = zap?.summary.targetKind;
        zapWarnings = zap?.warnings;
      }
      const followCount =
        event.kind === 3 ? tags.filter((tag) => Array.isArray(tag) && tag[0] === "p").length : 0;
      const confirmed = await confirmNostrOp(
        origin,
        { type: "sign", kind: event.kind },
        {
          type: "NOSTR_SIGN_EVENT",
          domain: domain || "Unknown Origin",
          params: {
            kind: event.kind,
            content: typeof event.content === "string" ? event.content : "",
            tagsCount: tags.length,
            tags,
            eventCreatedAt: event.created_at,
            eventSigner: signer,
            ...(event.kind === 3 ? { followCount } : {}),
            ...(httpAuth ? { httpAuth, requireNostrReview: true } : {}),
            ...(dappQueue ? { dappQueue } : {}),
            ...(zapAmountSats !== undefined ? { zapAmountSats } : {}),
            ...(zapRecipient ? { zapRecipient } : {}),
            ...(zapRelays ? { zapRelays } : {}),
            ...(zapLnurl ? { zapLnurl } : {}),
            ...(zapTargetEvent ? { zapTargetEvent } : {}),
            ...(zapTargetKind ? { zapTargetKind } : {}),
            ...(zapWarnings?.length ? { zapWarnings } : {}),
          },
        },
        authority,
        runWithAuthority,
        signer,
      );
      if (!confirmed) throw new Error("Event signing cancelled by user");
      const signed = await runWithAuthority(() => {
        assertFreshHttpAuth();
        const keys = resolveUnlockedNostrKeys();
        if (keys.publicKey !== signer) throw new Error("Nostr signer changed");
        return finalizeEvent(
          {
            kind: event.kind,
            content: event.content,
            tags: event.tags,
            created_at: event.created_at,
          },
          hexToBytes(keys.privateKey),
        );
      });
      if (event.kind === 9734) {
        const zap = await recordSignedZapRequest(origin, signed);
        if (zap) {
          await recordNostrDappActivity({
            type: "zap_request_signed",
            origin,
            amountMsat: zap.amountMsat,
            amountSats: zap.amountSats,
            zap: {
              requestId: zap.id,
              senderPubkey: zap.pubkey,
              recipient: zap.recipient,
              relays: zap.relays,
              eventId: zap.eventId,
              addressableCoordinate: zap.addressableCoordinate,
              contentPreview: zap.contentPreview,
            },
          });
        }
      }
      return await runWithAuthority(() => ({ event: signed }));
    }

    case "NOSTR_SIGN_SCHNORR": {
      // Two entry points (NIP-07 / Alby): `signSchnorr(sigHash)` passes a
      // pre-hashed 32-byte digest; `hashAndSignSchnorr(message)` passes
      // plaintext we SHA-256. Either way we Schnorr-sign 32 bytes with the
      // identity key — raw blind signing, so it always confirms. These methods
      // are off unless the user turned them on for this site; Nostr events
      // go through signEvent and its per-kind rules.
      if (!(await isNostrSchnorrEnabled(origin))) {
        throw new ProviderRequestError(
          "signSchnorr is turned off for this site. Turn on raw Schnorr signatures for it under Settings → Connected Apps.",
          "METHOD_NOT_SUPPORTED",
        );
      }
      const sigHashHex = typeof params.sigHash === "string" ? params.sigHash : undefined;
      const message = typeof params.message === "string" ? params.message : undefined;
      const digest = resolveSchnorrDigest({ sigHash: sigHashHex, message });
      const confirmed = await runWithAuthority(() =>
        showDappConfirmation(
          {
            type: "NOSTR_SIGN_SCHNORR",
            domain: domain || "Unknown Origin",
            params: {
              sigHash: bytesToHex(digest),
              message: message ?? "",
              prehashed: Boolean(sigHashHex),
              dappQueue,
            },
          },
          origin,
          authority,
        ),
      );
      if (!confirmed) throw new Error("Schnorr signing cancelled by user");
      const signature = await runWithAuthority(() => {
        const keys = resolveUnlockedNostrKeys();
        return signSchnorrDigest(digest, keys.privateKey);
      });
      return await runWithAuthority(() => ({ signature }));
    }

    case "NOSTR_NIP04_ENCRYPT": {
      const peerPubkey = params.pubkey as string;
      const plaintext = params.plaintext as string;
      const confirmed = await confirmNostrOp(
        origin,
        { type: "nip04Encrypt" },
        {
          type: "NOSTR_NIP04_ENCRYPT",
          domain: domain || "Unknown Origin",
          params: { peer: peerPubkey, preview: plaintext.slice(0, 80), dappQueue },
        },
        authority,
        runWithAuthority,
        resolveUnlockedNostrKeys().publicKey,
      );
      if (!confirmed) throw new Error("Encryption cancelled by user");
      const ciphertext = await runWithAuthority(() => {
        const keys = resolveUnlockedNostrKeys();
        return nip04Encrypt(keys.privateKey, peerPubkey, plaintext);
      });
      return await runWithAuthority(() => ({ ciphertext }));
    }

    case "NOSTR_NIP04_DECRYPT": {
      const peerPubkey = params.pubkey as string;
      const ciphertext = params.ciphertext as string;
      const confirmed = await confirmNostrOp(
        origin,
        { type: "nip04Decrypt" },
        {
          type: "NOSTR_NIP04_DECRYPT",
          domain: domain || "Unknown Origin",
          params: { peer: peerPubkey, dappQueue },
        },
        authority,
        runWithAuthority,
        resolveUnlockedNostrKeys().publicKey,
      );
      if (!confirmed) throw new Error("Decryption cancelled by user");
      const plaintext = await runWithAuthority(() => {
        const keys = resolveUnlockedNostrKeys();
        return nip04Decrypt(keys.privateKey, peerPubkey, ciphertext);
      });
      return await runWithAuthority(() => ({ plaintext }));
    }

    case "NOSTR_NIP44_ENCRYPT": {
      const peerPubkey = params.pubkey as string;
      const plaintext = params.plaintext as string;
      const confirmed = await confirmNostrOp(
        origin,
        { type: "nip44Encrypt" },
        {
          type: "NOSTR_NIP44_ENCRYPT",
          domain: domain || "Unknown Origin",
          params: { peer: peerPubkey, preview: plaintext.slice(0, 80), dappQueue },
        },
        authority,
        runWithAuthority,
        resolveUnlockedNostrKeys().publicKey,
      );
      if (!confirmed) throw new Error("Encryption cancelled by user");
      return await runWithAuthority(() => {
        const keys = resolveUnlockedNostrKeys();
        const convKey = getConversationKey(hexToBytes(keys.privateKey), peerPubkey);
        return { ciphertext: nip44Encrypt(plaintext, convKey) };
      });
    }

    case "NOSTR_NIP44_DECRYPT": {
      const peerPubkey = params.pubkey as string;
      const ciphertext = params.ciphertext as string;
      const confirmed = await confirmNostrOp(
        origin,
        { type: "nip44Decrypt" },
        {
          type: "NOSTR_NIP44_DECRYPT",
          domain: domain || "Unknown Origin",
          params: { peer: peerPubkey, dappQueue },
        },
        authority,
        runWithAuthority,
        resolveUnlockedNostrKeys().publicKey,
      );
      if (!confirmed) throw new Error("Decryption cancelled by user");
      return await runWithAuthority(() => {
        const keys = resolveUnlockedNostrKeys();
        const convKey = getConversationKey(hexToBytes(keys.privateKey), peerPubkey);
        return { plaintext: nip44Decrypt(ciphertext, convKey) };
      });
    }
  }
  throw new Error(`Unknown Nostr request type: ${type}`);
}
