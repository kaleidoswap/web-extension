# RGB on-chain request management

The receive screen lists only unarchived, unexpired, unused invoices in the connected wallet/network and offers explicit creation or reopening of the original invoice. It has no archive/history toggle or backup panel. Full request management remains in the UTXO-management screen. Pending/confirming requests are never archived; failed/cancelled requests have an advanced, confirmed permanent deletion action. A successful fail/delete call is verified by rereading the wallet before reporting success.

The background owns a per-mnemonic-fingerprint/per-network registry. It stores original invoice text and receive parameters, never blinding secrets. Network switches serialize with creation and request mutations. UI mutations include the scope they were displayed under; changing wallet/network rejects them. Transfer status remains authoritative. Missing transfers are marked unknown, not available for sharing. Expiry stops sharing but does not imply that an allocation has been released.

The installed WASM requires the camelCase `AssetFilter` enum (`noAsset` / `{ id }`); the loader adapts the engine’s legacy asset-id/null arguments without bypassing its serialized WASM queue. The installed engine already lists all RGB asset buckets when `listTransfers()` is called without an asset. Original `invoiceString`/`invoice_string` is recovered from raw transfers when the wallet backup supplies it. For older records without that field, history/cancel remain available but no replacement URI is synthesized. Extension-only archive preferences are local UI metadata and are not included in the engine's encrypted wallet backup.

Available/incoming/reserved L1 balances are shown separately. Reserved L1 allocations are not Lightning liquidity. UTXO listing preserves `pendingBlinded` (omitted by the installed engine's normalized listing), links reservations to their receive outpoint, and keeps allocation IDs readable. Send review/status use RGB network marks and display contract identity/network. Send progress follows matching transfer state, never a batch index alone.

Synchronization shows elapsed time and the last successful explicit request refresh, without an invented percentage. The raw refresh adapter exposes per-transfer failures as well as thrown indexer errors. Backup status lives only in Settings → RGB backup; receive, send-status and asset-detail screens show no backup panel.

## Validation

- Unit: `pnpm exec vitest run --config vitest.config.ts tests/unit/rgb-receive-requests.test.ts`
- Browser with deterministic wallet responses: `pnpm exec playwright test tests/rgb-receive-requests.spec.ts` (reuse/cancel/archive, distinct incoming/settled states, keyboard focus, 200% text and scoped axe).
- Opt-in real WASM/indexer: `RGB_REQUESTS_LIVE=1 pnpm exec playwright test tests/rgb-requests-live.spec.ts`. Generates a disposable unfunded wallet, creates a witness receive, exports encrypted state, imports the same wallet in a fresh browser profile, restores the backup, cancels and deletes the request. Cloud backup DNS is blocked, profiles are removed, and no sats/assets are sent. This verifies pending receive state restoration, not recovery of funded assets or cloud availability.

Dashboard health now tracks RGB_L1 independently from the RGB Lightning node. On-chain balance timeouts no longer mark Lightning unavailable or reuse its label; disconnected-node errors are ignored. Dashboard health/network regression suites: 27 tests passed.

## Sharing, invoice identity and amount selection

- QR and copy require a successful `refresh(true)` started for the current selection. A selection revision invalidates older in-flight responses; selecting a request during a running sync queues a fresh sync. Cached reads, failed syncs, and an earlier selection cannot authorize sharing. Newly generated requests use the same gate.
- Pasting a concrete invoice while an RGB asset is selected no longer silently changes the contract. The destination flow reports a blocking error; review independently shows it in red and disables signing. Starting from generic Bitcoin Send still permits invoice-driven RGB selection. An asset-less invoice preserves the selected RGB contract.
- Receive uses one always-visible amount field, without any/fixed cards. Optional blank values let the sender choose; entered values must be positive. A concrete RGB asset in witness mode still requires a positive amount. The same presentation applies to generic receive, including fiat entry. Existing labels and errors are covered by the eight static translation catalogs.
- The receive picker includes `Any RGB asset` when RGB L1 is connected. This is a UI choice, never a contract ID passed to the engine. It opens the existing asset-less receive flow and is excluded from owned-contract choices. List, detail and send review label invoices without an asset explicitly.
- Without an asset ID the adapter forwards `Assignment::Any`. An asset-less witness invoice may omit the amount. When a specific asset is selected, the witness form requires a positive amount.
- **Max is unchanged**: Withdraw already reads `spendable` (or `available`, never `total`) and feeds that to Max and the available row. A regression test proves incoming/reserved balances do not increase Max, including zero-spendable cases.

Additional browser scenarios cover sync held in flight, selection during an older sync, the any-asset picker, fixed zero amount, and witness amount options. The review rendering test checks the red mismatch error and disabled signing. These checks do not perform a funded send or establish a lifetime validity guarantee for an invoice after its most recent sync.

## Opt-in funded roundtrip and restore

Run the packaged extension on **Mutinynet** using the directory extracted from the Store ZIP. The test creates two private Chromium profiles and prints the issuer’s testnet deposit address. Fund that address with 42,000 Mutinynet sats. The issuer funds the receiver, creates a test asset, and sends 100 of its 1,000 units through the popup. The receiver returns 40. The test checks both spendable balances (60 and 940) and restores the receiver’s 60 units and original invoice into a third, clean profile.

```sh
RGB_FUNDED_LIVE=1 E2E_ALLOW_BACKUP_SERVER=1 \
  RGB_TEST_DIST=/absolute/path/to/extracted-store-zip \
  pnpm exec playwright test tests/rgb-funded-roundtrip.spec.ts --workers=1
```

With `E2E_ALLOW_BACKUP_SERVER=1`, the receiver uploads to the live VSS server and the new profile retrieves the same revision. Omitting the flag exercises an encrypted local backup. For a live VSS check with an unfunded wallet, run `tests/rgb-requests-live.spec.ts` with `RGB_REQUESTS_LIVE=1`, the same backup flag and the extracted build path.

The funded run keeps its private profiles and recovery material under `.qa-state/rgb-funded-roundtrip` or the directory selected by `RGB_QA_STATE`. Keep this directory private. Resume with the same state and extracted build path. Reconcile any previously attempted send before signing again. To spend from an existing dedicated Mutinynet QA profile, supply `RGB_QA_SOURCE_PROFILE` and its `EXT_PASSWORD`. The profile must use the same extension ID as the loaded build.

Verify that a fresh profile can recover the received asset, its balance and
the original invoice. A local restore covers only the tested network and asset
schema. Verify cloud recovery, hardware authentication and spending from the
restored wallet separately.

### Automatic VSS backup and server changes

Run the onboarding and settings tests against the extracted Store ZIP and two authenticated VSS servers on loopback. Give each server its own database. The 0.5.0 run used `lightningdevkit/vss-server` at `88a5703496386465556d920dccf49512296c53d0`. Install OpenSSL on the test machine. The tests put a temporary TLS endpoint in front of each server and verify the browser reaches both before onboarding. They record operation names, timestamps and response codes. A fresh test wallet needs no funds.

```sh
RGB_TEST_DIST=/absolute/path/to/extracted-store-zip \
  VSS_QA_PRIMARY_URL=http://127.0.0.1:8080/vss \
  VSS_QA_SECONDARY_URL=http://127.0.0.1:8081/vss \
  RGB_VSS_FIRST_QA=1 RGB_VSS_SWITCH_QA=1 \
  pnpm exec playwright test tests/rgb-vss-first-backup-live.spec.ts tests/rgb-vss-server-switch.spec.ts --workers=1
```

#### First Chrome permission for a custom VSS host

Use the same extracted ZIP and the same two VSS servers. This test routes `backup-permissions.test` to the second local server and opens a visible Chrome for Testing window. Each decision starts with a fresh wallet and browser profile. The test fills the custom URL under Settings → RGB → Cloud + local backup → Advanced. In the window titled `VSS QA DENY`, click **Save server** and deny Chrome's request for `backup-permissions.test`. In the next window, titled `VSS QA ALLOW`, click **Save server** and allow the same request.

```sh
RGB_TEST_DIST=/absolute/path/to/extracted-store-zip \
  VSS_QA_PRIMARY_URL=http://127.0.0.1:8080/vss \
  VSS_QA_SECONDARY_URL=http://127.0.0.1:8081/vss \
  RGB_VSS_NATIVE_PERMISSION_QA=1 \
  pnpm exec playwright test tests/rgb-vss-server-switch.spec.ts --grep 'first native Chrome permission' --workers=1
```

After denial, check that the original server still accepts a backup and the custom server receives zero VSS operations. After approval, check that Chrome grants access only to the requested origin and the custom server receives the first backup. The test reopens each profile to verify the saved server, the host permission and the remote revision.

## Receive layout

The receive surface now separates the saved-request list, creation form and selected invoice. Request rows open a focused amount/status/QR card; returning to the list does not generate an invoice or reopen the previous one. New-request controls remain prominent, while contract identity, confirmations and cleanup live under request details. Backup status is available in wallet management, outside the receive surface. RGB receive content is top-aligned; other receive routes retain their existing centering.

The QR still requires a successful sync for the current selection. Copy stays disabled until that same check succeeds. A failed refresh shows an error/retry state rather than a perpetual synchronization message. Terminal requests offer no QR or invoice copying. Returning to the receive list hides used invoices; archived history is available only from wallet management.

Browser coverage includes keyboard focus when entering/leaving details, navigation without invoice creation, refresh failure/recovery, selection races, cancellation and unused-only filtering, scoped axe, 200% text and amount validation. Screenshots can be captured with `RGB_UI_SHOTS=/absolute/output/directory pnpm exec playwright test tests/rgb-receive-requests.spec.ts`; the fixtures use simulated wallet responses and never send funds. Added copy is translated in all eight existing locales.

While the invoice is open, sequential silent polling checks for updates every 10 seconds after the previous check finishes; it never hides the verified QR or shows the sync spinner (only an explicit refresh or selection does). A browser regression leaves the QR open without pressing Refresh and verifies the automatic transition to payment detected (QR/copy removed), then received and available, without generating another invoice. These polling checks use deterministic responses, not a new funded transfer.


## Simplified receive screen

- Only shareable waiting invoices appear in the receive list. Incoming, received,
  expired, cancelled, failed, unknown and archived records are excluded. A request
  already open on its QR continues tracking incoming/received status until the
  user returns to the list; synchronization still gates QR and copy.
- Blinded/witness is always visible on the creation form, including when there
  are no spare UTXOs. Advanced contains expiry and editable minimum confirmations.
- Confirmations default to 3. Empty, fractional and values below 1 disable
  generation; the generation plan enforces a floor of 1 and defaults invalid
  numbers to 3. This is an explicit receive-form choice; dApp confirmation policy
  is unchanged.
- Browser regressions verify mixed-history filtering, absence of archive/backup,
  always-visible modes, confirmation validation and the actual create payload.

## Searchable RGB asset picker

The unbound receive option is labelled “New RGB asset”; this does not issue an
asset or change the asset-less invoice semantics. Existing assets retain their
inventory artwork, with an RGB fallback when artwork is unavailable. The picker
opens from a compact selected-asset button and searches ticker, name and contract
ID. Its owned-asset list has a bounded scroll area and initially renders at most
50 rows; “Show more assets” loads another 50, while search covers all entries.
Selecting an entry or pressing Escape returns focus to the trigger. Contract
references help distinguish assets with duplicate names/tickers.

A browser fixture with 120 assets covers artwork, list bounds, pagination,
search by name/contract, no results, switching back to New and keyboard focus.

## Receive mode clarity

Blinded and Witness remain visible as two selectable cards with a non-color
selection check and concise benefit labels. Blinded no longer carries an
unconditional recommendation when no receiving UTXO exists. The selected mode
explains whether the wallet must prepare a slot or the sender supplies it and
bitcoin. Technical details remain in the information sheet. Validate the flow
from unused requests through creation, shared QR, incoming and available states.

## QR network branding

Receive QR codes use local artwork for their encoded network: RGB requests,
Bitcoin addresses, Lightning invoices (including NWC and Arkade providers),
Spark, Arkade and Liquid. Bark boarding uses Bitcoin, Bark Lightning uses
Lightning, and Bark's Ark address uses the Arkade network mark. NWC connection
QRs use Nostr. Universal receive and swap/bridge QR codes retain the Kaleido
mark. The pinned kaleido-ui patch adds optional `logoSrc`/`qrLogoSrc` support
inside the existing reserved logo area; QR payloads and module geometry do not
change. Keep this patch until upstream provides the same API.

Regression checks cover local network artwork, unchanged modules, the default
Kaleido mark, Lightning-to-universal switching and the actual saved RGB QR.
The idle “Last synchronized” footer is removed; active sync and error handling
remain visible.

## Receive method choices

In By method, a method with exactly one enabled destination renders a direct
selection row, without a disclosure arrow or nested menu. This uses the enabled
route count, so unavailable alternatives do not force an extra step. Methods
with multiple destinations retain their account menu; each account displays its
network artwork and the selected row also has a checkmark and aria-pressed.
Browser coverage checks Spark/Liquid/Arkade direct rows, Bitcoin/Lightning
account icons and closing the picker after selecting a single route.

## Asset artwork and network identity

RGB protocol icons, account badges, swap selectors and QR centers use the
unmodified RGB protocol logo from rgb.info (source is
recorded in public/icons/rgb/SOURCE.md). Asset artwork remains distinct: an
owned token uses its supplied logo or ticker artwork, with the network badge
at bottom right. This applies to receive asset lists, RGB request creation,
receive headers, shared send/swap selectors and single-network asset cards.
Aggregated cards with multiple networks retain their separate network list.
Tests assert that USDT artwork is preserved with an RGB badge, that the shared
RGB icon uses the protocol logo, and that every owned RGB picker row carries
a network badge. QR geometry and encoded values remain unchanged.

## Blinded receive preparation

Blinded is the initial receive mode; explicit user mode changes are preserved.
An existing free, unallocated, unreserved colorable UTXO is reused without a
preparation transaction. If none exists, the form discloses Bitcoin UTXO creation
before the Prepare and generate invoice action. The confirmation sheet retains
the BTC amount, estimated network fee and optional advanced UTXO parameters.
After confirmation the background creates the outputs, the UI polls up to 15 times
with two-second intervals for a free slot, then generates a blinded invoice
automatically. RPC response time is additional.
A pending submit is guarded against duplicate clicks. If readiness checking
fails after creation, Retry skips creation and resumes checking/generation.
Preparation success is retained across closing/reopening this mounted sheet.
No funded transaction is part of the mocked browser tests.

## Guided receive progress

Incoming and settled receives use the dark Kaleido three-step view: transfer
identified, verification, available in wallet. The receive header has one back
action and no unrelated 1–2 setup indicator. The progress view shows RGB on-chain
and the actual request scope's network. Refresh remains available alongside it.

`amount` remains the requested invoice amount. `receivedAmount` is separately
reconciled from the incoming transfer's fungible `assignments`, summed with BigInt
and serialized as decimal base units. Neither the requested amount nor a wallet
balance delta is proof of receipt. Missing assignments, unknown precision and
unsafe numeric values do not become a guessed display amount. The original
request's amount and any raw received units remain in the expandable details.

A synchronized read can name a selected recipient. Only that known receipt's
transaction is queried on the RGB-L1 account's own configured Esplora (or its
network default). Transaction status and tip give the actual inclusive confirmation
count; calls share a 2.5 second timeout. Wrong scope, missing transaction, indexer
failure or inconsistent height produces unavailable, not zero or the required
confirmation target. The existing wallet lifecycle queue protects scope changes.
Bitcoin confirmations never transition a receipt to spendable: only rgb-lib's
Settled status does. Reaching the target while still incoming shows RGB validation
as pending. A failed wallet refresh hides the count and surfaces the retry state.

Coverage: unit tests for assignment sums, large integers, requested/received
separation, network-specific indexer selection and confirmation failures;
Playwright for 1/3 → 3/3 still validating → unavailable → settled 4/3, single back,
automatic polling, QR/copy protection, keyboard navigation, 200% text and axe.
Screenshots use disposable test data; no funded receive is required by these tests.
