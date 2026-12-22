# Integration-e2e tests — real extension UI, faucet-funded, live networks

These suites drive the **real extension popup** (import onboarding, Deposit,
Withdraw, Activity/history) with Playwright, against **real funds** on RGB-L1
(mutinynet/signet), Liquid (testnet), Arkade (signet/mutinynet) and Spark
(regtest). They are the live-UI counterpart to `tests/integration/` (which
hits the same kind of live networks but drives the SDK/adapters directly,
never the popup).

Two faucet models are used, depending on the protocol's SDK:

- **Node faucet** (RGB-L1, Liquid) — the faucet is test infrastructure driven
  directly via the SDK in Node (`helpers/faucet.ts`), because rgb-lib-wasm and
  lwk run cleanly headless. See "The faucet model" below.
- **In-browser faucet** (Spark, Arkade) — the faucet is itself a real popup,
  because those SDKs are browser-first. See "In-browser faucet" below.

Run these optional tests with `pnpm test:integration-e2e`. The command
builds the extension before starting Playwright. Enable only the suites
you intend to run.

## The faucet model

Each protocol has one **persistent, pre-funded faucet wallet** (its own
mnemonic, from env). The faucet is not a UI actor — it's test infrastructure,
connected directly via the `@kaleidoswap/wallet-engine` SDK
(`tests/integration-e2e/helpers/faucet.ts`), the same adapter classes
wallet-engine's own `test/integration/` suites use.

Per test run:

1. Fresh, single-use Alice + Bob mnemonics are generated (never persisted).
2. Alice is onboarded in the extension via the real **Import Wallet** flow,
   opens the real **Deposit** screen, and the faucet sends her test funds
   on-chain (SDK-side — instant, no manual faucet form).
3. Alice's balance is confirmed to have arrived (polled via the SDK, reading
   the same chain state the popup reflects).
4. Bob is onboarded the same way, and Alice **withdraws** a specific amount
   (not the full balance — see "Known limitations" below) to Bob's address
   through the real **Withdraw** screen — a P2P transfer that exercises both
   the Withdraw flow and Bob's deposit-detection.
5. Bob **withdraws** most of what he received back to the faucet's own
   address. This final withdraw *is* the fund-recovery step — there's no
   separate cleanup script. Only the faucet needs occasional manual top-up
   (plus the small per-hop headroom each run leaves behind, see below);
   Alice/Bob are single-use and never touched again after the run.

Alice and Bob are two genuinely separate browser profiles/extension
installs (`launchSecondaryExtensionContext()` in
`tests/fixtures/extension.ts`), not two popups in the same context —
`chrome.storage.local` is shared per extension install, not per tab, so a
second popup in the same context would just reopen the first wallet.

## In-browser faucet (Spark & Arkade)

The Spark (`@buildonspark/spark-sdk`) and Arkade (`@arkade-os/sdk`) SDKs are
**browser-first**: they persist wallet/leaf state in IndexedDB, drive
settlement over SSE (`EventSource`), and run background settle-poll loops. A
short-lived Node faucet therefore **can't reliably spend** their L2 balances
— Spark's claimed leaf balance doesn't reconstruct from the seed on a fresh
headless reconnect, and Arkade's Node-side coin selection can't spend a
settled VTXO. (Both were verified empirically; see the spec headers.)

So for these two protocols the faucet is **itself a real extension popup** —
a third wallet, in its own `launchSecondaryExtensionContext()`, driven through
the actual Deposit/Withdraw UI (`helpers/popup-faucet.ts`). Every L2 operation
runs in the browser, where the SDKs are designed to work (and are
device-proven). Per run:

1. The faucet popup imports the single `FAUCET_MNEMONIC_B64` seed and reads its own receive address from
   the real Deposit screen (`sparkrt1…` / `tark1…`).
2. A fresh, single-use Alice popup imports and reads her deposit address.
3. The faucet **Withdraws** to Alice through the real Withdraw UI — an instant
   Spark-to-Spark (`sparkrt1`) / Ark-to-Ark (`tark1`) transfer that auto-routes
   from the faucet's Spark/Arkade account by destination address type.
4. Alice **Withdraws** everything back to the faucet — the sweep-back is the
   fund recovery. (No Bob hop: the L2 round-trip through two popups already
   exercises Deposit + Withdraw + balance sync.)

These suites need a build with the account defaulted to the test network
(`VITE_SPARK_DEFAULT_NETWORK=regtest` / `VITE_ARKADE_DEFAULT_NETWORK=signet`),
same pattern as Liquid — the extension defaults both to mainnet otherwise.

## Funding the faucet wallets

- **RGB-L1 (mutinynet/signet)** — send mutinynet BTC to the faucet wallet's
  on-chain address via <https://faucet.mutinynet.com>.
- **Liquid (testnet)** — send L-BTC to the faucet wallet's Liquid testnet
  address via any Liquid testnet faucet (no automatable endpoint is codified
  in this repo — top up manually, the same way wallet-engine's own Liquid
  testnet suite documents).
- **Arkade (signet/mutinynet)** — fund the faucet's `tark1…` address via the
  Arkade signet faucet (the mutinynet.arkade.sh playground sends VTXOs to
  `tark1` addresses). Read the address from the faucet popup's Deposit screen
  (Arkade chip), or derive it with the ArkadeAdapter.
- **Spark (regtest)** — send regtest BTC to the faucet's on-chain single-use
  deposit address via the Spark regtest faucet, then let the wallet claim it
  (`sweepSparkL1Deposits`, run on unlock and on the Deposit screen). The
  browser wallet persists the claimed leaf in IndexedDB.

Each suite asserts the faucet has at least 2x the per-run funding amount
before doing anything, and fails with a clear message (not a network error)
if the faucet is dry.

## RGB-L1 faucet under the hood

The RGB-L1 faucet helper (`tests/integration-e2e/helpers/faucet.ts`) uses the
same **wasm** adapter the extension itself ships (`RgbLibWasmAdapter` /
`@utexo/rgb-lib-wasm`) rather than wallet-engine's native `RgbLibWdkAdapter`
— no C toolchain or extra devDependency needed. It polyfills IndexedDB with
`fake-indexeddb` (already a devDependency, used the same way in
`tests/unit/rgb-l1-wasm.spike.test.ts`) and instantiates the wasm module from
its packaged bytes, mirroring `src/protocols/rgb-l1/wasm-loader.ts` (the
extension's own host-loader for this adapter).

## Running

```bash
cp .env.example .env
#   … fill in FAUCET_MNEMONIC_B64 — one seed backs every suite …
pnpm build
pnpm test:integration-e2e
```

Each suite is gated by its own flag and skipped via `test.skip(...)` otherwise
(no failing assertions). The Spark/Arkade suites additionally need their
build-time network override, so run them like:

```bash
# Arkade (signet)
ARKADE_INTEGRATION=true VITE_ARKADE_DEFAULT_NETWORK=signet \
  FAUCET_MNEMONIC=... pnpm test:integration-e2e -- arkade-deposit-withdraw.spec.ts

# Spark (regtest)
SPARK_INTEGRATION=true VITE_SPARK_DEFAULT_NETWORK=regtest \
  FAUCET_MNEMONIC=... pnpm test:integration-e2e -- spark-deposit-withdraw.spec.ts
```

Gates: `RGB_L1_INTEGRATION` / `LIQUID_INTEGRATION` / `ARKADE_INTEGRATION` /
`SPARK_INTEGRATION` / `BARK_INTEGRATION`, each `=true`.

## bark in the service worker (signet)

`bark-service-worker.spec.ts` is the odd one out: it drives no popup UI and
needs no faucet wallet. It connects the BARK account inside the real MV3
service worker against `ark.signet.2nd.dev`, because that is the only place
three things can be proved together — esbuild resolving `@secondts/bark` to
its glue, the packaged wasm loading through `chrome.runtime.getURL`, and the
`Window` alias bark needs before it can open IndexedDB in a worker.

```bash
# A fresh seed is generated per run; the wallet is empty and that is fine.
BARK_INTEGRATION=true pnpm test:integration-e2e -- bark-service-worker.spec.ts

# With a funded signet seed it also covers the mailbox recovery scan: a fresh
# profile has no IndexedDB, so any balance came back from the Ark server.
BARK_INTEGRATION=true BARK_TEST_MNEMONIC="…twelve words…" \
  pnpm test:integration-e2e -- bark-service-worker.spec.ts
```

Fund a bark wallet from <https://signet.2nd.dev> (GitHub sign-in): paste the
wallet's `tark1…` address and the sats arrive as a VTXO, with no boarding step
and no 10 000-sat board minimum.

## USDT (BFA) from the Mutinynet RGB faucet

`faucet-bfa-claim.spec.ts` claims the faucet's on-chain USDT, a BFA asset,
for a fresh wallet: no seed and no BTC, since a witness receive lets the faucet
pay for the output. The faucet's mints are checked against a bridge stub on
Ethereum Sepolia, so build with that chain first. The faucet's public site is
behind a browser challenge, so the claim is a command you provide: it gets the
invoice and the asset id, logs in to the faucet and prints its
`claim HTTP/1.1 <status> <body>` response.

```bash
VITE_RGB_L1_EVM_CHAINS='{"mutinynet":{"11155111":{"rpcUrl":"https://ethereum-sepolia-rpc.publicnode.com","minMintLockBlocks":10,"maxMintLockBlocks":100000}}}' \
  pnpm run build:dev
FAUCET_BFA_CLAIM=/path/to/claim FAUCET_BFA_ASSET=rgb:rHl0WnFw-o_q5Ms6-iBo5mbV-v4V_Wmg-_UY93Ya-fQLQ7Vo \
  npx playwright test -c tests/integration-e2e/playwright.config.ts faucet-bfa-claim.spec.ts
```

## Funded swap and RLN Lightning popup suites

Three additional suites cover live settlement paths that the SDK-only tests do
not:

- `flashnet-live-popup-swap.spec.ts` drives BTC → USDB through the Flashnet
  popup quote/review/confirm screens, waits for the authoritative user-swap
  record and balance deltas, searches the visible Activity list, then reverses
  the exact received USDB to BTC.
- `rln-maker-live-popup-swap.spec.ts` connects the popup to a direct RLN,
  proves an active maker pair and bilateral BTC/RGB channel liquidity, executes
  BTC → RGB, verifies the settled taker record/balances/Activity, then executes
  the exact RGB output back to BTC.
- `rln-lightning-live-popup.spec.ts` runs two isolated extension profiles
  against two distinct RLN identities. Each popup creates an amount-bound BTC
  BOLT11 and the other popup pays it. Both node histories, both balance deltas,
  and both visible Activity rows are asserted. Equal principal in the reverse
  direction is the cleanup; routing fees remain.

They are opt-in and have dedicated entry points:

```bash
FLASHNET_POPUP_INTEGRATION=true FLASHNET_MNEMONIC=... \
  pnpm run test:integration-e2e:flashnet-live-popup

RLN_SWAP_INTEGRATION=true RLN_PRIMARY_NODE_URL=... \
  RLN_PRIMARY_BISCUIT=... RLN_SWAP_ASSET_TICKER=... \
  pnpm run test:integration-e2e:rln-maker-swap

RLN_LIGHTNING_INTEGRATION=true \
  RLN_PRIMARY_NODE_URL=... RLN_PRIMARY_BISCUIT=... \
  RLN_COUNTERPARTY_NODE_URL=... RLN_COUNTERPARTY_BISCUIT=... \
  pnpm run test:integration-e2e:rln-lightning
```

`RLN_MAKER_URL` overrides the signet maker default for either RLN suite.
Amounts/timeouts can be tuned with `FLASHNET_SWAP_AMOUNT_SATS`,
`RLN_SWAP_AMOUNT_SATS`, `RLN_LN_AMOUNT_SATS`,
`FLASHNET_SETTLEMENT_TIMEOUT_MS`, and `RLN_SETTLEMENT_TIMEOUT_MS`.

Live infrastructure requirements are deliberate:

- Flashnet currently runs on Spark mainnet. Use a dedicated, low-balance test
  wallet funded with enough Spark BTC for the amount plus fees and with access
  to a non-zero BTC/USDB pool.
- The maker/RLN node must have one usable selected-asset channel with outbound
  BTC, inbound BTC capacity, and remote RGB liquidity. The primary purchase
  creates the local RGB balance used for the reverse cleanup. The suite fails
  separately for an unreachable/unauthorized node, a missing maker pair, a
  missing channel, and each required zero-liquidity direction.
- The Lightning suite needs two distinct nodes, or two distinct authenticated
  tenants at one hosted endpoint. Both need usable inbound and outbound
  Lightning liquidity. Channel buying/LSP behavior is not tested; provisioning
  those channels is a prerequisite.

Node URLs and Biscuit/JWT values are inserted into the real Settings connection
screen over a browser-debug command, then the real Connect button is clicked.
All three funded specs explicitly disable trace, screenshot, and video recording
so the resulting artifacts omit credential entry. Keep test data private.
Never put funded credentials in `VITE_*` variables, which ship in the extension.

For faucet tests, set `FAUCET_MNEMONIC_B64` or `FAUCET_MNEMONIC` locally.
The base64 value takes precedence. Both forms contain the same sensitive
data. Use a disposable test-network wallet and fund each selected network.

## Known limitations

- **The default Liquid esplora endpoint (`waterfalls.liquidwebwallet.org`,
  `src/lib/config.ts`) may not be reachable from every environment.** It's
  the same host both the extension itself and `LIQUID_ESPLORA_URL`'s default
  in this test suite point to. If the Liquid suite hangs indefinitely on the
  Deposit screen after selecting the Liquid destination chip (no error, just
  never resolves) with no other symptom, check connectivity to that host
  first — a public fallback that's reachable more broadly is
  `https://blockstream.info/liquidtestnet/api` with `LIQUID_WATERFALLS=0`.
  **Prefer waterfalls wherever it IS reachable**: its server-side quick-sync
  scans in well under a second, vs 12-17s per plain-Esplora gap-limit scan.
- Repeated full scans can exhaust a public indexer's request quota. Wait
  for the quota to reset or select an appropriate testnet indexer.
- **The extension defaults Liquid to *mainnet*.** The popup's own Liquid
  account (separate from the SDK-side faucet helper) defaults to mainnet
  (`DEFAULT_LIQUID_NETWORK` in `src/lib/config.ts`), so without an override
  the popup generates *mainnet* addresses that the testnet faucet rejects
  ("Expected a testnet address but got a mainnet one"). Build the extension
  with **`VITE_LIQUID_DEFAULT_NETWORK=testnet`** so the popup and faucet agree
  on the network — the `test:integration-e2e` npm script's `pnpm run build`
  reads it via the vite/esbuild define blocks. Production builds (which don't
  set it) stay on mainnet. To run the Liquid test locally, use
  `VITE_LIQUID_DEFAULT_NETWORK=testnet LIQUID_INTEGRATION=true LIQUID_WATERFALLS=0 pnpm run test:integration-e2e -- liquid-deposit-withdraw.spec.ts`.
- **"Max" doesn't work for these sends.** Clicking Max on the Withdraw screen
  fills 100% of the available balance, but the transaction then needs
  balance+fee — it fails "Insufficient bitcoin funds" by exactly the fee
  amount (observed ~335 sats) no matter how much is funded. Both specs use
  `WithdrawPage.fillAmount(sats)` with explicit headroom instead of
  `clickMax()`. This looks like a real product bug in the Max calculation
  for on-chain BTC sends, worth reporting/fixing separately — these tests
  work around it rather than fix it.
- **The popup's own balance sync is independent of any out-of-band SDK
  check.** Confirming a deposit arrived via the faucet helper's SDK reader
  does NOT mean the popup itself has picked it up — it has its own RGB-L1/
  Liquid connection with separate sync state. `DashboardPage.clickRefresh()`
  (called a few times with a short wait between, see both specs) forces the
  popup to catch up before Withdraw's Review Payment button will enable.
- **`page.reload()` does not return to the dashboard.** The extension's
  navigation state persists across a reload — reloading mid-Deposit just
  re-renders the Deposit screen. Use `DashboardPage.returnToDashboard()`
  (clicks the header back arrow / switches bottom-nav tabs as needed)
  instead.
- **On-chain confirmation time varies noticeably** on mutinynet/testnet —
  seen anywhere from ~90 seconds to several minutes for the same operation.
  Balance-confirmation waits are set generously (8 minutes) and per-test
  timeouts to 20 minutes to accommodate this; a run can legitimately take
  that long.
- Activity rows still have no per-row test id in kaleido-ui, so live settlement
  specs search the real Activity filter by the authoritative payment hash/swap
  id and assert the resulting direction/ticker. Confirmation is independently
  proven from the product adapter's settled history before the UI assertion.
- Serial (`workers: 1`), like the default extension Playwright suite —
  persistent Chromium profiles are more stable run one at a time.

## Security

- `.env` is git-ignored — never commit mnemonics, even test ones.
- Use throwaway, test-network-only seeds for the faucet wallets. Never a
  mainnet mnemonic.
- The live Flashnet test uses Spark mainnet. Use a dedicated low-balance
  test wallet, protect `FLASHNET_MNEMONIC` and never reuse a personal wallet.
- Alice/Bob mnemonics are generated fresh in-memory per run and never written
  to disk.
