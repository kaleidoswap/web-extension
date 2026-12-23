# Dev tools

Local-only utilities for manual testing. **Nothing here is bundled** — the
production build only copies `public/`, never `dev/`.

## Provider playground

`provider-playground.html` is a manual test harness for the dApp providers the
extension injects: `window.webln`, `window.webbtc`, `window.bitcoin`,
`window.rgb`, and `window.nostr` (NIP-07). It has a button for every provider
method, a live log
of calls/results/errors (including `err.code`), a provider-presence indicator,
and an iframe-isolation check.

### Run it

```bash
pnpm build            # build the extension
pnpm playground       # serve dev/ at http://localhost:8088  (PORT=3001 to override)
```

Then:

1. Load the unpacked `dist/` in Chrome (`chrome://extensions` → Developer mode →
   Load unpacked) and **unlock the wallet**.
2. Open <http://localhost:8088>. It must be served over `http://localhost` — the
   content script only injects on http(s) pages, and the wallet only accepts dApp
   requests from https or http-localhost origins. Opening the file via `file://`
   won't get the providers.
3. Click `enable()` / `connect()` to approve the origin, then exercise methods.

### Handy checks

- **Zaps show an amount** — pick kind `9734`, set a zap amount, `signEvent()`;
  the confirmation popup should show `⚡ N sats` + recipient.
- **DM decrypt is silent** — `getPublicKey()` → "use my pubkey" → `nip04/nip44
  round-trip`. Encrypt prompts; decrypt does not (for a connected site).
- **Iframe isolation** — "iframe isolation check" should report every provider as
  `undefined` inside the iframe (the `all_frames:false` fix).
- **RGB over Lightning** — needs an RLN-backed RGB wallet (node-less RGB-L1
  reports `METHOD_NOT_SUPPORTED`). `makeLnInvoice()` with an asset id prompts and
  returns a BOLT11 carrying the asset; paste a counterparty's asset invoice into
  `payLnInvoice()` and check the popup shows asset, units and the sats carried.
- **RGB mint → receive → send** — `rgb.enable()`, fund `getAddress()`, then
  `issueAsset()` (NIA; uda/cfa should reject as unsupported). The issued asset id
  auto-fills the asset field; `blindReceive()` from a second profile, paste its
  invoice into `sendAsset(invoice)`, and watch `transferReceived`/`transferSettled`
  arrive after subscribing (background polls ~1/min).

## Motion gallery

`motion.html` shows every animated piece of the wallet in each of its states:
the lock tile, the FlowVisual kinds, the QR sweep, and prototypes that are not
wired into the app yet. Click a tile to replay a one-shot animation.

```bash
pnpm dev              # Vite dev server
```

Then open <http://localhost:5173/dev/motion.html>.
