# Storage isolation audit

Last reviewed **2026-05-27** against `src/lib/runtime/storage-keys.ts` and
the data-handling paths in `src/background-protocol.ts`,
`src/background/session.ts`, `src/lib/wallet/credential-store.ts`.

## Scope

Chrome separates extension storage by profile and extension ID. A page
can still see messages sent through its own window. The extension limits
host permissions and checks the source and origin of messages in
`injected.ts` and `content.ts` before relaying them.

## Threat model

| Adversary | What they can attempt | What we rely on |
| --- | --- | --- |
| Another extension installed in the same profile | Read our `chrome.storage.local` / `chrome.storage.session`, intercept our `chrome.runtime` messages | Chrome's per-extension storage namespace (enforced by the API surface, not by us) |
| Same browser profile, different Chrome user profile | See data from the wallet's profile | Chrome's per-profile storage separation (each profile has its own `~/.config/google-chrome/<Profile>`) |
| Webpage script (e.g. attacker dApp) | Read storage / send messages to the SW directly | `chrome.storage` is not exposed to page scripts at all; `chrome.runtime.sendMessage` from a non-listed origin is rejected by our `EXTENSION_INTERNAL_ACTIONS` guard |
| Webpage running an injected page-script side by side with ours | Read our `window.postMessage` relay payloads | `event.source === window` + `event.origin === window.location.origin` + `typeof requestId === "number"` triple-check in `injected.ts` and `content.ts` |
| Filesystem access on the local machine | Read the on-disk `~/.config/.../IndexedDB` blob with our chrome.storage backing | Master mnemonic is AES-GCM ciphertext, key from Argon2id over password; password hash is also Argon2id with a different purpose byte (see `lib/wallet/crypto.ts`) |

The audit findings below address each of the in-API isolation
guarantees.

## `chrome.storage.local` — verified isolated per extension

Chrome stores `chrome.storage.local` data in
`~/.config/google-chrome/<Profile>/Local Extension Settings/<ext-id>/`.
The directory name is the extension's runtime ID, and the
`chrome.storage` JavaScript API only ever returns data from the
caller's own bucket — there is no way for one extension to address
another's data via this API. Reference:
[Chrome extension storage docs](https://developer.chrome.com/docs/extensions/reference/api/storage).

**Practical consequence for us**: `STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED`,
`PASSWORD_HASH`, `MASTER_MNEMONIC_FINGERPRINT`, `SAVED_NODE_URL`, the
RGB JWT (under credential-store-managed key), and every other
persistent entry are **not** reachable by another extension installed
in the same profile.

**Why we don't prefix keys with the extension ID**: the API guarantees
isolation regardless of key names. Prefixing would only matter if we
stored data via `localStorage` / `IndexedDB` directly (which we
don't — the popup runs as an extension page, where `localStorage` is
itself per-extension; the background SW has no DOM `localStorage` at
all). The current key names (`passwordHash`, `lastActivityTime`,
`bridgeSession`, …) are clear in context and not at risk of collision
because the storage scope is already isolated.

## `chrome.storage.session` — verified isolated, RAM-only

`chrome.storage.session` data lives in extension-private RAM and is
not persisted to disk. It is cleared when:

- the browser restarts
- the extension reloads (development workflow)
- the user explicitly clears extension data

We use `session` for two things:

1. `STORAGE_KEYS.SESSION_MNEMONIC` — the plaintext mnemonic, written
   once at unlock by `cacheSessionMnemonic` and cleared by
   `clearWalletSession`. RAM-only is the correct lifecycle.
2. The `qcache:` keys written by `src/lib/runtime/query-cache.ts` for
   the read-through cache. These are balance and node-info snapshots
   — *sensitive but not secret*; even if they leaked, an attacker
   can't move funds with them.

Other extensions cannot read this data via the `chrome.storage` API
for the same reason as `local`: the API is per-extension by design.

## Cross-profile behavior

Chrome profiles are completely isolated at the filesystem level
(`Profile 1` / `Profile 2` directories). An extension installed in
profile A has no access to anything in profile B, including its own
data — installing the same extension in both profiles results in two
independent instances with independent storage. Multi-account users
get exactly the separation we want without us doing anything.

## Key-collision analysis

Even though Chrome's isolation makes collisions across extensions
impossible, we audited the key set for internal collisions:

| Concern | Finding |
| --- | --- |
| Two keys for the same logical value | None. Verified by `Object.keys(STORAGE_KEYS).length === new Set(Object.values(STORAGE_KEYS)).size` in tests/unit/storage-keys.test.ts |
| A key used both as a `local` entry and a `session` entry | None. `SESSION_MNEMONIC` is the only `session`-scoped key; everything else is `local` |
| Migration leftovers (old key still readable after a rename) | Handled by `src/lib/runtime/storage-migrations.ts` — a single source of truth for cleanup |

## Extension identity

The beta build retains the public [manifest key](https://developer.chrome.com/docs/extensions/reference/manifest/key)
to keep the unpacked extension ID stable. For `TARGET_CHANNEL=store`,
`vite.config.ts` removes that field. The Chrome Web Store listing has a
different ID. Installing it alongside the beta creates a separate storage
area. The extension does not transfer wallet data between these installations.

Keep the beta installed until you have backed up, restored and verified
your wallet in the new installation. Chrome clears
[local extension storage](https://developer.chrome.com/docs/extensions/reference/api/storage#property-local)
on removal. For passkey wallets, follow the
[recovery instructions](passkey-wallets.md#extension-identity-and-previous-test-builds)
before changing channels. RGB assets also require a separate wallet data backup.

## Findings & open items

- ✓ All chrome.storage.local data is isolated per-extension by the
  Chrome API.
- ✓ All chrome.storage.session data is RAM-only and per-extension.
- ✓ Cross-profile separation is enforced by Chrome at the filesystem
  level.
- ✓ No internal key collisions; verified by automated test.
- ✓ Sensitive entries (mnemonic, password) are at-rest encrypted; an
  attacker reading the on-disk bucket directly still needs the user's
  password to decrypt.
- ✓ Sensitive `session` entries (decrypted mnemonic) are RAM-only and
  cleared on lock / browser restart.

## How to keep this audit current

- Adding a new `STORAGE_KEYS` entry runs through the existing
  `tests/unit/storage-keys.test.ts` collision check — if a duplicate
  literal value sneaks in, CI fails.
- Any future migration from `chrome.storage` to a different
  persistence layer (IndexedDB, localStorage in the popup, native
  filesystem via the File System Access API) reopens this audit. The
  isolation guarantees we lean on here are specific to the
  `chrome.storage` API.
- If we ever ship a *second* extension that needs to share data with
  the wallet, the right answer is `chrome.runtime.sendMessage`
  between extensions (which require explicit allowlists on both
  sides), not a shared storage namespace.
