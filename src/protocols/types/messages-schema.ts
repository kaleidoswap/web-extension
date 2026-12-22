/**
 * Validates runtime payloads before dispatch. Unknown fields are stripped, and
 * unschematized actions still require objects. zod/mini keeps the worker within
 * its bundle budget.
 */
import * as z from "zod/mini";
import en from "zod/v4/locales/en.js";

// zod/mini ships no locale, so every issue reads a bare "Invalid input" and the
// rejection never says which rule failed. Imported directly: `z.locales.en()`
// drags every locale into the bundle.
z.config(en());
import type { BackgroundAction } from "@/protocols/types/messages";

// Accept UI account ids and wallet-engine protocol names.
const ProtocolType = z.enum([
  "RGB",
  "RGB_LN",
  "RGB_L1",
  "SPARK",
  "ARKADE",
  "BARK",
  "BTC",
  "LIQUID",
]);
const Network = z.enum(["mainnet", "testnet", "regtest", "signet"]);
const AccountNetwork = z.union([Network, z.literal("mutinynet")]);
const NonEmptyString = z.string().check(z.minLength(1));
const PositiveNumber = z.number().check(z.positive());
const NonNegativeInt = z.number().check(z.int(), z.nonnegative());
const SafePositiveSats = z
  .number()
  .check(z.int(), z.positive(), z.maximum(Math.floor(Number.MAX_SAFE_INTEGER / 1000)));
const SafePositiveInt = z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER));
const SafeNonNegativeInt = z
  .number()
  .check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER));
const LightningRequestId = z
  .string()
  .check(z.minLength(1), z.maxLength(128), z.regex(/^[A-Za-z0-9._:-]+$/));
const PaymentHash = z.string().check(z.regex(/^[0-9a-f]{64}$/i));
const Bolt11 = z
  .string()
  .check(z.minLength(1), z.maxLength(20_000), z.regex(/^ln(?:bc|tb|tbs|bcrt|sb)[a-z0-9]+$/i));

/**
 * Permissive object passthrough for payloads where the shape varies by
 * protocol/adapter (CREATE_INVOICE family, EXECUTE_SWAP quote envelopes,
 * SEND_PAYMENT). The handler dispatches to the matching adapter, which
 * validates the protocol-specific fields itself.
 */
const PassthroughObject = z.looseObject({});
const RgbMediaPayloadSchema = z.object({
  data: NonEmptyString,
  mime: z.string().check(z.regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i)),
});

/**
 * Protocol-specific config payload. CONNECT_PROTOCOL is the most permissive
 * surface in the protocol — each adapter accepts different fields. We anchor
 * on `protocol`, allow `network`, and pass the rest through so adapters can
 * see RGB-specific (nodeUrl, makerUrl, jwt, apiKey, …), Spark-specific
 * (mnemonic), and Arkade-specific (arkServerUrl, esploraUrl) fields without
 * having to enumerate every variant here.
 */
const ProtocolConfig = z
  .looseObject({
    protocol: ProtocolType,
    network: z.optional(AccountNetwork),
    switchExternalNode: z.optional(z.boolean()),
  })
  .check(
    z.refine((config) => config.network !== "mutinynet" || config.protocol === "RGB_L1", {
      message: "Mutinynet is an RGB_L1 account network",
      path: ["network"],
    }),
  );

const SendAssetSchema = z
  .looseObject({
    assetId: NonEmptyString,
    amount: z.optional(PositiveNumber),
    recipientId: NonEmptyString,
    invoice: z.optional(NonEmptyString),
    assignment: z.optional(
      z.looseObject({
        value: z.optional(PositiveNumber),
      }),
    ),
    transportEndpoints: z.optional(z.array(z.string())),
    feeRate: z.optional(z.number()),
    witnessData: z.optional(z.looseObject({})),
    donation: z.optional(z.boolean()),
    protocol: z.optional(ProtocolType),
  })
  .check(
    z.refine((payload) => payload.amount !== undefined || payload.assignment?.value !== undefined, {
      message: "amount or assignment.value is required",
      path: ["amount"],
    }),
    z.refine(
      (payload) =>
        payload.amount === undefined ||
        payload.assignment?.value === undefined ||
        payload.amount === payload.assignment.value,
      { message: "amount and assignment.value must match", path: ["amount"] },
    ),
  );

export const MessageSchemas = {
  // Wallet lifecycle — both take secrets that must be present and stringy.
  WALLET_UNLOCK: z.object({ password: NonEmptyString }),
  WALLET_UNLOCK_SESSION: z.object({ mnemonic: NonEmptyString }),

  // Protocol management.
  CONNECT_PROTOCOL: z.object({
    protocol: ProtocolType,
    config: ProtocolConfig,
  }),
  DISCONNECT_PROTOCOL: z.object({ protocol: ProtocolType }),
  RGB_L1_REPAIR_STORE: z.object({
    network: z.optional(AccountNetwork),
    indexerUrl: NonEmptyString,
    transportEndpoints: z.optional(z.array(NonEmptyString)),
    spentOutputs: z.optional(z.array(z.string().check(z.regex(/^[a-f\d]{64}:\d+$/i)))),
  }),
  ENABLE_ACCOUNT: z.object({ protocol: z.enum(["SPARK", "ARKADE"]) }),
  SET_ACTIVE_PROTOCOL: z.object({ protocol: ProtocolType }),
  // Only the accounts whose network is changed in place. Liquid, RGB-L1 and
  // bark reconnect with a full config from their own settings (CONNECT_PROTOCOL);
  // routing them here would rebuild the wrong account's connection.
  UPDATE_PROTOCOL_NETWORK: z
    .object({
      protocol: z.enum(["RGB", "RGB_LN", "SPARK", "ARKADE"]),
      network: AccountNetwork,
    })
    .check(
      z.refine((config) => config.network !== "mutinynet", {
        message: "Mutinynet is an RGB_L1 account network",
        path: ["network"],
      }),
    ),
  UPDATE_ARKADE_LIFECYCLE_SETTINGS: z.object({
    delegationEnabled: z.boolean(),
    delegatorUrl: z.string(),
    vtxoThresholdSeconds: z.number().check(z.int(), z.nonnegative()),
  }),
  UPDATE_ARKADE_WALLET_MODE: z.object({
    walletMode: z.enum(["static", "hd"]),
  }),
  LIGHTNING_NWC_CONNECT: z.object({
    connectionUri: NonEmptyString,
    switchExternalNode: z.optional(z.boolean()),
  }),
  LIGHTNING_LND_CONNECT: z.object({
    baseUrl: NonEmptyString,
    macaroon: NonEmptyString,
    switchExternalNode: z.optional(z.boolean()),
  }),
  LIGHTNING_LND_DISCONNECT: z.object({}),
  LIGHTNING_NWC_DISCONNECT: z.object({}),
  LIGHTNING_NWC_GET_BALANCE: z.object({}),
  LIGHTNING_NWC_CREATE_INVOICE: z.object({
    amountSats: SafePositiveSats,
    description: z.optional(z.string().check(z.maxLength(500))),
    expirySeconds: z.optional(SafePositiveInt),
    requestId: LightningRequestId,
  }),
  LIGHTNING_NWC_PAY_INVOICE: z.object({
    bolt11: Bolt11,
    amountSats: z.optional(SafePositiveSats),
    requestId: LightningRequestId,
  }),
  LIGHTNING_NWC_LOOKUP_INVOICE: z.object({ paymentHash: PaymentHash }),
  LIGHTNING_NWC_LOOKUP_PAYMENT: z.object({ paymentHash: PaymentHash }),
  LIGHTNING_NWC_LIST_HISTORY: z.object({
    limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(50))),
    offset: z.optional(SafeNonNegativeInt),
  }),
  LIGHTNING_NWC_SELECT_NODE: z.object({ node: z.enum(["rln", "nwc", "lnd"]) }),
  LIGHTNING_NWC_STATUS: z.object({}),
  // The maker client validates the organization key before saving it.
  // Keep the format check in one place.
  MAKER_V2_GET_STATE: z.object({}),
  MAKER_V2_LIST_PAIRS: z.object({}),
  MAKER_V2_SET_CONFIG: z.object({
    makerUrl: NonEmptyString,
    apiKey: z.optional(z.string()),
  }),
  // On-chain BTC, L-BTC, USDT on RGB or L-USDT in, Lightning out: the
  // lockups this wallet funds and refunds itself. RGB_L1 is the payout of a
  // USDT-RGB → on-chain BTC hop, whose invoice is the maker's own reverse.
  MAKER_V2_QUOTE_SUBMARINE: z.object({
    from: z.enum(["BTC", "L-BTC", "USDT-RGB", "L-USDT"]),
    to: z.literal("BTC"),
    invoice: NonEmptyString,
    destinationAccount: z.optional(z.enum(["SPARK", "RGB_LN", "ARKADE", "EXTERNAL_LN", "RGB_L1"])),
  }),
  // Amount and payout asset only: the claim address is this wallet's own
  // account on the payout chain, resolved background-side.
  MAKER_V2_CREATE_REVERSE: z.object({
    amountSats: SafePositiveInt,
    to: z.optional(z.enum(["BTC", "L-BTC", "USDT-RGB", "L-USDT"])),
    // The least the review promised, in the payout's smallest unit; the
    // background refuses a lock below it, at create and again before paying.
    minReceive: z.optional(SafePositiveInt),
  }),
  // Lock on one chain, claim on the other: BTC to L-USDT (the default),
  // L-USDT to BTC, BTC to L-BTC. The amount is in the from-asset's smallest
  // unit, and the least the review promised in the to-asset's; the claim
  // address is this wallet's own account on the claim chain.
  MAKER_V2_CREATE_CHAIN: z.object({
    from: z.optional(z.enum(["BTC", "L-USDT"])),
    to: z.optional(z.enum(["BTC", "L-USDT", "L-BTC"])),
    amount: SafePositiveInt,
    minReceive: z.optional(SafePositiveInt),
  }),
  // By id and paying account only: the invoice and its amount stay
  // background-side, checked against the swap before anything is paid.
  MAKER_V2_PAY_REVERSE: z.object({
    id: NonEmptyString,
    protocol: z.enum(["SPARK", "RGB_LN", "EXTERNAL_LN", "ARKADE"]),
  }),
  // By id only. The address and amount stay background-side, so a popup that
  // has been tampered with cannot redirect a lockup — the same reason the
  // Arkade corridor funds by quote id.
  // `paymentHash` pins the invoice the caller quoted: a swap that pays any
  // other invoice is refused. Required, so the pin cannot be skipped.
  MAKER_V2_FUND_SUBMARINE: z.object({
    id: NonEmptyString,
    paymentHash: PaymentHash,
  }),
  // By id only, for the same reason: the refund pays this wallet's own
  // address on the lockup chain, chosen background-side.
  MAKER_V2_REFUND_SUBMARINE: z.object({
    id: NonEmptyString,
    // The user reviewed this refund (MAKER_V2_REFUND_PREVIEW) and confirmed it,
    // at no more than this fee rate. The destination is never the popup's.
    confirmed: z.optional(z.boolean()),
    maxFeeSatPerVb: z.optional(z.number().check(z.positive(), z.maximum(1_000))),
  }),
  MAKER_V2_REFUND_PREVIEW: z.object({ id: NonEmptyString }),
  MAKER_V2_LIST_SWAPS: z.object({}),
  MAKER_V2_RECOVER_SWAPS: z.object({}),
  MAKER_V2_SWAP_STATUS: z.object({ id: NonEmptyString }),
  MAKER_V2_SETTLE_NOW: z.object({ id: NonEmptyString }),
  MAKER_V2_REFRESH_STATUSES: z.object({}),
  // Arkade Intents. Relays/solver override the network's default solver;
  // sanitization happens background-side.
  ARK_INTENTS_SET_CONFIG: z.object({
    enabled: z.optional(z.boolean()),
    relays: z.optional(z.array(z.string())),
    solverPubkey: z.optional(z.string()),
  }),
  ARK_INTENTS_QUOTE_SEND: z.object({
    invoice: NonEmptyString,
  }),
  // Only the quote id: the address and amount to fund stay background-side,
  // so a compromised popup cannot redirect the lockup.
  ARK_INTENTS_FUND_SEND: z.object({
    rfqId: NonEmptyString,
    swapContext: z.optional(
      z.object({
        environment: z.enum(["mainnet", "signet", "mutinynet"]),
        account: NonEmptyString,
      }),
    ),
  }),
  ARK_INTENTS_QUOTE_RECEIVE: z.object({
    amountSats: PositiveNumber,
  }),
  // Popup-only Arkade asset issuance; the SDK enforces its own metadata rules.
  ARK_ISSUE_ASSET: z.object({
    ticker: NonEmptyString,
    name: NonEmptyString,
    precision: z.number().check(z.int(), z.nonnegative(), z.lte(18)),
    amount: z.number().check(z.int(), z.positive()),
  }),
  // Popup-only Liquid issuance; lwk validates the contract fields again.
  LIQUID_ISSUE_ASSET: z.object({
    ticker: NonEmptyString,
    name: NonEmptyString,
    precision: z.number().check(z.int(), z.nonnegative(), z.lte(8)),
    amount: z.number().check(z.int(), z.positive()),
    domain: NonEmptyString,
  }),
  ARK_INTENTS_CLAIM_RECEIVE: z.object({
    rfqId: NonEmptyString,
  }),

  // Backup — `backupPath` is a filesystem hint; `password` is the wrap key.
  BACKUP_RGB_NODE_FILE: z.object({
    backupPath: NonEmptyString,
    password: NonEmptyString,
    lockBeforeBackup: z.optional(z.boolean()),
    expectedTarget: z.optional(z.string().check(z.regex(/^[0-9a-f]{64}$/))),
  }),
  // Invoice / transaction lookups. Strings are loose on purpose — formats
  // vary by protocol (BOLT-11, RGB invoice URI, txid hex) and the adapter
  // does the deep validation.
  INVOICE_STATUS: z.object({
    invoice: NonEmptyString,
    protocol: z.optional(ProtocolType),
  }),
  DECODE_RGB_INVOICE: z.object({ invoice: NonEmptyString }),
  GET_TRANSACTION: z.object({
    txId: NonEmptyString,
    assetId: z.optional(z.string()),
  }),
  GET_ASSET: z.object({ assetId: NonEmptyString }),

  // ── Funds-moving sends ──────────────────────────────────────────────────
  // High-stakes — payload values flow directly into the adapter's send call.
  // `address` and `recipientId` formats vary by protocol (BTC bech32, RGB
  // invoice URI, Arkade ark1, etc.) and are validated downstream; the schema
  // just ensures presence and basic typing.
  SEND_BTC: z.looseObject({
    address: NonEmptyString,
    amountSat: PositiveNumber,
    feeRate: z.optional(z.number()),
    protocol: z.optional(ProtocolType),
    // Liquid only: drain the account to the recipient, fee deducted from the
    // amount. `amountSat` is then the balance the review showed, and the
    // background sends only while it still is the whole balance.
    sendMax: z.optional(z.boolean()),
  }),
  SEND_ASSET: SendAssetSchema,
  SEND_PAYMENT: z.looseObject({
    invoice: NonEmptyString,
    amount: z.optional(z.number()),
    protocol: z.optional(ProtocolType),
  }),
  GET_PAYMENT_STATUS: z.object({
    paymentHash: NonEmptyString,
    protocol: z.optional(ProtocolType),
  }),

  // ── Invoice creation ────────────────────────────────────────────────────
  // Three variants share the same shape (everything optional except for the
  // existence check the adapter performs). The protocol-specific dispatch
  // happens in routes.ts; we just anchor the optional protocol field here
  // so a typo doesn't slip through.
  CREATE_INVOICE: z.looseObject({
    amount: z.optional(z.number()),
    asset: z.optional(z.string()),
    assetAmount: z.optional(z.number()),
    description: z.optional(z.string()),
    expirySeconds: z.optional(z.number()),
    protocol: z.optional(ProtocolType),
  }),
  CREATE_SPARK_INVOICE: PassthroughObject,
  CREATE_RGB_INVOICE_INTERNAL: PassthroughObject,
  RGB_LIST_RECEIVE_REQUESTS: z.object({
    sync: z.optional(z.boolean()),
    recipientId: z.optional(NonEmptyString),
  }),
  RGB_TX_CONFIRMATIONS: z.object({
    txid: z.string().check(z.regex(/^[a-f\d]{64}$/i)),
  }),
  RGB_UPDATE_RECEIVE_REQUEST: z.object({
    scope: NonEmptyString,
    recipientId: NonEmptyString,
    operation: z.enum(["cancel", "archive", "restore", "delete"]),
  }),
  GET_BARK_BOARDING: PassthroughObject,
  BARK_BOARD_ALL: PassthroughObject,

  // ── Transaction / transfer listing ──────────────────────────────────────
  LIST_TRANSACTIONS: z.object({
    filter: z.optional(
      z.looseObject({
        asset: z.optional(z.string()),
        fromTimestamp: z.optional(z.number()),
        toTimestamp: z.optional(z.number()),
        limit: z.optional(NonNegativeInt),
        offset: z.optional(NonNegativeInt),
      }),
    ),
    protocol: z.optional(ProtocolType),
  }),
  LIST_ALL_TRANSACTIONS: z.object({
    filter: z.optional(z.looseObject({})),
  }),
  LIST_TRANSFERS: z.object({
    assetId: z.optional(z.string()),
  }),

  // ── Receive address lookup ──────────────────────────────────────────────
  GET_RECEIVE_ADDRESS: z.object({
    assetId: z.optional(z.string()),
    protocol: z.optional(ProtocolType),
  }),

  // ── Swaps ───────────────────────────────────────────────────────────────
  // The quote object is protocol/venue-specific; we keep the envelope loose
  // and let the swap adapter validate the body.
  GET_SWAP_QUOTE: z.looseObject({
    fromAsset: NonEmptyString,
    toAsset: NonEmptyString,
    fromAmount: z.optional(z.number()),
    toAmount: z.optional(z.number()),
  }),
  EXECUTE_SWAP: z.looseObject({
    quote: PassthroughObject,
  }),
  GET_SWAP_STATUS: z.looseObject({
    swapId: NonEmptyString,
  }),

  // ── Node info / balance / channel queries ───────────────────────────────
  // All optional-protocol — when omitted the dispatcher uses the active
  // protocol. The shape is intentionally tight: these are GET-style queries
  // with no user-supplied data beyond protocol selection and (optionally) an
  // asset id.
  GET_NODE_INFO: z.object({
    protocol: z.optional(ProtocolType),
  }),
  GET_CONNECTED_RGB_NODE_INFO: z.object({}),
  GET_ASSET_BALANCE: z.object({
    assetId: NonEmptyString,
    protocol: z.optional(ProtocolType),
  }),
  GET_RGB_CONTRACT_METADATA: z.object({
    assetId: NonEmptyString,
    protocol: z.enum(["RGB_L1", "RGB_LN"]),
  }),
  LIST_RGB_WALLET_ASSETS: z.object({ protocol: z.enum(["RGB_L1", "RGB_LN"]) }),
  GET_ONCHAIN_BALANCE: z.object({
    protocol: z.optional(ProtocolType),
  }),
  LIST_CHANNELS: z.object({
    protocol: z.optional(ProtocolType),
  }),
  LIST_NODE_ASSETS: z.object({
    protocol: z.optional(ProtocolType),
  }),
  LIST_NODE_PAYMENTS: z.object({
    protocol: z.optional(ProtocolType),
  }),
  LIST_NODE_SWAPS: z.object({
    protocol: z.optional(ProtocolType),
  }),
  // LIST_NODE_TRANSACTIONS / LIST_NODE_TRANSFERS take protocol-specific
  // filter knobs that vary by node SDK — keep loose so they pass through.
  LIST_NODE_TRANSACTIONS: z.looseObject({
    protocol: z.optional(ProtocolType),
  }),
  LIST_NODE_TRANSFERS: z.looseObject({}),

  // ── Fiat prices ─────────────────────────────────────────────────────────
  // ISO 4217 codes are 3 uppercase letters — anchor on length so a typo
  // can't sneak through as ""; case is normalized downstream.
  GET_BTC_PRICE: z.object({
    currency: z.optional(z.string().check(z.minLength(2))),
  }),
  GET_BTC_PRICE_MULTI: z.object({
    currencies: z.optional(z.array(z.string().check(z.minLength(2)))),
  }),

  // ── Orchestra (cross-chain swaps via Flashnet) ──────────────────────────
  // Chain / asset identifiers are loose strings — Orchestra's catalogue
  // changes faster than we can enumerate. We anchor on presence (every send
  // touches user funds) and let Orchestra validate the values.
  // ORCHESTRA_GET_ROUTES is no-arg — left unschematized so the dispatcher
  // doesn't reject `data === undefined` at the boundary.
  ORCHESTRA_GET_ESTIMATE: z.looseObject({
    sourceChain: NonEmptyString,
    sourceAsset: NonEmptyString,
    destinationChain: NonEmptyString,
    destinationAsset: NonEmptyString,
    amount: NonEmptyString,
  }),
  ORCHESTRA_CREATE_QUOTE: z.looseObject({
    sourceChain: NonEmptyString,
    sourceAsset: NonEmptyString,
    destinationChain: NonEmptyString,
    destinationAsset: NonEmptyString,
    amount: NonEmptyString,
    recipientAddress: NonEmptyString,
    slippageBps: z.optional(NonNegativeInt),
  }),
  ORCHESTRA_GET_ORDER: z.object({
    quoteId: NonEmptyString,
  }),
  ORCHESTRA_SPARK_QUOTE: z.object({
    sourceAsset: z.enum(["BTC", "USDB"]),
    amount: SafePositiveInt,
  }),
  ORCHESTRA_SPARK_FUND: z.object({ quoteId: NonEmptyString }),
  ORCHESTRA_SUBMIT_ORDER: z.looseObject({
    quoteId: NonEmptyString,
    txHash: z.optional(z.string()),
    sourceAddress: z.optional(z.string()),
    sparkTxHash: z.optional(z.string()),
    sourceSparkAddress: z.optional(z.string()),
    bitcoinTxid: z.optional(z.string()),
    bitcoinVout: z.optional(NonNegativeInt),
  }),
  // GET_STATUS is queried by any of three handles — at least one must be set
  // upstream, but the dispatcher passes the whole envelope. Keep it loose so
  // the strict "exactly one" check can stay in Orchestra's client.
  ORCHESTRA_GET_STATUS: z.looseObject({
    id: z.optional(z.string()),
    quoteId: z.optional(z.string()),
    txHash: z.optional(z.string()),
  }),

  // ── kaleidoswap.me Lightning-address handle registry ────────────────────
  // Handle names are user-visible identifiers — empty / 1-char is always an
  // input bug. NonEmptyString catches that at the boundary.
  KALEIDOSWAP_ME_CHECK: z.object({
    name: NonEmptyString,
  }),
  KALEIDOSWAP_ME_CLAIM: z.object({
    name: NonEmptyString,
    nostrPubkey: z.optional(z.string()),
  }),

  // ── Webapp permission management (popup-only, internal sender check
  // happens upstream; this is defense-in-depth on the payload shape) ──────
  REVOKE_WEBAPP_ORIGIN: z.object({ origin: NonEmptyString }),
  BLOCK_WEBAPP_ORIGIN: z.object({ origin: NonEmptyString }),
  UNBLOCK_WEBAPP_ORIGIN: z.object({ origin: NonEmptyString }),
  CLEAR_CONNECT_BACKOFF: z.object({ origin: NonEmptyString }),
  SET_SPENDING_ALLOWANCE: z.object({
    origin: NonEmptyString,
    assetId: NonEmptyString,
    limit: z.number().check(z.nonnegative()),
    windowMs: z.optional(z.number().check(z.positive())),
  }),
  NWC_UPDATE_CONNECTION: z.object({
    pubkey: NonEmptyString,
    label: z.optional(z.string()),
    attributedOrigin: z.optional(z.union([z.string(), z.null()])),
  }),

  // ── Flashnet rewards ────────────────────────────────────────────────────
  FLASHNET_GET_REWARDS_PAYOUTS: z.object({
    limit: z.optional(NonNegativeInt),
    offset: z.optional(NonNegativeInt),
  }),

  // ── RGB UTXO management ─────────────────────────────────────────────────
  CREATE_RGB_UTXOS: PassthroughObject,
  // Shape-checked here; rgb-lib enforces its own ticker/name/precision rules.
  RGB_ISSUE_ASSET_INTERNAL: z
    .object({
      schema: z.optional(z.enum(["nia", "uda", "cfa"])),
      ticker: z.optional(NonEmptyString),
      name: NonEmptyString,
      precision: z.optional(z.number().check(z.int(), z.nonnegative())),
      amounts: z.optional(z.array(z.number().check(z.int(), z.positive())).check(z.minLength(1))),
      details: z.optional(z.nullable(z.string())),
      media: z.optional(z.nullable(RgbMediaPayloadSchema)),
      attachments: z.optional(z.array(RgbMediaPayloadSchema)),
    })
    .check(
      z.refine(
        (p) =>
          p.schema === "uda"
            ? p.ticker !== undefined && p.amounts === undefined
            : p.amounts !== undefined &&
              p.precision !== undefined &&
              (p.schema === "cfa" || p.ticker !== undefined),
        {
          message:
            "a NIA needs ticker, precision and amounts; a UDA a ticker and no amounts; a CFA precision and amounts",
          path: ["schema"],
        },
      ),
    ),
  RGB_GET_ASSET_MEDIA: z.object({ digest: z.string().check(z.regex(/^[0-9a-f]{64}$/i)) }),
  // Dry run of a send or UTXO creation: params are checked by the adapter.
  RGB_PREVIEW: z.object({
    kind: z.enum(["send_asset", "send_btc", "create_utxos"]),
    params: PassthroughObject,
    operationId: z.optional(NonEmptyString),
    protocol: z.optional(ProtocolType),
  }),
  RGB_CANCEL_PREVIEW: z.object({ operationId: NonEmptyString }),
  RGB_CANCEL_SEND: z.object({ batchTransferIdx: NonNegativeInt }),
  ESTIMATE_RGB_FEE: z.object({
    // Default is 6 when omitted/invalid — keep it optional, but reject
    // non-positive when explicitly set so a typo doesn't slide into 6.
    blocks: z.optional(z.number().check(z.positive())),
  }),

  // ── RGB wallet-state backup (local file + VSS cloud) ────────────────────
  // Backup bytes cross as base64 (messages are JSON). The no-arg backup
  // actions are unschematized (they fall through), like the other RGB reads.
  RGB_BACKUP: z.object({ password: NonEmptyString }),
  RGB_RESTORE_BACKUP: z.object({
    backupBase64: NonEmptyString,
    password: NonEmptyString,
    acceptOutdated: z.optional(z.boolean()),
  }),
  CONFIGURE_VSS_BACKUP: PassthroughObject,
  RGB_L1_REPLACE_CLOUD_BACKUP: z.object({ serverVersion: NonNegativeInt }),
  RGB_L1_RESTORE_COPY: z.object({
    id: NonEmptyString,
    acceptOutdated: z.optional(z.boolean()),
  }),

  // ── Spark L1 on-chain deposits ──────────────────────────────────────────
  SPARK_AUTO_CLAIM_L1_DEPOSIT: z.object({
    address: NonEmptyString,
  }),
  SPARK_ESTIMATE_LIGHTNING_FEE: z.object({
    invoice: NonEmptyString,
    amountSats: z.optional(SafePositiveSats),
  }),

  // ── Decode invoice (generic + RGB-internal) ─────────────────────────────
  DECODE_INVOICE: z.object({
    invoice: NonEmptyString,
    protocol: z.optional(ProtocolType),
  }),
  DECODE_RGB_INVOICE_INTERNAL: z.object({
    invoice: NonEmptyString,
  }),

  // ── Legacy RGB maker connect alias (RGB-only CONNECT_PROTOCOL shorthand) ─
  CONNECT_MAKER: z.looseObject({
    nodeUrl: NonEmptyString,
    jwt: z.optional(z.string()),
  }),

  // ── dApp ↔ wallet handshake ─────────────────────────────────────────────
  // WEBAPP_REQUEST is the entry point for every dApp action that crosses
  // the content-script → background boundary. The `type` field selects the
  // inner handler (webln.enable, signMessage, etc.); `params` is the
  // dApp-supplied payload that handler will read. `domain` / `origin` /
  // `requestedOrigin` are injected by the dispatcher from `sender` after
  // schema validation, so they're optional here — but `type` is mandatory
  // because the handler can't route without it. looseObject keeps the
  // shape forward-compatible with new dApp actions that haven't shipped yet.
  WEBAPP_REQUEST: z.looseObject({
    type: NonEmptyString,
    params: z.optional(z.looseObject({})),
    domain: z.optional(z.string()),
    origin: z.optional(z.string()),
    requestedOrigin: z.optional(z.string()),
  }),
  // CONFIRMATION_RESPONSE comes back from the confirmation popup after the
  // user clicks Approve or Deny. `requestId` is a `crypto.randomUUID()`
  // generated in the background; we don't constrain it to UUID format here
  // because a future scheme change shouldn't require updating this schema.
  CONFIRMATION_RESPONSE: z.object({
    approved: z.boolean(),
    requestId: NonEmptyString,
    responseData: z.optional(
      z.object({
        timedOut: z.optional(z.boolean()),
        closed: z.optional(z.boolean()),
        methods: z.optional(z.array(NonEmptyString)),
        nostrPreset: z.optional(z.enum(["reasonable", "paranoid"])),
        remember: z.optional(z.boolean()),
        rememberScope: z.optional(z.enum(["op", "all"])),
        rememberTtlMs: z.optional(SafePositiveInt),
      }),
    ),
  }),
} as const satisfies Partial<Record<BackgroundAction, unknown>>;

export type MessageAction = keyof typeof MessageSchemas;

export type ValidatedPayload<A extends MessageAction> = z.infer<(typeof MessageSchemas)[A]>;

export function hasSchema(action: string): action is MessageAction {
  return Object.prototype.hasOwnProperty.call(MessageSchemas, action);
}

/**
 * Validate a message payload against the registered schema for its action.
 * Throws a plain Error with a precise field path on failure; callers wrap it
 * in the protocol's error type. Returns the parsed (potentially-coerced)
 * payload — adapters and storage layers should use this value, not the
 * original `data` blob, so that unknown fields stay stripped.
 */
export function validatePayload<A extends MessageAction>(
  action: A,
  data: unknown,
): ValidatedPayload<A> {
  const result = z.safeParse(MessageSchemas[action], data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".") || "(root)";
    throw new Error(`Invalid payload for ${action}: ${path}: ${issue?.message}`);
  }
  return result.data as ValidatedPayload<A>;
}

export function validateBackgroundPayload(action: BackgroundAction, data: unknown): unknown {
  if (hasSchema(action)) return validatePayload(action, data);
  const result = z.safeParse(PassthroughObject, data ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".") || "(root)";
    throw new Error(`Invalid payload for ${action}: ${path}: ${issue?.message}`);
  }
  return result.data;
}
