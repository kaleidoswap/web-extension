# window.rgb — RGB provider for dApps

The extension injects `window.rgb` into every top-level HTTPS page (plus
localhost), alongside `window.webln` / `window.webbtc`. It exposes the wallet's
RGB runtime — node-less RGB-L1 (wasm rgb-lib) or an RLN node, whichever the
wallet is configured with — so a dApp can issue, receive, send and track RGB
assets without running its own RGB backend.

Every funds-touching call opens the wallet's confirmation popup; users can also
restrict an origin to specific capabilities (the `issueAsset` capability gates
minting, `sendBitcoin` gates `createUtxos`, `signPsbt` gates `signPsbt`, `signMessage` gates `signMessage`,
`makeInvoice` gates the receive calls and `cancelReceive`, `trade` gates
instant offers) on the connect screen.

## Detection & connection

```js
window.addEventListener("rgb:ready", () => {
  /* provider injected */
});

await window.rgb.enable(); // connect prompt (shared with webln/webbtc)
const info = await window.rgb.getInfo();
// { ready, network, protocol: "RGB_L1" | "RGB_LN" | null, methods: [...] }
```

After a reload, restore the connection without a prompt:

```js
if (await window.rgb.isEnabled()) {
  // connected: call the other methods directly, no enable() needed
}
```

`isEnabled()` resolves `true` only for a site the user already connected, and
never opens a window. A locked wallet still asks to unlock on the next call
that needs it.

If another wallet is installed and already defines `window.rgb`, the
KaleidoSwap provider is still reachable as `window.kaleidoswap.rgb` (announced
with `kaleidoswap:ready`, which is not sent when something else defined
`window.kaleidoswap` first). Prefer it when the dApp needs this wallet:

```js
const rgb = window.kaleidoswap?.rgb ?? window.rgb;
```

`info.ready` is `false` when no RGB wallet is connected. `info.methods`
includes `"issueAsset"` only when the connected runtime supports issuance, and
`"createUtxos"` only when it can create colorable UTXOs. The same holds for the
wallet calls below: an RLN (`RGB_LN`) wallet serves `getBtcBalance` and
`refresh`, but not `getAssetMetadata`, `cancelReceive` or `signPsbt` — those
stay out of `methods` and reject with `METHOD_NOT_SUPPORTED`.

## Identity / receiving

```js
const { address } = await window.rgb.getAddress(); // vanilla BTC address

const { invoice, recipientId, expirationTimestamp, minConfirmations } =
  await window.rgb.blindReceive({
    assetId: "rgb:…", // optional — omit for an invoice that accepts any asset
    amount: 1, // optional — omit for an any-amount invoice
    durationSeconds: 3600, // optional
    minConfirmations: 3, // optional — raised to the wallet's floor (3), see below
  });
```

`blindReceive` is rgb-lib's blinded-UTXO receive: only the wallet that created
the invoice can ever see the funds. It reserves one of the wallet's free
colorable UTXOs; with none available it rejects with `NO_AVAILABLE_UTXOS`
(after the prompt) — offer `witnessReceive` or `createUtxos` instead.

```js
// Same arguments and result as blindReceive
const { invoice } = await window.rgb.witnessReceive({ amount: 1 });
```

`witnessReceive` is rgb-lib's witness receive: the sender's transaction creates
a new output to this wallet and anchors the asset there, so it works on a wallet
with no colorable UTXO (even an empty one). The sender pays for that output.
The confirmation prompt shows whether the invoice is _Blinded_ or _Witness_.

```js
const { created, size, feeRate } = await window.rgb.createUtxos({
  num: 3, // optional, 1–20 (default 3)
  size: 3000, // optional, sats per UTXO, 1000–1,000,000 (default 3000)
  feeRate: 2, // optional, sat/vB, up to 1000; a fraction is rounded up (default: the wallet's estimate)
});
```

`createUtxos` spends the RGB wallet's on-chain BTC to create `num` colorable
UTXOs of `size` sats each, plus the network fee. It always prompts (showing the
count, size, total and fee rate) and needs the `sendBitcoin` capability.
Out-of-range params reject with `INVALID_PARAMS` before any prompt. A wallet
whose spendable BTC does not cover the outputs rejects before the prompt, with a
message pointing at `getAddress()`; one that cannot also pay the fee rejects the
same way after it. Do not retry automatically: a timed-out call may have spent.
`feeRate` is omitted from the result when the wallet used its own default.

The wallet can only name an asset it already knows, so the **first** receive of
an asset needs `assetId` omitted — the sender's transfer then tells the wallet
what the asset is. Passing an id the wallet has never seen rejects with
`ASSET_NOT_FOUND`; a malformed one with `INVALID_PARAMS`, before any prompt.

`minConfirmations` has a floor of 3: a transfer with fewer confirmations can
still be reorged out, and the wallet's own receive screen never goes lower. A
smaller value is raised rather than rejected; the confirmation prompt and the
returned `minConfirmations` show the value actually used.

Cancel a receive the wallet created that the sender never paid, releasing the
UTXO a blinded invoice reserved (prompts):

```js
const { cancelled } = await window.rgb.cancelReceive(recipientId);
```

Only a receive still `WaitingCounterparty` can be cancelled; anything else —
an unknown recipient id, a receive already paid — resolves `cancelled: false`
without a prompt. A malformed id rejects with `INVALID_PARAMS`.

## Checking a prepared BFA mint

A bridge that prepares a BFA mint for one of the wallet's invoices checks it
before the user pays the EVM deposit:

```js
const { invoice } = await window.rgb.witnessReceive(); // any-asset invoice works for a new asset
await prepareMint(invoice); // bridge-specific
const receipt = await window.rgb.getReceivedMint({ invoice });
// null while the mint is not ready; poll the same invoice.
// { invoice, recipientId, assetId, network, txid?, opid, lockId, amount,
//   beforeBlock, evmChainId, bridgeContract }
```

It never prompts. It answers only for an invoice this site requested through
`window.rgb`; any other invoice rejects with `INVALID_PARAMS`, as do an expired
invoice without a mint and a mint for another asset than the invoice names.
`assetId` comes from the consignment the wallet validated, so compare it with
the asset you selected before paying. Listed in `methods` only on an RGB-L1
wallet that can inspect the consignment.

## Burning a bridged (BFA) asset

A bridge that pays out on another chain asks the wallet to burn the asset,
then reads the burn's proof:

```js
const burn = await window.rgb.burnAsset({
  network: "signet", // must match getInfo().network
  assetId: "rgb:…",
  amount: "1500000", // base units, a decimal string
  burnDestination: { version: 1, chainId: "eip155:42161", address: "0x…", dstEid: 0 },
  feeRate: 2, // optional, sat/vB; a fraction is rounded up
});
// { transferId, txid, assetId, amount, burnDestination, status, minConfirmations }

const proof = await window.rgb.getConsignment({ assetId: burn.assetId, txid: burn.txid });
// { assetId, txid, encoding: "base64", data, byteLength, digest: { algorithm: "keccak256", value } }
```

`burnAsset` always prompts, showing the amount, payout chain, address and
Bitcoin fee. The wallet checks `burnDestination` against the payout routes it
has configured for the bridge and commits it as the burn reason; an unknown
route, a malformed address or any extra field rejects with `INVALID_PARAMS`
before the prompt. Both methods are in `methods` only on a network with bridge
routes. Never retry a burn automatically: a timed-out call may have burned.

`getConsignment` prompts the first time a site asks for a given burn's proof,
except for the site that requested the burn.

## Wallet state

```js
const { vanilla, colored, freeColorableUtxos } = await window.rgb.getBtcBalance();
// vanilla / colored: { settled, future, spendable } in sats
// freeColorableUtxos: colorable UTXOs with no RGB allocation (settled or pending)
//   and no pending blinded receive — null when the wallet can't tell (RGB_LN)

const { refreshed } = await window.rgb.refresh("rgb:…" /* optional */);
// syncs and advances pending transfers; refreshed = whether any changed state
// (always false on RGB_LN, which can't tell)

const meta = await window.rgb.getAssetMetadata("rgb:…");
// { assetId, schema: "nia" | "uda" | "cfa" | "ifa", ticker, name, details,
//   precision, issuedSupply, timestamp, media: { mime, digest } | null }
// issuedSupply is a u64 decimal string: read it with BigInt(), not Number()
```

None of these prompt. `getBtcBalance` returns aggregates only, never outpoints.
`getAssetMetadata` rejects an unknown asset with `ASSET_NOT_FOUND`. `refresh`
rejects when a transfer in scope failed (a bad consignment, a proxy error),
even though others may have advanced, so re-read transfers after it either way.

`freeColorableUtxos === 0` is the signal to offer `createUtxos()` (or use
`witnessReceive`) before a `blindReceive`.

## Signing messages

```js
const { signature, origin } = await window.rgb.signMessage(challenge);
```

The wallet prompts with the message and the browser-verified origin. It signs
with a key unique to that origin and shared by `RGB_L1` and `RGB_LN`. The
signature uses the LND `signmessage` format (zbase32, public key recoverable).
An empty message or the LNURL-auth derivation phrase rejects with
`INVALID_PARAMS` before any prompt.

For wallet login, issue a fresh, short-lived challenge tied to the login session
and use it once. Check that the returned `origin` equals the canonical frontend
origin configured on your backend, including the scheme and any non-default
port. Construct the signed text from that configuration and the challenge you
issued, with LF separators and UTF-8 encoding.

```js
const signedText = `KaleidoSwap RGB Signed Message v1\n${expectedOrigin}\n${issuedChallenge}`;
```

Recover the public key from the LND signature over `signedText` and match it to
the key registered for the account. Enroll a new key through your account
registration or authenticated relinking flow. A recovered key alone does not
authenticate an existing account.

Earlier versions signed the raw challenge with a shared wallet key. Existing
login integrations must update verification and relink users to their new keys
through an authenticated channel. Reject legacy raw-message signatures for login.

## Signing PSBTs

```js
const { psbt, signedInputs } = await window.rgb.signPsbt(psbtBase64, { finalize: false });
```

Signs the inputs the RGB wallet controls (base64 in and out); `finalize: true`
returns a finalized PSBT. **Vanilla inputs only**: before any prompt the wallet
resolves which inputs it would sign and rejects with `UNSAFE_PSBT` if any of
them is an RGB (colored) output, even one the wallet lists as empty: it can
carry assets the wallet does not know about, and signing it outside an RGB
transfer would destroy them. A PSBT with
no input the wallet controls rejects with `INVALID_PARAMS`. The prompt shows
every output (address and amount), the fee when every input carries its UTXO,
and how many inputs the wallet signs. If the signer touches an input outside
the reviewed set, the result is discarded and the call rejects `UNSAFE_PSBT`.

## Issuance

```js
const { assetId, asset } = await window.rgb.issueAsset({
  schema: "nia", // "uda" / "cfa" are accepted but reject with
  // METHOD_NOT_SUPPORTED until the wasm bindings ship them
  ticker: "GAME1", // 1–8 uppercase letters/digits
  name: "Game Collectible",
  amounts: [1], // per-allocation issuance amounts
  precision: 0,
});
```

Issuance needs a colorable UTXO in the wallet (fund `getAddress()` first) and
always confirms in the popup.

## Balances / listing

```js
const assets = await window.rgb.listAssets();
const { balance } = await window.rgb.getAssetBalance("rgb:…");
```

`getAssetBalance` rejects an asset the wallet does not know with
`ASSET_NOT_FOUND`. A `balance` of 0 means the wallet knows the asset but holds
none of it.

## Sending

```js
// Preferred: against a receiver's RGB invoice
await window.rgb.sendAsset({ invoice: "rgb:…/…utxob:…" });

// Or explicit
await window.rgb.sendAsset({ assetId: "rgb:…", amount: 1, recipientId: "utxob:…" });
```

A send that fails because the wallet has no free colorable UTXO for its change
rejects with `NO_AVAILABLE_UTXOS`, like `blindReceive`.

## Transfer tracking

```js
const transfers = await window.rgb.listTransfers("rgb:…"); // assetId optional
const { found, status, transfer } = await window.rgb.getTransferStatus(
  recipientIdOrTxidOrIdx,
  assetId /* optional */,
);
// status: WaitingCounterparty | WaitingConfirmations | Settled | Failed
```

## RGB over Lightning

Only when the wallet's RGB runtime is a Lightning node (`getInfo().protocol ===
"RGB_LN"`). `getInfo().methods` then lists `makeLnInvoice` and `payLnInvoice`;
on a node-less RGB-L1 wallet both reject with `METHOD_NOT_SUPPORTED`.

```js
// Receive: a BOLT11 invoice that carries the asset. `assetAmount` optional
// (omit for any-amount). `amountSats` is the BTC the HTLC carries — the node
// enforces a floor (3000 sats today) and the wallet raises the figure to it.
const { invoice, paymentHash, expiresAt } = await window.rgb.makeLnInvoice({
  assetId: "rgb:…",
  assetAmount: 5, // optional
  amountSats: 3000, // optional
  description: "tickets", // optional
  expirySeconds: 3600, // optional
});

// Pay: the invoice must carry an RGB asset with an explicit amount. Plain
// Bitcoin invoices are refused — use window.webln.sendPayment() for those.
const { preimage, status, assetId, assetAmount } = await window.rgb.payLnInvoice({
  invoice: "lnbc…",
});
```

Both calls confirm in the popup, showing the asset, its amount and the sats the
HTLC carries. Spending allowances do not apply to asset payments; every
`payLnInvoice` prompts.

## Instant offers

An instant offer is a pre-signed sale: the seller's wallet signs half of a
Bitcoin transaction once and can go offline; any buyer completes it with its
own coins and broadcasts it. The asset and the payment move in that one
transaction. Instant offers need the `trade` capability, an RGB-L1 wallet and
NIA assets; they are listed in `getInfo().methods` when supported.

The listing uses the shared layout (input 1 the seller's output signed
`SIGHASH_SINGLE|ANYONECANPAY`, output 0 the RGB commitment, output 1 the
payout, output 2 the buyer's 330-sat seal), so listings move between wallets
at the transaction level.

### Selling

```js
const { spendable, readyAmounts } = await window.rgb.getInstantOfferCapacity({ assetId });

const r = await window.rgb.createInstantOffer({
  assetId,
  amount: 300, // base units
  priceSats: 20000,
  offerId: "trade-42", // optional: your id, scoped to your origin
  feeRate: 2, // optional, for the move below
});
// { offerId, stage: "ready", listing } — store `listing` and show it to buyers
// { offerId, stage: "moving", txid } — the tokens first move onto an output of
//   their own; once that TX confirms, call signInstantOffer(offerId)
```

`listing` is the v1 package: `{ version: 1, transferId, assetId, amount,
priceSats, psbt, consignment, templateTxid, sellerOutpoint: { txid, vout },
sellerInputIndex: 1, sellerPayoutVout: 1, receiverVout: 2, protocolState }`.
The wallet pays the price to a new address of its own and keeps the listed
output out of every other operation.

```js
await window.rgb.signInstantOffer(offerId); // prompts; after a "moving" offer's move confirmed
await window.rgb.getInstantOffer(offerId); // { offerId, stage, assetId, amount, priceSats, origin, createdAt, txid?, listing? }
await window.rgb.listInstantOffers(); // this origin's offers, newest first
await window.rgb.cancelInstantOffer(offerId, { feeRate: 2 }); // prompts → { stage: "cancelling", txid }
```

`stage`: `moving` → `ready` → `sold` | `cancelling` → `cancelled`. An offer
becomes `sold` when a confirmed transaction spends its output and pays the
signed payout. Cancelling moves the tokens back to the wallet: until that
transaction confirms, a buyer can still take the offer at its price. A page sees
and cancels only the offers it created.

### Buying

```js
const { txid } = await window.rgb.buyInstantOffer({
  listing, // the v1 package, or { psbt, consignment, templateTxid, sellerOutpoint }
  offer: { assetId, amount: 300, priceSats: 20000 }, // what your page displayed
  maxBtcSpend: 25000, // sats: price + fees the wallet may spend
  marketFee: { address, sats: 500 }, // optional, at most 5% of the price
  feeRate: 2, // optional
  broadcast: true, // false: returns { txid, signedPsbt } for you to broadcast
});
```

Before the prompt the wallet checks the listing: the layout, the seller's
signature, that the seller's output is unspent and not the wallet's own, that
the consignment moves exactly `amount` of `assetId` to the buyer's seal, and
that `offer` matches the listing. It builds the transaction from its own coins;
the prompt shows the price, fees, total spend and seller payout address. The
asset settles after 3 confirmations.

The wallet broadcasts a purchase only once the history of the tokens bought is
deep enough not to be reorganised. Until then the result carries
`waitingSafeHeight: true`: the purchase is accepted and its coins stay
reserved, and the wallet broadcasts `txid` on a later refresh by itself. A page
should show the purchase as pending, not as sent.

### Instant offer API reference

**Detect.** After `enable()`, check `getInfo()`: `protocol === "RGB_L1"` and
`methods` includes `createInstantOffer` and `buyInstantOffer`. A wallet whose
user did not grant `trade` to your origin rejects these calls with
`NOT_ENABLED`; ask for it again with `enable()`.

**Methods.**

| Method | Prompts | Returns |
| --- | --- | --- |
| `getInstantOfferCapacity({ assetId })` | no | `{ spendable, readyAmounts }` (base-unit strings) |
| `createInstantOffer({ assetId, amount, priceSats, offerId?, feeRate? })` | yes | `{ offerId, stage: "ready", listing }` or `{ offerId, stage: "moving", txid }` |
| `signInstantOffer(offerId)` | yes | `{ offerId, stage: "ready", listing }` |
| `getInstantOffer(offerId)` | no | the offer view (below) |
| `listInstantOffers()` | no | this origin's offer views, newest first, without `listing` |
| `cancelInstantOffer(offerId, { feeRate? })` | yes | `{ stage: "cancelling", txid }` (or `"cancelled"` for an unsigned offer) |
| `buyInstantOffer({ listing, offer, maxBtcSpend, marketFee?, feeRate?, broadcast? })` | yes | `{ txid, waitingSafeHeight? }` or `{ txid, signedPsbt }` |

An offer view is `{ offerId, origin, assetId, amount, priceSats, stage,
createdAt, txid?, listing? }`. Amounts are decimal strings in the asset's base
units, prices are sats, `createdAt` is Unix seconds. `txid` is the move while
`moving`, then the confirmed transaction that spent the offer's output.

**Stages.**

| Stage | Meaning |
| --- | --- |
| `moving` | Tokens are moving to a dedicated output. Wait for confirmation before signing. |
| `ready` | The wallet has signed the offer. |
| `cancelling` | A buyer can still take the offer until the cancellation confirms. |
| `sold` | A confirmed transaction spent the output and paid the seller. |
| `cancelled` | The cancellation confirmed or the output was spent another way. |

The seller's wallet updates `stage` when it syncs. A cached state can be
out of date while the wallet is offline.

**Package.** Preserve the complete `listing` JSON returned by the wallet.

```json
{
  "version": 1,
  "transferId": "<sellerOutpoint as txid:vout>",
  "assetId": "rgb:…",
  "amount": "300",
  "priceSats": "20000",
  "psbt": "<base64 PSBT, input 1 signed SIGHASH_SINGLE|ANYONECANPAY>",
  "consignment": "<base64 consignment to the template seal>",
  "templateTxid": "<txid of the template transaction>",
  "sellerOutpoint": { "txid": "…", "vout": 1 },
  "sellerInputIndex": 1,
  "sellerPayoutVout": 1,
  "receiverVout": 2,
  "protocolState": "",
  "media": { "<sha256 hex digest>": "<base64 file>" }
}
```

`media` carries the asset's attachments (for example its icon), keyed by
digest; a buyer's wallet checks each file against the digest in the contract
and keeps it like a normal receive. It may be empty. Do not edit any field: the
buyer's wallet refuses a package whose terms differ from `offer`, and the
seller's signature covers the payout.

**Buying.** Pass the listing and the terms your page displayed as `offer`. Set
`maxBtcSpend` to the price plus the fee margin you showed. The buyer's coins
stay reserved from the check until the purchase completes or is declined. With
`broadcast: false` you get the signed transaction and must broadcast it
unchanged: the consignment is bound to that exact transaction.

**Same wallet.** A wallet cannot buy its own offer: the purchase is refused
with `OFFER_INVALID` when the seller output belongs to the buying wallet. Test
with two wallets (two browser profiles).

**Errors to handle.**

| Code | From | Meaning |
| --- | --- | --- |
| `USER_REJECTED` | any prompt | The user declined; nothing was signed or spent |
| `NOT_ENABLED` | any | The origin is not connected or lacks `trade` |
| `METHOD_NOT_SUPPORTED` | any | The wallet build has no instant offers |
| `INVALID_PARAMS` | any | A bad parameter, an unknown `offerId`, or a stage that does not allow the call |
| `ASSET_NOT_FOUND` | sell | The wallet does not hold the asset |
| `OFFER_INVALID` | buy | The listing failed a check (layout, signature, consignment, terms, same wallet) |
| `OFFER_UNAVAILABLE` | buy, sign | The seller output is spent, or the move has not confirmed |
| `SPEND_LIMIT_EXCEEDED` | buy | Price and fees exceed `maxBtcSpend` |

Anything else rejects with `INTERNAL_ERROR` and a message (for example, not
enough bitcoin for the move or the purchase).

## Reverse swaps

A page can ask the wallet to receive USDT on RGB for a Lightning payment,
through the maker the wallet is set up with. The wallet creates the swap and
keeps its preimage and claim key; your page gets an invoice to pay and a status
to show. The wallet's own watcher claims the asset once the invoice is paid,
so nothing on your side holds keys or RGB state.

The wallet advertises `createReverseSwap` when its RGB-L1 engine can claim
and its account is on the configured maker's network. Creating needs the
`trade` grant. A connected site can still use `getReverseSwap` for its
existing orders after the maker or account configuration changes.

```js
const swap = await window.rgb.createReverseSwap({
  to: "USDT-RGB",
  amountSats: 60000, // what the invoice charges
  minReceive: 28000000, // contract units (6 decimals): the user approves this
});
// { swapId, invoice, amountSats, receiveAmount, assetId, makerUrl }
await window.webln.sendPayment(swap.invoice); // or any Lightning wallet

const { state } = await window.rgb.getReverseSwap(swap.swapId);
```

`minReceive` is required. The prompt shows it, and the wallet refuses the swap
if the maker would lock less. Check `makerUrl` against the maker your page
priced from: the wallet swaps with its own configured maker.

| Method | Prompts | Returns |
| --- | --- | --- |
| `createReverseSwap({ to, amountSats, minReceive })` | yes | `{ swapId, invoice, amountSats, receiveAmount, assetId, makerUrl }` |
| `getReverseSwap(swapId)` | no | `{ swapId, state, status, claimTxid, error }` |

`state` is `created` (waiting for the payment), `paid` (the maker locked the
asset, the wallet is claiming), `claimed` (the claim is broadcast), `settled`
(the claim confirmed) or `failed`. `status` is the maker's own wire status. A
page reads only swaps it created; any other id rejects with `SWAP_NOT_FOUND`.
The wallet keeps claiming whether or not your page is open.

## Errors

Every rejection carries a `code`: `USER_REJECTED`, `NOT_ENABLED`,
`METHOD_NOT_SUPPORTED`, `INVALID_PARAMS`, `ASSET_NOT_FOUND`,
`NO_AVAILABLE_UTXOS`, `UNSAFE_PSBT`, `OFFER_INVALID` (a listing failed a
check), `OFFER_UNAVAILABLE` (its seller output is already spent, or a move has
not confirmed yet), `SPEND_LIMIT_EXCEEDED` (a purchase costs more than
`maxBtcSpend`), `SWAP_NOT_FOUND` (a reverse swap id this origin did not
create) or `INTERNAL_ERROR`.

## Events

```js
window.rgb.on("transferReceived", (t) => {
  /* new incoming transfer seen */
});
window.rgb.on("transferSettled", (t) => {
  /* transfer reached Settled */
});
```

Payload: `{ assetId, transferId, status, kind, amount, recipientId, txid }`.
Events are pushed by a background poll (~1 min) that runs only while a
subscribed origin has an open tab — no need to poll `listTransfers()` in a
loop, but don't expect sub-minute latency.
