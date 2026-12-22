# Passkey-derived wallets (record version 2)

New wallets can use a discoverable WebAuthn PRF credential instead of a password.
Existing password wallets and v1 encrypted-passkey records keep their current
unlock and import behavior. There is no automatic wallet migration.

## Identity contract

- RP ID: the current `chrome.runtime.id`. Chromium canonicalizes it to the
  full `chrome-extension://<id>` origin and forbids other extensions from
  asserting it, including extensions with broad host permissions.
- Keep the manifest key / installed extension ID stable across releases.
- Exactly one wallet per credential, label `Default` (case-sensitive UTF-8).
- Entropy: the exact 32 bytes returned by WebAuthn `prf.eval.first` for that label.
- Mnemonic: BIP39 English, 256-bit entropy, 24 words; existing protocol derivation
  paths remain unchanged. This follows the Breez-style PRF-to-mnemonic approach,
  not an assertion that Breez credentials or wallets are interchangeable.
- Never change RP, label, entropy encoding, wordlist, or derivation for v2. A new
  credential has different PRF material and represents a different wallet.

The single fixed label means clean-install recovery needs only the original
credential, not local salts, metadata downloads, or Nostr relay availability.
Multi-wallet label discovery/publication is deliberately not implemented.

## Registration and recovery

Registration requires discoverable credentials and user verification. It persists
only pending credential metadata, then performs a pinned `get` to verify PRF
support and recovery before committing the wallet. Cancelling that second prompt
leaves a resumable registration; retry does not silently generate another wallet.

Recovering from registration problems:

- If the pending credential can no longer be used (WebAuthn `NotAllowedError`
  covers cancel, timeout, and "credential deleted / not on this device", which
  the platform deliberately does not distinguish), onboarding explains this and
  offers "Discard and use a new passkey". Discarding removes only the pending
  metadata. It never asks the provider to delete that passkey, because a synced
  copy may already have restored a wallet on another device.
- Providers without PRF: when registration reports `prf.enabled === false` the
  second prompt is skipped. Missing PRF output never triggers provider deletion:
  capability can differ across devices and a synced credential may already be
  used elsewhere. Pending metadata is retained for retry or explicit local
  discard. A failed restore also preserves unrelated pending setup metadata.
- No website host permission is needed for creation, restore, unlock or export.

Wallet identity in the UI: creation and passkey restore stop on a confirmation
that shows a short wallet ID (first 8 hex digits of the mnemonic fingerprint,
`XXXX-XXXX`), also listed in Settings → Passkey Wallet. A restore can be undone
with "Not this wallet? Use another passkey" until onboarding finishes. After
creation/restore the passkey is renamed to "KaleidoSwap Wallet XXXX-XXXX" with
`signalCurrentUserDetails` where supported, so two wallets are distinguishable
in the provider's picker.

Storage holds a v2 record with credential ID, RP, label, creation time, and a
mnemonic fingerprint. There is no password verifier or encrypted seed in local
storage. The existing in-memory/signing session (including encrypted
`chrome.storage.session` cache and its IndexedDB wrapping key) still applies.
This is not a hardware signer: unlocked code can access the seed.

Cold unlock pins the credential and checks the fingerprint. Clean-install sign-in
uses discoverable credential selection and recreates the fixed-label wallet.
A synced credential or the same roaming security key is necessary on another
device; sync behavior and PRF compatibility depend on the provider. A seed backup
can instead be imported through the existing password-wallet flow. RGB state,
external Lightning node data, and imported Nostr identities need separate backups.

Creating, replacing, or deleting a credential is not key rotation. Disable and
password-conversion actions are blocked for v2 wallets. Export requires a fresh
passkey ceremony, even when the seed is already in popup memory.

## Extension identity and previous test builds

Passkey recovery requires the original credential and the same extension ID.
The unpacked beta and the Chrome Web Store release have different IDs. A new
passkey creates a different wallet. Web and mobile clients cannot use the
extension's relying party ID.

Before changing channels, export the recovery phrase from the installation
that can still unlock the wallet. Keep it private. Import it through the
password flow in the new installation to preserve wallet identity. RGB assets
also require a separate backup of the wallet data. Keep the original
installation until you have restored and verified the wallet and its assets.
See [extension identity and storage](storage-isolation.md#extension-identity).

## Validation

Unit tests cover a fixed BIP39 derivation vector, PRF/metadata rejection,
registration retry, no persistent secret/password, clean-install recovery,
existing-wallet preservation, backup verification, and passwordless auto-lock.
`tests/passkey-wallet.spec.ts` exercises actual browser WebAuthn with a virtual
PRF authenticator, including cold unlock and metadata-free recovery. These do not
replace provider-specific checks on iCloud Keychain, Google Password Manager,
and supported FIDO2 keys before a production release.

References:
- https://github.com/breez/passkey-login/blob/main/spec.md
- https://sdk-doc-spark.breez.technology/guide/passkey.html
- https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Use_the_web_authn_api

Security boundary reference: Chromium's `ChromeWebAuthenticationDelegate` explicitly
rejects assertions of another extension's RP, even with host permissions:
https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/webauthn/chrome_web_authentication_delegate.cc
