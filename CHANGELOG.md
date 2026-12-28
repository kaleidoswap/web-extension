# Changelog

All notable changes to the KaleidoSwap browser extension will be
documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This changelog covers public releases. See [Install](README.md#install) for
instructions on verifying a release archive.

### Upgrading from a beta

- Keep the original installation until you have restored your wallet and
  verified the accounts and assets. The unpacked beta and the Chrome Web Store
  release have different extension IDs. See [passkey recovery](docs/security/passkey-wallets.md#extension-identity-and-previous-test-builds).
- Back up RGB wallet data separately. The recovery phrase alone cannot restore
  RGB assets. If an earlier wallet opens empty, keep its data and backups
  and follow the recovery instructions for 1.0.1 below.
- The Arkade database upgrade in 0.5.0-beta.8 is one-way. Versions up to
  0.5.0-beta.7 cannot read the upgraded database.

## [Unreleased]

## [1.0.5] — 2026-12-28

### Added

- The wallet ships the RGB USDT contracts of mainnet and signet, so a site can
  ask for an invoice that names USDT before the wallet has ever held any.

### Changed

- RGB USDT uses UTEXO's new contracts on mainnet and signet.
- **Receive USDT** — the first invoice already names the USDT contract and can ask
  for an amount. The receive mode moved to Advanced, and the invoice shows the
  USDT logo.
- **Send RGB assets** — when the wallet must prepare bitcoin first, the review
  explains it without technical terms.
- **Site requests** — receiving, sending or cancelling USDT on RGB shows the USDT
  logo and the amount, such as 25 USDT, instead of raw units.
- **One mainnet notice** — accepting the wallet's first notice now covers RGB
  too, so USDT works at once. The separate RGB notice and the repeated amount
  warnings are gone.

### Fixed

- `window.rgb.getAssetBalance` rejects an asset the wallet does not know with
  `ASSET_NOT_FOUND` instead of reporting a balance of 0.
- **Unlock attempts** — the wait after several wrong passwords also holds when
  attempts arrive at the same time, or when the wallet could not save the count.
- **Unlock** — unlocking right after a lock no longer sends the wallet back to
  the lock screen while the previous session was still closing.

## [1.0.4] — 2026-12-22

### Added

- **What's new** — after an update the wallet shows a short summary of the
  changes, once. Settings → About shows it again.
- **Partner fee** — the swap review shows the partner fee included in the price.

### Fixed

- **Swap limits** — an amount outside the limits shows the minimum or maximum
  next to the amount, with a button to use it. The disabled swap button is
  readable.
- **BTC on Liquid** — shows the bitcoin icon with a Liquid badge.
- **USDT on Liquid** — shows the USDT icon with a Liquid badge in swaps.
- **Spark tokens** — paying a Spark invoice stops before sending if its token
  or amount differs from the one you confirmed.
- **Lightning on Arkade** — payments and receives stop when the quoted amount
  differs from the requested one.
- **Arkade payments** — completed payments no longer stay pending, and a
  withdrawal still in progress shows as pending.
- **Swap refunds** — a USDT deposit on Liquid can be refunded after the maker
  takes back its side of the swap. The refund opens at the timeout block.
- **Swap refunds** — a Bitcoin or Liquid deposit the maker reports as claimed is
  followed until the chain confirms it. If it is still there after the timeout,
  the wallet refunds it.
- **Swap refunds** — a refund you approved resumes on its own after a claim that
  can no longer confirm.
- **Sends from websites** — on-chain bitcoin sends requested by a site follow the
  same rule as your own: a new one waits while an earlier one is unclear.
- **RGB sends** — one send at a time per account. A transfer list the wallet
  cannot read no longer counts as proof that nothing was sent.
- **USDT on RGB** — swap routes for a different USDT contract are hidden.
- **Test funds** — the test funds card no longer comes back once the wallet has
  claimed.

### Changed

- **Dashboard filters** — the network filters are hidden again until you tap the
  filter button next to *Your Assets*.

## [1.0.3] — 2026-12-21

### Added

- **Dashboard quick network filter** — one-tap horizontal layer pills below
  *Your Assets* filter connected networks immediately, with a segmented
  Assets/Collectibles switcher.
- **Settings quick account pills** — connected layers show their active network
  (Mainnet or test network) right on the Settings screen for one-tap access.
- **Onboarding test networks** — users can opt into test networks directly
  during wallet onboarding.

### Changed

- **Multi-layer Asset Detail** — redesigned per-network balance breakdown with
  a proportional layer distribution bar and theme-safe semantic surfaces.
- **RGB Settings** — direct one-level network switcher with inline editable
  Esplora indexer and RGB proxy fields, collapsible Backup & recovery section,
  redesigned Wallet assets cards, and an explicit Disconnect button.

### Fixed

- **RGB mainnet** — the RGB wallet connects through blockstream.info again,
  with mempool.space as the fallback. mempool.space slowed the wallet sync
  until the connection timed out. Wallets set to mempool.space move over on
  update; a custom indexer is kept.
- **Dashboard → RGB Settings routing** — tapping *Edit Settings* (or the
  *Network* tile) from the Dashboard RGB modal now opens the unified RGB
  settings page so the network can be switched directly.
- **Nostr identity import** — importing an `nsec` or reverting to the derived
  key now uses the unlocked background session instead of failing with *"Wallet
  is locked"* after reopening the popup.
- **Test funds card** — fixed hiding the test funds card on the dashboard.
- **Fiat amounts** — balances and amount fields use the exchange rate for the
  selected currency, even when you change currencies during a price refresh.
  If a rate is missing, the wallet keeps the amount in sats.
- **RGB invoices** — customizing a fixed request preserves even the smallest
  unit. The wallet rejects invalid amounts before generating a request.
- **Nostr Wallet Connect** — invoice lookups and transaction history now require
  an explicit payment confirmation before marking an invoice as settled.
- **Nostr prompts** — encryption prompts clarify that the requesting site can
  see the recipient's public key.
- **Lightning swaps** — a swap that pays out on Bitcoin or Liquid is no longer
  claimed close to the refund timeout of the maker's lockup. The wallet checks
  the timeout and the lockup again right before it sends the claim.
- **LND** — payments work with nodes that require a timeout, and can use routes
  that charge a fee, up to 1% of the amount or 10 sats. Before, the node refused
  them.
- **LND** — looking up a payment works again. The node never recognised the
  request.
- **LND** — locking or resetting the wallet also closes the LND connection.
- **LND** — a payment in progress when the connection closes is reported as
  uncertain, not as cancelled. The wallet also checks that the node's answer is
  for the invoice it paid.
- **Swaps between Bitcoin and Liquid** — when the maker's lockup cannot be
  claimed, the wallet still refunds its own lockup.
- **Swap amounts** — an invalid fee in the maker's price list no longer freezes
  the popup.
- **Withdraw to other chains** — an exact-receive withdrawal shows its cost
  before you can review it. If the final quote costs more than you reviewed, the
  wallet asks again and sends nothing.
- **Withdraw to other chains** — a new withdrawal no longer replaces an earlier
  one that was paid but not submitted. The wallet finishes the earlier one first.
- **Bridge** — a quote that arrives late no longer replaces the current route or
  a detected deposit. An expired quote is refreshed with increasing waits, up to
  five times, and then on request.
- **Connected sites** — reading the status of an RGB transfer and receiving RGB
  transfer events now need the permission to view balance and history. Events
  stop as soon as that permission is removed.
- **RGB** — while data from an earlier version is waiting for your decision,
  issuing collectibles, burning assets and instant offers are paused too.
- **Issuing assets and preparing RGB outputs** — a slow operation is no longer
  reported as failed after 30 seconds, which could lead to doing it twice.
- **Arkade** — changing the Lightning provider takes effect immediately, and the
  dashboard shows the state and expiry of each output again.
- **Lightning deposits** — the status is read from the account that created the
  invoice, also when another account is active.
- **Logs** — node access tokens (JWT) are removed from logs and diagnostics.

## [1.0.2] — 2026-12-18

### Added

- **RGB backup** — Settings → RGB shows what this wallet and the server hold,
  with a history of recent backups. The last five states are also kept in the
  browser, encrypted, and can be restored.
- **RGB backup** — When the server holds a copy this wallet did not save, you
  choose which one to keep. Before, uploads stopped without a notice.
- **RGB backup** — Failed uploads are retried, with a notification if they keep
  failing. A reminder suggests exporting a backup file.
- **Spark swaps** — Spark BTC and USDB swaps run on Flashnet Orchestra, with
  limits, estimates and exact quotes on the Swap card. A swap in progress
  resumes after the popup closes, and both directions show in Activity.
- **WebRGB** — dapps can request Lightning to RGB reverse swaps paid from the
  wallet.
- **Test funds** — on Mutinynet and Liquid testnet the dashboard can request
  test funds from the KaleidoSwap faucet in one click.
- **New test RGB wallet** — wallets that hold the retired Mutinynet test USDT
  see a notice and can start a new RGB wallet on the same recovery phrase.

### Changed

- **Swap** — the Swap screen is redesigned around one card, with a collapsible
  quote and the route shown step by step.
- **Account networks** — each account picks its network with a slider that
  shows where it connects before switching. RGB switches network from its own
  settings page.
- **RGB on mainnet** — the default indexer is mempool.space, with
  blockstream.info as the fallback.
- **Mutinynet test assets** — test USDT and XAUT on Mutinynet use the assets
  issued for RGB 0.11.2-rc.4. RGB wallet library 1.0.0-ks.21.
- **Flashnet** — the deprecated AMM pools are removed. Spark swaps use
  Orchestra only.
- **Legal documents** — the privacy policy and terms open on the website.

### Fixed

- **RGB recovery** — Restoring a backup older than the last RGB transaction no
  longer leaves the account offline after a restart. The wallet detects it,
  keeps its previous state and asks before going on. Home explains when RGB is
  paused, and restoring works while it is.
- **RGB recovery** — "Repair" now fixes a wallet whose outputs were spent
  elsewhere. Before, it reported success and the account stayed offline.
- **RGB backup** — Exporting a file no longer hides changes the cloud does not
  have yet. A pending first receive is now uploaded too.
- **RGB receive** — connecting RGB from the popup (first use or a network
  switch) keeps the proxy, so invoices carry a transport endpoint.
- **RGB wallets from before RGB 0.11.2-rc.4** — they open and can receive the
  new test assets.
- **Destinations** — LNURL and RGB destinations are validated, and Nostr
  signing requests show the complete event.
- **Swap on Mutinynet** — Mutinynet makers are told apart from Signet makers.
- **Background errors** — L-USDT claim payouts, RGB fee previews and RGB
  receive requests no longer fail on every refresh.

## [1.0.1] — 2026-12-16

If RGB assets are missing after the update to 1.0.0, do not uninstall or reset
the wallet. Update to 1.0.1, then open Settings → RGB → Backup and recovery and
choose "Restore from cloud" or "Restore from file".

This updated 1.0.1 build includes changes to Swap. Use the checksum that
accompanies your download. An earlier build with the same version number
has a different checksum.

### Added

- **Swap network selector** — wallets with test accounts can switch between
  Mainnet and Signet from the Swap header. The choice also appears in Settings.

### Changed

- **Swap loading and empty screens** — the Swap card stays in place while
  routes load. If loading takes longer than usual, you can retry. If there are
  no routes, the screen explains how to change networks or manage accounts.
- **WebRGB** — `getAssetMetadata()` returns `issuedSupply` as a decimal string,
  so large supplies stay exact. Read it with `BigInt(meta.issuedSupply)`.

### Fixed

- **Swap provider errors** — when KaleidoSwap or Flashnet is unreachable,
  the Swap screen names the provider and lets you retry all providers.
- **RGB wallets from earlier versions** — wallets saved by the 0.5.0 betas, also
  with an RGB send still saved in them, open again with their assets. In 1.0.0
  they could open empty, and restoring an older cloud backup could fail with
  "Invalid backup data".
- **RGB data after an update** — RGB wallet data that a version cannot read is
  kept, and the RGB account pauses with a notice, instead of being deleted.
- **WebRGB** — `getConsignment()` rejects an asset the wallet does not know with
  `INVALID_PARAMS` instead of `INTERNAL_ERROR`.
- **RGB on mainnet** — connect through mempool.space when the default indexer
  rate-limits the wallet or does not answer.
- **Arkade on Mutinynet** — look up on-chain deposits on Mutinynet instead of
  mainnet, so they show up.

## [1.0.0] — 2026-12-15

First stable release of the KaleidoSwap multi-protocol Bitcoin wallet
extension (Bitcoin, Lightning, RGB, Spark, Arkade, and Liquid).

### Added

- **RGB collectibles** — support for UDA and CFA collectibles, with mp4, webm and
  ogg media, and JSON details shown as collection, edition and traits.
- **Spark Lightning review** — show estimated Lightning routing fee and total
  deducted on the Send review screen.
- **`window.kaleidoswap`** — the wallet's providers (Bitcoin, WebLN, Nostr,
  RGB, …) are also exposed under `window.kaleidoswap`, which a page cannot
  replace, so dApps can reach KaleidoSwap when another wallet is installed.
  `kaleidoswap:ready` is sent only when the namespace is the wallet's own.
- **RGB bridges** — `window.rgb.getReceivedMint`, `isEnabled`, `burnAsset` and
  `getConsignment` let a bridge check a mint it prepared for one of the wallet's
  invoices, restore its connection after a reload, burn a bridged asset for a
  payout on another chain and share the burn's proof, without asking the user
  to paste invoices or consignments.
- **RGB settings** — the network, Bitcoin indexer and RGB proxy in use are at
  the top of the RGB page and open the form that edits them; the form says when
  a network switch is still to be confirmed and can restore default endpoints.
- **Incoming Bitcoin** — the home screen shows the unconfirmed amount; sats
  reserved for RGB are no longer counted as incoming.
- **Send review** — shows the logo of the paying account.
- **Feedback** — pick several accounts for the diagnostics, which now include
  background logs and a redacted snapshot of unsettled RGB transfers.
- The USDT card on the home screen can be hidden.

### Fixed

- **Site, Nostr & NWC security** — every WebLN, WebBTC, LNURL and NWC request
  waits for and strictly uses the configured site wallet; NWC `pay_invoice` and
  keysend enforce Lightning capability and network matching and restore the
  keysend approval prompt; NIP-46 clients can be approved and revoked
  individually; Nostr consent is tied to the active key, wallet reads are
  scoped, and NWC relays reconnect reliably.
- **Security & permissions** — hardened PSBT signing path/UTXO/sighash checks,
  wallet-lock confirmation cancellation and authority invalidation, NIP-46
  signer/session consent binding, NWC allowance accounting and fee-cap refunds,
  LNURL-pay redirect validation, and WebBTC signing that fails closed when the
  RGB output check errors.
- **Maker swaps** — ask the user to unlock when a swap claim is waiting; wait an
  hour before settling an unsent funding as not sent and keep watching for two
  weeks so slow broadcasts still reconcile and refund; clearer maker refund
  review and readable refund button contrast.
- **Balances & activity** — synchronized query cache across side panel, full
  tab, and popup views; exposed real BOLT11 payment hashes and preimages for
  paid Spark Lightning invoices.
- **Send & amount input** — thousands grouping while typing in Send and Swap.
- **Account details** — the network details dialog no longer grows wider than
  the popup when a UTXO carries long RGB allocations.
- **Send from an asset** — Send opened from an asset's page stays on that asset:
  it shows only the destinations that asset accepts and refuses any other,
  instead of switching to BTC.
- **RGB activity** — the bitcoin that arrives with a received RGB asset is shown
  as a receive, not a send; a confirming RGB transfer on the asset page shows
  the confirmations it still needs; a received UDA collectible counts as one
  token instead of zero.
- **RGB invoices** — an invoice that is already paid, expired or not reserved on
  the recipient's proxy is explained in plain words, and on RGB on-chain the
  review screen says so before Sign & send.
- **Gift sends** — the RGB "Gift / Donation" toggle is now "Send as a gift" and
  explains what it does: broadcast without waiting for the recipient's wallet,
  with no way to cancel.
- **RGB-L1 sync** — BTC received alongside an RGB asset no longer stays
  pending after it confirms; rgb-lib-wasm is rebuilt on upstream 1.0.0-beta.8
  (`1.0.0-ks.18`), and existing RGB-L1 wallets and backups, collectibles
  included, migrate in place.
- **RGB instant offers** — a purchase is sent only once the history of the
  tokens bought can no longer be reorganised; until then the Offers screen shows
  it as "Waiting to send" and `buyInstantOffer` returns `waitingSafeHeight: true`.
- **RGB backups** — backup files made by earlier versions restore again;
  skipping a detected RGB cloud backup asks for confirmation; Backup Wallet now
  links directly to RGB Backup.
- **Wallet reset & disconnect** — Import and Create work immediately after
  resetting a wallet without waiting on background cleanup; Disconnect Wallet in
  Settings warns to back up before returning to the Create / Import screen.
- **Bitcoin card & RGB mainnet default** — include RGB colored UTXO sats in
  total BTC with a clear Normal vs Colored breakdown; node-less RGB-L1 now
  defaults to Bitcoin mainnet.
- **Live fee estimates** — on-chain Send, dApp RGB pay, and RGB UTXO creation
  use live Esplora / RGB fee estimates instead of hardcoded defaults.
- **Wallet reset** — a reset no longer stays stuck on "Wallet reset cleanup is
  in progress" when a protocol call never returns.
- **Arkade → Lightning** — a swap the solver has paid settles within seconds on
  the open detail screen instead of waiting for the next background check.
- **USDT-RGB swaps** — lock consignments go to the maker directly instead of a
  proxy; a lost consignment is recovered before funding, claiming or refunding,
  a lockup whose record was interrupted is found again on chain, the hand-over
  is retried until the swap ends, makers older than 0.12.4 are refused, a lock is
  funded only once the maker shows it takes that swap's hand-over, and the swap
  says when a lock is not refundable yet.
- Receive opens Bitcoin on the last method used, RGB on-chain, L-BTC and Arkade
  boarding included.
- RGB receives explain what they wait for, including earlier transactions and a
  sender who may have cancelled.
- Swap says when Flashnet cannot be reached instead of pointing at the accounts.
- The "Send as a gift" switch no longer looks on when it is off.
- The RGB mark has no coloured plate, and the pending chip stays aligned under
  long amounts.
- Expired RGB transfers close as failed instead of staying pending, and a failed
  refresh keeps its reason and only holds back its own request.

### Changed

- **Liquid mainnet** — removed the legacy mainnet restriction gate now that
  Liquid mainnet is enabled for all wallets.
- **Liquid outputs** — the wallet keeps an encrypted local record of the
  unblinding data (asset, amount and blinding factors) of the Liquid outputs it
  receives, so it does not depend only on reading them back from the chain.
- **RGB-L1 proxy & privacy** — default to `proxy.kaleidoswap.com/0.4/json-rpc`,
  added `https://proxy.kaleidoswap.com/*` to manifest host permissions, and
  updated Privacy Policy and Terms of Use for public 1.0.0 release.
- **Packages** — moved to the `@kaleidoswap` npm scope (wallet engine, Liquid,
  rgb-lib-wasm) and the `kaleidoswap` 0.18 SDK.
