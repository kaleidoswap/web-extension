# Swap environments

Swap opens on Mainnet, or on the only network the wallet's accounts use. A wallet
with test accounts switches between Mainnet and Signet in the Swap header (or in
Settings). A provider cannot switch this selection. Changing the environment or
account network destroys unsubmitted quotes and reviews; the selector is disabled
while submitting a swap.
Existing recovery and history calls remain available independently of the catalogue.

## Identity and balances

- RGB-L1 `signet` means public Bitcoin Signet; `mutinynet` remains distinct.
- The pinned Arkade deployment stored as `signet` is Mutinynet. Resolve its actual
  configured server with the same rules as connection; unknown custom servers are excluded.
- Liquid Testnet belongs to the Mutinynet maker corridor, never public Bitcoin Signet.
- RLN uses live `/networkinfo` metadata, not its saved UI label. Missing metadata,
  regtest, and generic `signetcustom` do not prove a supported environment.
- Balance inventory carries the account network and network-change timestamp from
  the beginning of its fetch. Late results from a previous network are discarded.
  Swap uses only this inventory's selected accounts; RGB BTC maker funding uses
  confirmed coins rather than pending incoming funds.

## Provider rules

| Provider               | Environment                           | Requirements                                                                                          |
| ---------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Flashnet               | Mainnet                               | Spark Mainnet account                                                                                 |
| maker-rs v2            | Mutinynet                             | Exact pinned HTTPS `/v2` deployment; both accounts in its corridor                                    |
| RGB RFQ maker          | Verified Mainnet / Signet / Mutinynet | Node and maker publish the same unambiguous network                                                   |
| Arkade Intents in swap | Current compatible maker corridor     | Verified Arkade and Lightning account environments; reviewed environment rechecked on funding/payment |

No compatible routes means an explicit empty state, not fallback to another network.
A provider that fails is named as unreachable, with a retry, not reported as having no swaps.
Custom v2 deployments and external NWC/LND accounts remain excluded until they expose
verifiable network identity. A `tbs` invoice alone cannot distinguish Signet from
Mutinynet. Plain invoice payments outside the account-to-account swap screen retain
invoice validation; no new destination identity can be inferred from an external invoice.
Spark regtest is intentionally not offered by these three environment tabs.

Background guards re-read configuration before quoting/executing Flashnet, RFQ
creation/confirmation, maker creation/funding/payment and account-to-account Intents
funding/payment. Maker submarine records retain their selected destination account
so a network change between quote and funding is rejected too. Claim/refund paths
are not disabled by this discovery policy.

## Verification

- `tests/unit/swap-environments.test.ts`: pairwise network rejection, unknown
  metadata, pinned-provider validation, Spark switch after review, custom Arkade.
- `tests/unit/swap-balance-network.test.ts`: a balance fetch that completes after
  switching networks cannot populate the new network's inventory.
- `tests/unit/arkade-maker-swap.test.ts`: reviewed environment, external wallet
  rejection, live solver revalidation, no funding before approval.
- `tests/maker-swap-ui.spec.ts`: mixed Spark Mainnet / RGB Mutinynet balances,
  all three environment tabs, discarded review and cleared amount on switching.
- Existing maker asset and swap icon Playwright suites cover review, progress,
  refund presentation and accessible controls with authoritative network fixtures.

Browser tests use stubbed responses in disposable profiles. They do not move funds
or establish live settlement/provider availability. Generic custom Signet metadata
needs an explicit chain identity before those nodes can join the Mutinynet catalogue.
