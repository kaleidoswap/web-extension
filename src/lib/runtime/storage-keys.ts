/**
 * Central registry of all Chrome storage keys used by the extension.
 * Avoids scattered string literals across the codebase.
 */
export const STORAGE_KEYS = {
  PHONE_COMPANION: "phoneCompanion", // Remote-only pairing, wrapped client key and last payment.
  PASSKEY_WALLET_PENDING: "passkey_wallet_pending", // public metadata, registration retry only
  // Onboarding / auth
  FIRST_TIME_SETUP: "firstTimeSetup",
  PASSWORD_HASH: "password_hash", // Argon2id-derived verification hash (hex)
  PASSWORD_SALT: "password_salt", // Salt used for PASSWORD_HASH (hex)
  PASSKEY_CREDENTIAL: "passkeyCredential", // v1: PRF-wrapped mnemonic; v2: public passkey-derived wallet metadata
  // Local tombstone checked before restoring a background session.
  WALLET_SESSION_LOCKED: "walletSessionLocked",
  /** @deprecated No longer written. Kept only to purge legacy plaintext values. */
  NOSTR_PRIVATE_KEY: "nostr_private_key",
  NOSTR_PUBLIC_KEY: "nostr_public_key",
  NOSTR_RELAYS: "nostr_relays",

  // Optional user-imported Nostr identity, decoupled from the funds seed.
  // When present, ALL Nostr signing uses this key instead of the NIP-06 key
  // derived from the mnemonic. Encrypted at rest with the same Argon2id/AES-GCM
  // scheme as the master mnemonic. NOT recoverable from the 12-word phrase.
  NOSTR_IDENTITY_SECRET_ENCRYPTED: "nostr_identity_secret_encrypted", // JSON: { iv, ciphertext }
  NOSTR_IDENTITY_SALT: "nostr_identity_salt", // Salt used for the encryption key (hex)
  NOSTR_IDENTITY_PUBKEY: "nostr_identity_pubkey", // npub of the imported identity (non-sensitive)
  // true after "Remove Nostr Account": no Nostr identity until the user adds one again.
  NOSTR_IDENTITY_REMOVED: "nostr_identity_removed",
  // Nostr Wallet Connect: external wallet connection string (nostr+walletconnect://)
  NWC_CONNECTION_STRING: "nwc_connection_string",

  // Master mnemonic (AES-GCM encrypted, never stored plaintext)
  MASTER_MNEMONIC_ENCRYPTED: "master_mnemonic_encrypted", // JSON: { iv, ciphertext }
  MASTER_MNEMONIC_SALT: "master_mnemonic_salt", // Salt used for encryption key (hex)
  // sha256(normalized mnemonic) — used to verify a session-mnemonic handed in
  // via WALLET_UNLOCK_SESSION matches this wallet's seed. One-way, safe at rest.
  MASTER_MNEMONIC_FINGERPRINT: "master_mnemonic_fingerprint",

  // Network credentials
  ARKADE_SERVER_URL: "arkade_server_url",
  SAVED_NODE_URL: "savedNodeUrl",
  RLN_CONNECTION_HISTORY: "connectionHistory",
  SAVED_MAKER_URL: "savedMakerUrl",
  // maker-rs v2 (`/v2` swap API) maker for the attributed swap venue. Separate
  // from SAVED_MAKER_URL, which addresses the RGB maker's /api/v1 surface: the
  // two speak different APIs, and a wallet can have both configured at once.
  MAKER_V2_URL: "makerV2Url",
  // Partner organization API key (kld_test_... / kld_live_...) used to attribute
  // swaps to an organization. Encrypted at rest exactly like the node JWT: it is
  // an organization credential, and a plaintext copy in chrome.storage is
  // readable by anything that can read the browser profile off disk.
  PARTNER_API_KEY_ENCRYPTED: "partnerApiKeyEncrypted", // JSON: { iv, ciphertext }
  PARTNER_API_KEY_SALT: "partnerApiKeySalt", // Salt used for the encryption key (hex)
  // Maker URL that owns PARTNER_API_KEY_ENCRYPTED. The SDK binds the key to one
  // origin, so persisting the owner stops a re-pointed maker from being handed a
  // key that was issued for a different one.
  PARTNER_API_KEY_MAKER_URL: "partnerApiKeyMakerUrl",
  // maker-rs v2 swaps this wallet created. Holds the lockup address and the
  // per-swap credential, so it is background-only state — the popup is given
  // amounts and an id, never an address it could redirect funds to.
  MAKER_V2_SWAPS: "makerV2Swaps",
  // How many of those swaps wait for a claim that needs the seed, written by
  // the watcher while the wallet is locked. A count only, so the lock screen
  // can ask the user to unlock without reading the swaps themselves.
  MAKER_V2_CLAIMS_AWAITING_UNLOCK: "makerV2ClaimsAwaitingUnlock",
  // Next unused BIP85 swap-key index. Persisted rather than derived from the
  // swap list: a record can be cleared while its swap is still refundable, and
  // reusing the index would derive one refund key for two lockups.
  MAKER_V2_NEXT_KEY_INDEX: "makerV2NextKeyIndex",
  // Reverse-swap preimage nonces, keyed by preimage hash. Written before the
  // maker is asked to create the swap and never pruned, so a swap whose record
  // was lost or cleared can still be matched back to its preimage. Holds
  // nonces only: the preimage needs the seed as well.
  MAKER_V2_REVERSE_NONCES: "makerV2ReversePreimageNonces",
  // RGB node JWT / API key — encrypted at rest (AES-GCM, key derived from the
  // master mnemonic via Argon2id). SAVED_JWT is the legacy plaintext key, kept
  // only so the credential store can migrate older installs on first read.
  SAVED_JWT: "savedJwt",
  SAVED_JWT_ENCRYPTED: "savedJwtEncrypted", // JSON: { iv, ciphertext }
  SAVED_JWT_SALT: "savedJwtSalt", // Salt used for the encryption key (hex)
  // Node URL that owns SAVED_JWT_ENCRYPTED. A token must never cross nodes.
  SAVED_JWT_NODE_URL: "savedJwtNodeUrl",
  // RLN transport selector: "http" (nodeUrl + Biscuit/JWT) or "nwc"
  // (nostr+walletconnect:// string). Absent ⇒ "http" for legacy installs.
  SAVED_RGB_TRANSPORT: "savedRgbTransport",
  // RLN-over-NWC connection string — encrypted at rest exactly like SAVED_JWT
  // (AES-GCM, key derived from the master mnemonic via Argon2id). The string
  // carries the client secret, so it must never be persisted in plaintext.
  SAVED_NWC_URI_ENCRYPTED: "savedNwcUriEncrypted", // JSON: { iv, ciphertext }
  SAVED_NWC_URI_SALT: "savedNwcUriSalt", // Salt used for the encryption key (hex)
  // External Lightning-over-NWC uses the same encrypted credential-store
  // implementation and wallet-derived key as RLN. These serialized values keep
  // their pre-rename spelling so already-encrypted credentials remain readable.
  LIGHTNING_NWC_URI_ENCRYPTED: "vanillaLightningNwcUriEncrypted",
  LIGHTNING_NWC_URI_SALT: "vanillaLightningNwcUriSalt",
  LIGHTNING_LND_CREDENTIALS_ENCRYPTED: "vanillaLightningLndCredentialsEncrypted",
  LIGHTNING_LND_CREDENTIALS_SALT: "vanillaLightningLndCredentialsSalt",
  // Authoritative external channel provider. Missing is migrated lazily from
  // the legacy RGB mode + credential presence; a dual-active legacy state is
  // treated as an explicit conflict until the user chooses one.
  EXTERNAL_LIGHTNING_NODE: "externalLightningNode",
  ACTIVE_NETWORK: "activeNetwork",
  PROTOCOLS: "protocols",
  ACTIVE_PROTOCOL: "activeProtocol",
  // Latest recoverable Liquid sync warning. Contains no credentials or wallet data.
  LIQUID_SYNC_WARNING: "liquidSyncWarning",
  // Set while the RGB-L1 wallet's earlier-version data is unacknowledged: the
  // snapshot keys found, and when. RGB state changes and bitcoin sends pause.
  RGB_L1_PREVIOUS_DATA: "rgbL1PreviousData",
  // Snapshot keys the user continued past or a restore covered.
  RGB_L1_PREVIOUS_DATA_ACKED: "rgbL1PreviousDataAcked",
  // Outcome and time of the last RGB-L1 VSS backup upload, or a pending one:
  // { at, ok, pending } only.
  RGB_L1_VSS_LAST_BACKUP: "rgbL1VssLastBackup",
  // Set while the saved RGB-L1 state is older than the chain and stays offline.
  RGB_L1_OUTDATED: "rgbL1Outdated",
  // Server versions this wallet wrote or restored, per VSS store. No secrets.
  RGB_L1_BACKUP_SYNC: "rgbL1BackupSync",
  // Recent RGB-L1 backups: time, kind, version, and asset and transfer counts.
  RGB_L1_BACKUP_HISTORY: "rgbL1BackupHistory",
  // When the one-click receiving-slot preparation last broadcast (ms), so a
  // reopened popup waits for those slots instead of broadcasting again.
  RGB_L1_SLOT_PREP_AT: "rgbL1SlotPrepAt",
  // Recipient ids of RGB sends the user cancelled, so a failed send can say so.
  RGB_L1_CANCELLED_SENDS: "rgbL1CancelledSends",
  RGB_L1_INSTANT_OFFERS: "rgbL1InstantOffers", // per-origin instant offer ids → the wallet's offers
  RGB_L1_INSTANT_PURCHASES: "rgbL1InstantPurchases", // instant offers this wallet bought
  RGB_DAPP_REVERSE_SWAPS: "rgbDappReverseSwaps", // reverse swaps a page created → its origin
  // Which RGB backing the wallet uses — mutually exclusive (an RLN node already
  // bundles rgb-lib + Lightning, so node-less RGB-L1 alongside it = two RGB
  // wallets). "l1" = node-less rgb-lib WASM; "rln" = node-backed RGB Lightning.
  // Absent ⇒ "l1" (the default).
  RGB_MODE: "rgbMode",

  // Preferences
  CURRENCY: "currency",
  THEME: "theme",
  AUTO_CONNECT_RELAYS: "autoConnectRelays",
  LOCK_TIMEOUT: "lockTimeout",
  BITCOIN_UNIT: "bitcoinUnit",
  LANGUAGE: "language",
  EXPERIMENTAL_RGB_ENABLED: "experimentalRgbEnabled",
  // Asset IDs the user chose to hide from the dashboard asset list.
  HIDDEN_ASSET_IDS: "hiddenAssetIds",
  // Timestamp (ms) at which the user acknowledged the beta risk notice on the
  // welcome screen. Absent ⇒ never acknowledged, so onboarding stays gated.
  BETA_ACK_AT: "betaAckAt",
  // Timestamp (ms) at which the user acknowledged that mainnet accounts hold
  // real funds. `false` ⇒ terms accepted on test networks only. Absent with a
  // BETA_ACK_AT ⇒ acknowledged before the two were split, which included it.
  MAINNET_RISK_ACK_AT: "mainnetRiskAckAt",
  // Last BTC deposit rail/destination the user explicitly picked on the
  // receive screen's method/account selector: { network, walletChoice }.
  // Reused as the default the next time a BTC deposit is opened.
  LAST_BTC_DEPOSIT_ROUTE: "lastBtcDepositRoute",
  // The home "USDT on Bitcoin" card, dismissed by the user.
  USDT_HOME_CARD_HIDDEN: "usdtHomeCardHidden",
  // Network the Swap screen trades on ("mainnet" | "signet" | "mutinynet").
  // Absent ⇒ the Swap screen asks once.
  SWAP_ENVIRONMENT: "swapEnvironment",
  // Version the extension was updated from, until the user closes the
  // "What's new" notice.
  WHATS_NEW_FROM: "whatsNewFrom",

  // Session / activity
  LAST_ACTIVITY_TIME: "lastActivityTime",
  // Unlock-failure throttle, persisted so MV3 service-worker eviction
  // cannot reset the backoff: { failures, lockedUntil }.
  UNLOCK_THROTTLE: "unlockThrottle",
  BALANCE_VISIBLE: "balanceVisible",
  POPUP_UI_STATE: "popupUiState",

  // Per-origin dApp permissions — persistent record keyed by origin.
  // Holds approval state plus optional spending allowances.
  WEBAPP_PERMISSIONS: "webappPermissions",
  // Origins explicitly blocked from connecting to the wallet.
  WEBAPP_BLOCKED_ORIGINS: "webappBlockedOrigins",
  // Rate-limited record of blocked sites that tried to request wallet access.
  WEBAPP_BLOCKED_ATTEMPTS: "webappBlockedAttempts",

  // Backup metadata
  RLN_LAST_BACKUP_TARGET: "rlnLastBackupTarget",
  RLN_LAST_BACKUP_PATH: "rlnLastBackupPath",
  RLN_LAST_BACKUP_AT: "rlnLastBackupAt",

  // kaleidoswap.me Lightning address handle claimed by this wallet's Spark
  // identity. Local-only mirror of the registry record (the server is the
  // source of truth) — included in the Nostr settings backup so a restored
  // wallet recovers its claimed handle without re-claiming.
  KALEIDOSWAP_ME_HANDLE: "kaleidoswap_me_handle",

  // Price cache
  BTC_PRICES: "btcPrices",

  // Deposit preferences
  DEPOSIT_DEFAULT_NETWORKS: "depositDefaultNetworks",

  // Arkade VTXO lifecycle
  ARKADE_DELEGATOR_URL: "arkadeDelegatorUrl",
  ARKADE_DELEGATION_ENABLED: "arkadeDelegationEnabled",
  ARKADE_VTXO_THRESHOLD: "arkadeVtxoThreshold", // seconds before expiry to trigger renewal
  ARKADE_VTXO_GUARD: "arkadeVtxoGuard", // VTXO expiry snapshot, delegation and failure state
  ARKADE_INTENTS_CONFIG: "arkadeIntentsConfig", // feature flag + pinned solver card

  BRIDGE_SESSION: "bridgeSession",
  CROSSCHAIN_WITHDRAW_SESSION: "crosschainWithdrawSession",
  // Session holds an unfunded quote. Local storage survives restart after dispatch.
  ORCHESTRA_SPARK_REVIEW: "orchestraSparkReview",
  ORCHESTRA_SPARK_PENDING: "orchestraSparkPending",
  // Capped history of Orchestra orders for Activity, without read tokens.
  CROSSCHAIN_ORDER_HISTORY: "crosschainOrderHistory",

  // Spark token send history — tx hashes of outgoing token transfers,
  // used to surface sends that have no change output (invisible to the
  // owner-pubkey-based transaction query).
  SPARK_SENT_TOKEN_TX_HASHES: "sparkSentTokenTxHashes",

  // Storage schema version — bumped when a migration is added. See
  // src/lib/runtime/storage-migrations.ts.
  STORAGE_SCHEMA_VERSION: "storageSchemaVersion",

  // NWC connections
  NWC_CONNECTIONS: "nwcConnections",
  // Recent Nostr dApp/NWC activity used for debugging zap and payment flows.
  NOSTR_DAPP_ACTIVITY: "nostrDappActivity",
  // Invoices issued through NWC make_invoice, so lookup_invoice by payment
  // hash survives service-worker restarts.
  NWC_ISSUED_INVOICES: "nwcIssuedInvoices",
  // Recent signed NIP-57 zap requests, used to correlate NWC payments with
  // the Nostr identity event that makes a payment display as a zap.
  NOSTR_RECENT_ZAP_REQUESTS: "nostrRecentZapRequests",

  // NIP-46 Nostr Connect (nsecBunker) remote-signer session — relay, secret,
  // and the list of authorized client pubkeys. The signing key itself is never
  // stored here; it is re-derived from the unlocked wallet secret at runtime.
  NIP46_SESSION: "nip46Session",
  NIP46_REVOCATIONS: "nip46Revocations",

  // In-flight NIP-46 sign/encrypt requests awaiting user approval, keyed by the
  // confirmation requestId. Durable so a request survives an MV3 service-worker
  // eviction while the approval popup is open. No signing key is stored.
  NIP46_PENDING: "nip46Pending",

  // Opt-in crash & error reporting. Default is OFF — no network
  // traffic unless the user explicitly enables the toggle in Settings.
  // Stored as { enabled: boolean, clientId: string } so a re-enable after a
  // browser restart reuses the same anonymous id and the support inbox can
  // group reports from the same beta tester.
  CRASH_REPORTING_PREF: "crashReportingPref",

  // When the user accepted the risks of RGB on mainnet ("reckless mode").
  // Absent ⇒ never accepted: the RGB account can't be switched to mainnet from
  // the UI and the wallet doesn't open BFA assets (USDT) there.
  RGB_L1_MAINNET_ACK: "rgbL1MainnetAck",

  // When the test faucet last funded this wallet (ms). Once set, the
  // dashboard no longer shows its test funds card; a wallet reset clears it.
  TEST_FUNDS_LAST_DRIP: "test_funds_last_drip",
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];
