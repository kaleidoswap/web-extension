<p align="center">
  <img src="public/kaleidoswap-pictogram.svg" width="96" height="96" alt="KaleidoSwap logo" />
</p>

<h1 align="center">KaleidoSwap Extension</h1>

<p align="center">
  <strong>A multi-layer Bitcoin wallet for the browser: on-chain, Lightning, RGB, Liquid, Spark and Arkade in one extension</strong>
</p>

<p align="center">
  <a href="https://github.com/kaleidoswap/web-extension/actions/workflows/ci.yml"><img src="https://github.com/kaleidoswap/web-extension/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <a href="https://chromewebstore.google.com/detail/kaleidoswap/pldmplalbmdfhjinohkeloepmhopjlcg"><img src="https://img.shields.io/badge/Chrome%20Web%20Store-Install-4285F4?logo=googlechrome&logoColor=white" alt="Chrome Web Store" /></a>
</p>

<p align="center">
  <a href="#install">Install</a> •
  <a href="#features">Features</a> •
  <a href="#supported-browsers">Browsers</a> •
  <a href="#getting-started">Build from source</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#web-apis-for-dapps">Web APIs</a> •
  <a href="#testing">Testing</a> •
  <a href="#contributing">Contributing</a>
</p>

---

## Install

- **Chrome Web Store**: [Install KaleidoSwap](https://chromewebstore.google.com/detail/kaleidoswap/pldmplalbmdfhjinohkeloepmhopjlcg) (Chrome, Brave, Arc, Edge, and other Chromium browsers).
- **GitHub Releases** (when available). Download the project's `.zip`, `.sha256` and `.zip.asc` from the [same release](https://github.com/kaleidoswap/web-extension/releases). Check the build attestation and signature before loading the extension.

```bash
gh attestation verify kaleidoswap-extension-v1.0.3.zip --repo kaleidoswap/web-extension
gpg --import release-keys/kaleidoswap-release-signing-key.asc
gpg --verify kaleidoswap-extension-v1.0.3.zip.asc kaleidoswap-extension-v1.0.3.zip
```

The release signing key fingerprint is
`696F 19C9 DA0A DBE8 B38E 5346 E007 BFF0 5941 433B`.
The same key verifies earlier release signatures.

## Overview

The KaleidoSwap Extension is a Manifest V3 browser extension that gives one
seed phrase a wallet on several Bitcoin layers at once. Each layer is a
protocol adapter behind a common interface; the popup shows aggregated
balances, a unified activity feed, and deposit / withdraw / swap flows that
route between layers. Web pages get WebLN, WebBTC, Nostr (NIP-07) and RGB
providers so dApps can ask the wallet to pay, sign, or receive.

It is built with React, TypeScript and
[`@kaleidoswap/wallet-engine`](https://www.npmjs.com/package/@kaleidoswap/wallet-engine),
with protocol SDKs for Spark, Arkade, Liquid and RGB.

## Features

### Accounts

- **Bitcoin on-chain and RGB-L1**: node-less RGB wallet (`rgb-lib` compiled to
  WebAssembly) for BTC, RGB fungible assets, and UDA/CFA collectibles, with
  blinded receives, consignment tracking, and optional encrypted VSS cloud
  backup. New RGB-L1 accounts default to Bitcoin mainnet. You can switch networks in settings.
- **Spark**: mainnet by default — Spark payments, Lightning, Flashnet swaps, and
  USDB
- **Arkade**: mainnet by default — Ark virtual UTXOs with automatic boarding
  and Intents-based Lightning routing
- **Liquid**: mainnet by default — L-BTC and Liquid assets through LWK with
  Waterfalls quick-sync
- **Lightning**: Nostr Wallet Connect (NWC) and LND connections, Lightning
  Address, LNURL-pay / withdraw / auth
- **RGB Lightning** & **Bark**: test-network support for RGB Lightning Node
  channels and Bark (Second) Ark accounts

### Wallet

- Unified dashboard with fiat conversion, activity feed across every layer
- Deposit and withdraw with cross-layer route resolution; maker swaps between
  layers and assets
- Password or **passkey** (WebAuthn PRF) unlock; Argon2id hashing, AES-GCM
  encrypted seed, session caching that survives service-worker restarts
- Nostr identity (NIP-06) with NIP-46 remote signing and NWC pairing
- Encrypted backup and restore, optional remote (VSS) backup
- `bitcoin:` / `lightning:` link handling, QR scanning, nine UI languages

### Design

- Dark glass UI built with Tailwind CSS 4 and Radix UI primitives
- Accessibility checked with axe in the browser suite (see
  [docs/accessibility.md](docs/accessibility.md))

## Supported browsers

| Browser | Status |
| --- | --- |
| Chrome / Chromium (MV3) | Primary target |
| Firefox 121+ | Supported; build with `TARGET_BROWSER=firefox` |

## Getting started

```bash
corepack enable          # pnpm, version pinned in package.json
pnpm install
pnpm build               # production build → dist/
```

Load `dist/` as an unpacked extension (`chrome://extensions` with Developer
mode, or `about:debugging` in Firefox). For development:

```bash
pnpm build:dev           # source maps, localhost host permissions
pnpm watch:dev           # rebuild on change
pnpm dev                 # Vite dev server for popup UI work only
```

Copy `.env.example` to `.env.local` to set optional build-time keys and the
wallets used by the integration suites. No variable is required for a plain
build. To grant a custom maker host during local development, set
`DEV_MAKER_ORIGIN` to an HTTPS origin in `.env.local` and use `pnpm build:dev`.
Production builds and Store packages ignore this setting.

## Architecture

```
.
├── manifest.json                 # MV3 manifest (name, hosts, CSP); dist/ copy is derived per build
├── build-scripts.js              # esbuild: service worker, content script, injected providers
├── vite.config.ts                # popup bundle, legal pages, dist manifest per channel/browser
├── vite.confirmation.config.ts   # confirmation popup bundle
├── scripts/                      # check:* gates, QA sweep, release packaging
├── src/
│   ├── main.tsx / App.tsx        # popup entry and view routing
│   ├── background-protocol.ts    # MV3 service worker entry
│   ├── background/               # worker modules: accounts, messages, routes, confirmations,
│   │                             #   maker swaps, Arkade intents, NWC/LND, permissions, VSS, session
│   ├── content.ts                # page ↔ worker bridge, bitcoin:/lightning: link interception
│   ├── injected.ts               # window.webln / webbtc / nostr / bitcoin / rgb providers + window.kaleidoswap
│   ├── confirmation-popup/       # transaction approval window
│   ├── protocols/
│   │   ├── base/                 # IProtocolAdapter, lazy adapter loading
│   │   ├── manager/              # ProtocolManager: multi-account orchestration
│   │   ├── rgb/  rgb-l1/         # RGB Lightning Node adapter; node-less RGB-L1 (wasm)
│   │   ├── spark/  arkade/  bark/  liquid/
│   │   ├── nostr/  nwc/          # identity, NIP-46, NWC service and client
│   │   └── types/                # shared message and protocol types
│   ├── components/               # popup screens (Dashboard, Deposit, Withdraw, Swap, Activity,
│   │                             #   Settings, Onboarding…) and feature folders; ui/ = primitives
│   ├── hooks/                    # data, polling, swap and withdraw hooks
│   ├── lib/                      # config, wallet crypto, transfers, portfolio, swap, QR, runtime
│   ├── store/                    # Zustand store and slices
│   ├── i18n/                     # locales/ (i18next) and static/ (DOM strings)
│   └── types/                    # global and wallet types
├── tests/                        # Playwright e2e (root), unit/ (Vitest), integration/, integration-e2e/
├── docs/                         # dApp provider API, accessibility, security notes, legal texts
└── public/                       # icons, logos, bundled licenses
```

The build produces three bundles: the popup (Vite, IIFE for MV3 CSP), the
service worker plus content and injected scripts (esbuild, single-file worker
as MV3 requires), and the confirmation popup (Vite). Protocol SDKs that ship
WebAssembly are copied by the esbuild plugins in `scripts/`.

## Scripts

| Command | Description |
| --- | --- |
| `pnpm build` / `pnpm build:dev` | Production / development build into `dist/` |
| `pnpm watch` / `pnpm watch:dev` | Rebuild all bundles on change |
| `pnpm type-check` | `tsc --noEmit` on `src/` |
| `pnpm check:test-types` | Type ratchet for `tests/` |
| `pnpm lint` / `pnpm lint:fix` | ESLint, zero warnings allowed |
| `pnpm format` / `pnpm format:check` | Prettier |
| `pnpm check:i18n` | Translation completeness report |
| `pnpm check:tokens` | No raw colors outside the design tokens |
| `pnpm check:licenses` | Dependency license allowlist |
| `pnpm check:bundle-size` | Enforce `bundle-budget.json` on `dist/` |
| `pnpm check:prod-manifest` | No dev-only hosts or beta metadata in a store build |
| `pnpm test:unit` / `pnpm test:unit:watch` | Vitest |
| `pnpm test` / `pnpm test:headed` / `pnpm test:ui` | Playwright e2e (builds first) |

Build variables: `TARGET_BROWSER=firefox` keeps the Firefox manifest keys;
`TARGET_CHANNEL=store` produces a Chrome Web Store / AMO package (plain
"KaleidoSwap" name, no pinned `key`). Any other build is a sideloaded beta.

## Web APIs for dApps

The content script injects these providers into every top-level HTTPS page
(and localhost). Every funds-touching call opens the confirmation popup, and
users can restrict an origin to specific capabilities.

| Provider | Standard |
| --- | --- |
| `window.webln` | WebLN: `enable`, `getInfo`, `makeInvoice`, `sendPayment`, `signMessage`, `keysend` |
| `window.webbtc` | WebBTC: addresses, PSBT signing, BIP-322 messages |
| `window.nostr` | NIP-07: `getPublicKey`, `signEvent`, NIP-04 / NIP-44 encryption |
| `window.rgb` | RGB assets: issue, receive, send, track transfers ([docs/dapp-rgb-provider.md](docs/dapp-rgb-provider.md)) |

The generic keys above go to whichever wallet is injected first: with another
wallet installed, `window.bitcoin` or `window.webln` may be theirs. The same
providers are always reachable under `window.kaleidoswap`
(`{ isKaleidoSwap, webln, webbtc, bitcoin, rgb, nostr }`), which the page cannot
replace. It is announced with the `kaleidoswap:ready` event, which is not sent
when something else defined `window.kaleidoswap` first.

`webln.signMessage` signs the raw message in the LND `signmessage` format
(zbase32, public key recoverable) with a key unique to the requesting origin:
one site always sees the same key, and different sites see unrelated keys.
`webln.verifyMessage` recovers the key from the signature.

## Testing

```bash
pnpm test:unit                            # Vitest unit suite
pnpm test                                 # build + Playwright e2e in Chromium
pnpm exec playwright test --grep @smoke   # boot-and-paint smoke subset
```

Integration suites that drive live networks are env-gated and need funded
test wallets; see `tests/integration/README.md` and
`tests/integration-e2e/README.md`.

## Security model

| Concern | Approach |
| --- | --- |
| **Unlock** | Password (Argon2id) or passkey (WebAuthn PRF); verified in the popup, never in a page context |
| **Seed** | AES-GCM encrypted at rest; session key in `chrome.storage.session`, mnemonic only in worker memory |
| **Service worker** | Encrypted session backup survives MV3 restarts; queued operations serialize WASM access |
| **dApp providers** | Origin-scoped permissions and capabilities; confirmation popup for every spend or signature |
| **Hosts** | Explicit allowlist in the manifest; localhost is optional and granted on first self-hosted connect |

Storage isolation, passkey wallets and the dependency license audit are
documented under [docs/security](docs/security). To report a vulnerability,
see [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the CI gates, and the pull
request flow, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community
standards. Releases are tracked in [CHANGELOG.md](CHANGELOG.md).

## Legal & support

- [Privacy Policy](https://kaleidoswap.com/privacy)
- [Terms of Use](https://kaleidoswap.com/terms)
- General support: **support@kaleidoswap.com**
- Security disclosures: [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE) © [KaleidoSwap](https://kaleidoswap.com)
