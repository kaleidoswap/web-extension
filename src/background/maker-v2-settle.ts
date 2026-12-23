/**
 * maker-rs v2 venue — settling swaps after the fact.
 *
 * Two jobs: refunding a submarine lockup the maker failed, and claiming a
 * reverse swap's lockup once it confirms. Both are alarm-driven, and both work
 * on either chain a swap settles on: on-chain BTC or Liquid. The
 * reverse claim has its own rules, documented at `claimMakerV2ReverseSwap`:
 * the maker's word is never what releases a preimage.
 *
 * A submarine swap asks nothing of this wallet while it goes right: the maker
 * pays the invoice and claims the lockup itself. This module is for when it
 * goes wrong — the maker fails to pay, or the swap expires with the lockup
 * still out — and the lockup has to come back.
 *
 * Driven two ways, through the same code path:
 *
 * - the `makerV2Watch` alarm, which polls every funded swap's status and
 *   refunds the ones the maker gave up on. MV3 evicts an idle worker, so the
 *   watcher polls on an alarm instead of holding the SDK's WebSocket open;
 * - a manual "Refund" in the swap screen's list, for a user who would rather
 *   not wait for the next tick.
 *
 * ## Cooperative first, script path after the timeout
 *
 * The cooperative refund sends the stored per-swap swapAuth through the SDK.
 * A refused cooperative refund falls back to the script path only once the
 * timeout is reached. Restored swaps without credentials retain that fallback.
 *
 * ## Idempotence
 *
 * The refund transaction is persisted (txid + hex) before it is broadcast. A
 * retry after a broadcast that failed, timed out or was interrupted by an
 * eviction resends those exact bytes instead of building a second refund to a
 * fresh signature. A broadcast remains pending until Esplora confirms it;
 * dropped transactions are rebroadcast, even while locked. Concurrent calls for
 * one swap — the alarm and a click landing together — share one promise.
 *
 * ## Refundable on the maker's word, or on the chain's
 *
 * A swap the maker reports failed or expired (`SUBMARINE_REFUNDABLE_STATUSES`)
 * is refunded as above. A swap the maker still reports live but has not
 * started paying (`SUBMARINE_UNPAID_LIVE_STATUSES`) is refunded too once the
 * lockup chain's tip reaches the timeout block. The maker's view of expiry
 * can lag the chain, so the wallet uses the script path in this case.
 * A swap whose invoice the maker is paying or has paid is never
 * refunded on height alone (see `SUBMARINE_UNPAID_LIVE_STATUSES`).
 *
 * BTC and L-BTC lockups pay their own refund fee. The asset lockups (USDT on
 * RGB, L-USDT) are refunded by their own paths below — the RGB-L1 wallet's
 * colored HTLC spend, and a wallet-funded PSET whose L-BTC pays the fee — and
 * are not done on the maker's word: `transaction.claimed` ends one only once
 * this wallet's Esplora shows the lockup spent ("Asset submarines" below).
 */

import { noteLiquidTransactionBroadcast } from "@/background/assets";
import { rememberOwnSpend } from "@/background/own-spends";
import { liquidPolicyAssetId } from "@/lib/wallet/liquid-assets";
import {
  getRgbRefundPartialSig,
  SwapMasterKey,
  SwapScript,
  type LiquidPsetParams,
  type Network,
  type PreparedLiquidSpend,
  type SwapClient,
  type TxParams,
} from "kaleidoswap";
import { decodeInvoice } from "@getalby/lightning-tools";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

import { getDefaultLiquidEsplora, getDefaultRgbL1Indexer } from "@/lib/config";
import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { translateNotificationText } from "@/background/notification-i18n";
import { sanitizeStoredProtocolConfigs } from "@/lib/wallet/networks";
import {
  firstUnusedRgbL1VanillaAddress,
  type BitcoinChain,
  type OwnBitcoinAddress,
} from "@/lib/wallet/rgb-l1-btc-address";
import { liquidAddressScriptPubkey } from "@/background/liquid-address";
import { assertFeeOutputClaim } from "@/background/liquid-fee-output-claim-check";
import { withProtocolAdapter, type MiddlewareDeps } from "@/background/middleware";
import type { LiquidPsetFunder } from "@/protocols/liquid/pset-types";
import type {
  RgbHtlcAllocation,
  RgbHtlcFunder,
  RgbHtlcOperation,
  RgbHtlcWallet,
} from "@/protocols/rgb-l1/htlc-types";
import {
  assertApprovedReceive,
  LIQUID_ASSET_SPEND_MAX_FEE_SAT,
  LIQUID_FEE_RESERVE_SAT,
  LIQUID_PSET_UNSUPPORTED,
  lbtcAssetIdFor,
  RGB_FUNDING_UNSUPPORTED,
  type MakerV2AssetCapabilities,
} from "@/background/maker-v2-assets";
import {
  CHAIN_ABANDONED_STATUSES,
  CHAIN_LOCKUP_HINT_STATUSES,
  CHAIN_REFUNDABLE_STATUSES,
  REVERSE_ABANDONED_STATUSES,
  REVERSE_LOCKUP_HINT_STATUSES,
  SUBMARINE_REFUNDABLE_STATUSES,
  SUBMARINE_MAKER_PAYING_STATUSES,
  SUBMARINE_SETTLED_STATUSES,
  assertLockupWithinBound,
  canonicalWireStatus,
  chainAccountLabel,
  claimFeeOutputSat,
  claimsFromFeeOutput,
  getMakerV2Client,
  sdkClaimsFromFeeOutput,
  getMakerV2SwapRecord,
  withSwapMaker,
  isAssetSubmarine,
  isAssetLockup,
  isChain,
  isChainActive,
  isChainAssetClaim,
  isChainClaimDead,
  isChainRefundAwaitingUser,
  isLiquidAssetReverse,
  isRefundActive,
  isReverse,
  isReverseActive,
  isRgbReverse,
  isSelfRefundableLockup,
  isSubmarineActive,
  settlesOnChain,
  loadMakerV2Config,
  loadMakerV2Swaps,
  markMakerV2SwapFunded,
  postMakerV2RgbLock,
  rgbLockSchema,
  recordChain,
  recordClaimChain,
  recordNetwork,
  REVERSE_PAYMENT_PROTOCOLS,
  reserveMakerV2ReversePayment,
  resolveMakerV2Network,
  reversePreimageFor,
  submarineTimeoutHeight,
  swapsAwaitingClaim,
  unpaidLiveStatuses,
  updateMakerV2Swap,
  type MakerV2ChainTip,
  type MakerV2SwapRecord,
  type ReversePaymentProtocol,
  type SwapChain,
} from "@/background/maker-v2";

const settleLog = log.scope("MakerV2Settle");

export const MAKER_V2_WATCH_ALARM = "makerV2Watch";
/** Liquid blocks are a minute apart; polling faster buys nothing. */
const WATCH_INTERVAL_MINUTES = 1;

/**
 * Liquid fee rate for a refund or claim. The network's floor is 0.1 sat/vB; a little
 * over it so a rounding difference between the SDK's size estimate and the
 * relay's measurement cannot leave the refund under the minimum. On Liquid
 * this is a few dozen sats.
 */
const LIQUID_REFUND_FEE_SAT_PER_VB = 0.12;

/**
 * Bitcoin fee rate bounds for a refund or claim, in sat/vB. The floor sits
 * over the 1 sat/vB relay minimum for the same rounding reason as Liquid's;
 * the ceiling keeps a broken fee estimate from spending the swap on fees.
 */
const BITCOIN_MIN_FEE_SAT_PER_VB = 1.5;
const BITCOIN_MAX_FEE_SAT_PER_VB = 200;
/** Esplora fee-estimate target, in blocks: next couple of blocks. */
const BITCOIN_FEE_TARGET_BLOCKS = "2";
/** Confirmations a Bitcoin lock needs before a claim reveals the preimage. */
const BITCOIN_CLAIM_CONFIRMATIONS = 3;
/**
 * The same for a Liquid lockup. Liquid blocks are signed by the federation
 * and a transaction is final at two confirmations, so two is the depth past
 * which a lockup cannot be undone; it costs about a minute.
 */
const LIQUID_CLAIM_CONFIRMATIONS = 2;
/** Liquid blocks before the maker's timeout at which a new claim is no longer published. */
const CLAIM_SAFETY_MARGIN_BLOCKS_LIQUID = 60;
/** The same for a Bitcoin claim: blocks are ten times slower, so six is about an hour. */
const CLAIM_SAFETY_MARGIN_BLOCKS_BITCOIN = 6;

export interface MakerV2SettleDeps {
  /** The unlocked wallet's mnemonic, or null while locked. */
  getMnemonic(): Promise<string | null>;
  /** A wallet-owned Liquid receive address. */
  getLiquidAddress(): Promise<string>;
  /** A wallet-owned on-chain BTC receive address (RGB-L1's vanilla wallet, connected). */
  getBitcoinAddress(): Promise<string>;
  /**
   * This wallet's own BTC address for a refund on `network`'s chain: from the
   * RGB-L1 wallet when it is online there, else derived offline from the seed
   * (same vanilla descriptor), so a refund never waits on rgb-lib.
   */
  getRefundBitcoinAddress?(network: Network): Promise<string>;
  /** Whether the RGB-L1 account is online on `network`'s chain right now. */
  isBitcoinAccountOnline?(network: Network): boolean | Promise<boolean>;
  /** The RGB-L1 wallet's HTLC claim surface, for USDT-RGB payouts. */
  getRgbHtlcWallet?(): Promise<RgbHtlcWallet>;
  /** Funds a USDT-RGB submarine lock. Throws {@link RGB_FUNDING_UNSUPPORTED} while missing. */
  getRgbHtlcFunder?(): Promise<RgbHtlcFunder>;
  /** Funds an L-USDT claim or refund PSET. Throws {@link LIQUID_PSET_UNSUPPORTED} while missing. */
  getLiquidPsetFunder?(): Promise<LiquidPsetFunder>;
  /** Confirmed L-BTC in the Liquid account, in sats: what pays L-USDT fees. */
  getLiquidFeeBalanceSat?(): Promise<number>;
}

export type { RgbHtlcAllocation, RgbHtlcOperation, RgbHtlcWallet };

const RGB_HTLC_METHODS: ReadonlyArray<keyof RgbHtlcWallet> = [
  "acceptRgbHtlcLock",
  "rgbHtlcPayoutAddress",
  "prepareRgbHtlcSpend",
  "getRgbHtlcOperation",
  "listRgbHtlcOperationsSpending",
  "markRgbHtlcBroadcast",
  "applyRgbHtlcOperation",
  "provideRgbHtlcReceive",
  "abortRgbHtlcOperation",
];

/** The adapter's HTLC surface, or null when its engine predates it. */
export function asRgbHtlcWallet(adapter: unknown): RgbHtlcWallet | null {
  const candidate = adapter as Record<string, unknown> | null;
  if (!candidate) return null;
  return RGB_HTLC_METHODS.every((m) => typeof candidate[m] === "function")
    ? (candidate as unknown as RgbHtlcWallet)
    : null;
}

/** Probe the implementation behind lazy RGB adapters before offering an invoice. */
export async function supportsRgbHtlcWallet(adapter: unknown): Promise<boolean> {
  return (
    asRgbHtlcWallet(adapter) !== null &&
    (await missingEngineMethods(adapter, RGB_HTLC_METHODS)).length === 0
  );
}

/** A wallet-owned address on `chain`, for a refund or claim to pay. */
export function settleAddressFor(deps: MakerV2SettleDeps, chain: SwapChain): Promise<string> {
  return chain === "bitcoin" ? deps.getBitcoinAddress() : deps.getLiquidAddress();
}

/** A wallet-owned address on `chain` for a refund: Bitcoin needs no rgb-lib online. */
export function refundAddressFor(
  deps: MakerV2SettleDeps,
  chain: SwapChain,
  network: Network,
): Promise<string> {
  if (chain !== "bitcoin") return deps.getLiquidAddress();
  return deps.getRefundBitcoinAddress
    ? deps.getRefundBitcoinAddress(network)
    : deps.getBitcoinAddress();
}

// ── The refund's Bitcoin account ───────────────────────────────────────────

/**
 * Why this wallet has no Bitcoin address to refund to. The on-chain BTC
 * account is the node-less RGB-L1 wallet:
 * - `off`: never connected (or disconnected) in Settings;
 * - `rln`: RGB runs on an RLN node, so the node-less wallet is not loaded;
 * - `network`: it is on another network than the swap;
 * - `not-connected`: it is set up for this network but not connected (its
 *   connect failed, or is still running).
 */
export type RefundDestinationIssue =
  | { readonly code: "off" }
  | { readonly code: "rln" }
  | { readonly code: "network"; readonly accountNetwork: string }
  | { readonly code: "not-connected"; readonly accountNetwork: string };

/**
 * The account a Bitcoin refund pays: always the node-less RGB-L1 account's
 * vanilla wallet on the swap's chain. `state` says whether that account is
 * online now ("online"), or why not; the address is this wallet's own either
 * way, and the coins show up once the account syncs.
 */
export interface RefundDestinationAccount {
  readonly chain: BitcoinChain;
  readonly state: "online" | RefundDestinationIssue["code"];
  readonly accountNetwork?: string;
}

/** The swap network's Bitcoin chain: signet swaps lock on Mutinynet. */
export function bitcoinChainFor(network: Network): BitcoinChain {
  return network === "mainnet" ? "mainnet" : "mutinynet";
}

/** Whether `address` has any transaction, confirmed or in the mempool. */
async function esploraAddressHasHistory(esploraUrl: string, address: string): Promise<boolean> {
  const info = (await esploraJson(`${esploraUrl}/address/${address}`)) as {
    chain_stats?: { tx_count?: unknown };
    mempool_stats?: { tx_count?: unknown };
  } | null;
  const chain = Number(info?.chain_stats?.tx_count);
  const mempool = Number(info?.mempool_stats?.tx_count);
  if (!Number.isFinite(chain) || !Number.isFinite(mempool)) {
    throw new Error("the indexer did not report the address history");
  }
  return chain + mempool > 0;
}

/**
 * This wallet's first unused vanilla BTC address on `network`'s chain,
 * derived from the mnemonic like rgb-lib derives it. Needs only the indexer,
 * never the RGB-L1 wallet: a refund must not wait on rgb-lib being online,
 * or on its store being consistent.
 */
export async function derivedBitcoinAddress(
  mnemonic: string,
  network: Network,
): Promise<OwnBitcoinAddress> {
  const esploraUrl = await bitcoinEsploraFor(network);
  return firstUnusedRgbL1VanillaAddress(mnemonic, bitcoinChainFor(network), (address) =>
    esploraAddressHasHistory(esploraUrl, address),
  );
}

/** What stands between this wallet and a Bitcoin address on `swapNetwork`. */
export async function bitcoinAccountIssue(
  swapNetwork: Network = "signet",
): Promise<RefundDestinationIssue> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.PROTOCOLS, STORAGE_KEYS.RGB_MODE]);
  if (((stored[STORAGE_KEYS.RGB_MODE] as string | undefined) ?? "l1") === "rln") {
    return { code: "rln" };
  }
  const l1 = sanitizeStoredProtocolConfigs(
    stored[STORAGE_KEYS.PROTOCOLS] as Parameters<typeof sanitizeStoredProtocolConfigs>[0],
  ).rgbL1 as { network?: unknown; connected?: unknown };
  const accountNetwork = typeof l1.network === "string" ? l1.network : "";
  if (l1.connected !== true) return { code: "off" };
  const expected = swapNetwork === "mainnet" ? "mainnet" : "mutinynet";
  if (accountNetwork !== expected) return { code: "network", accountNetwork };
  return { code: "not-connected", accountNetwork };
}

/** Whether the node-less RGB-L1 wallet is connected on `network`'s chain now. */
async function rgbL1OnlineOn(middleware: MiddlewareDeps, network: Network): Promise<boolean> {
  const adapter = middleware.protocolManager.getAdapter("RGB_L1");
  if (!adapter?.isConnected()) return false;
  const issue = await bitcoinAccountIssue(network);
  // Connected, in node-less mode, on this chain: everything but the connect is in order.
  return issue.code === "not-connected";
}

/** Deps for callers that hold the protocol manager (routes, the alarm). */
export function makerV2SettleDeps(
  middleware: MiddlewareDeps,
  getMnemonic: () => Promise<string | null>,
): MakerV2SettleDeps {
  return {
    getMnemonic,
    async getLiquidAddress() {
      const liquid = await withProtocolAdapter(middleware, "LIQUID");
      const address = (await liquid.getReceiveAddress())?.address;
      if (!address) throw new Error("the Liquid account returned no receive address");
      return address;
    },
    async isBitcoinAccountOnline(network: Network) {
      return rgbL1OnlineOn(middleware, network);
    },
    async getBitcoinAddress() {
      // RGB-L1 holds this wallet's on-chain BTC. Without an asset id it
      // answers with its vanilla BTC address, so a claim lands in spendable
      // BTC and never on a UTXO rgb-lib keeps for RGB allocations.
      const bitcoin = await withProtocolAdapter(middleware, "RGB_L1");
      const received = await bitcoin.getReceiveAddress();
      if (!received?.address || received.format !== "BTC_ADDRESS") {
        throw new Error("the Bitcoin account returned no BTC receive address");
      }
      return received.address;
    },
    async getRefundBitcoinAddress(target: Network) {
      // The same vanilla wallet. Online on this chain, it reveals its next
      // address itself. Otherwise (off, still connecting, a store that fails
      // its consistency check) that wallet's address is derived from the
      // seed: a refund of BTC must not depend on rgb-lib being online.
      if (await rgbL1OnlineOn(middleware, target)) {
        const bitcoin = middleware.protocolManager.getAdapter("RGB_L1");
        const received = await bitcoin?.getReceiveAddress().catch(() => null);
        if (received?.address && received.format === "BTC_ADDRESS") return received.address;
      }
      const mnemonic = await getMnemonic();
      if (!mnemonic) throw new Error("Unlock the wallet to get a Bitcoin address");
      const own = await derivedBitcoinAddress(mnemonic, target);
      settleLog.info("Bitcoin address derived offline (RGB-L1 not online)", { index: own.index });
      return own.address;
    },
    async getRgbHtlcWallet() {
      const adapter = await withProtocolAdapter(middleware, "RGB_L1");
      if (!(await supportsRgbHtlcWallet(adapter))) {
        throw new Error("This wallet's RGB engine cannot claim USDT-RGB swaps yet");
      }
      return adapter as unknown as RgbHtlcWallet;
    },
    async getRgbHtlcFunder() {
      const adapter = await withProtocolAdapter(middleware, "RGB_L1");
      const missing = await missingEngineMethods(adapter, [
        "fundRgbHtlcLock",
        "rgbHtlcLockConsignment",
        ...RGB_HTLC_METHODS,
      ]);
      if (missing.length > 0) {
        settleLog.info("USDT-RGB submarine unavailable", { missing });
        throw new Error(RGB_FUNDING_UNSUPPORTED);
      }
      return adapter as unknown as RgbHtlcFunder;
    },
    async getLiquidPsetFunder() {
      const adapter = await withProtocolAdapter(middleware, "LIQUID");
      const missing = await missingEngineMethods(adapter, ["fundLiquidPset"]);
      if (missing.length > 0) throw new Error(LIQUID_PSET_UNSUPPORTED);
      return adapter as unknown as LiquidPsetFunder;
    },
    async getLiquidFeeBalanceSat() {
      const liquid = await withProtocolAdapter(middleware, "LIQUID");
      const balance = (await liquid.getBtcBalance()) as { confirmed?: unknown } | null;
      const confirmed = Number(balance?.confirmed ?? 0);
      return Number.isFinite(confirmed) ? confirmed : 0;
    },
  };
}

/**
 * Which of `names` the engine behind `adapter` lacks. A lazy wrapper's own
 * forwarders always exist, so it is asked about the engine it loads.
 */
async function missingEngineMethods(adapter: unknown, names: readonly string[]): Promise<string[]> {
  const candidate = adapter as {
    missingMethods?: (n: readonly string[]) => Promise<string[]>;
  } & Record<string, unknown>;
  if (typeof candidate.missingMethods === "function") return candidate.missingMethods(names);
  return names.filter((name) => typeof candidate[name] !== "function");
}

/**
 * Whether each asset route can run on this wallet right now. Shown on the
 * swap card, and enforced again by the background before a create, a lockup
 * or a payment, so no swap is made that this wallet could not finish.
 */
export async function makerV2AssetCapabilities(
  deps: MakerV2SettleDeps,
): Promise<MakerV2AssetCapabilities> {
  const probe = async (
    get?: () => Promise<unknown>,
    fallback = "Not available in this wallet.",
  ) => {
    if (!get) return { ready: false, reason: fallback };
    try {
      await get();
      return { ready: true };
    } catch (err) {
      return { ready: false, reason: errorMessage(err) };
    }
  };
  const [usdtRgbToLightning, liquidUsdt] = await Promise.all([
    probe(
      deps.getRgbHtlcFunder ? () => deps.getRgbHtlcFunder!() : undefined,
      RGB_FUNDING_UNSUPPORTED,
    ),
    probe(
      deps.getLiquidPsetFunder ? () => deps.getLiquidPsetFunder!() : undefined,
      LIQUID_PSET_UNSUPPORTED,
    ),
  ]);
  return {
    usdtRgbToLightning,
    liquidUsdt,
    liquidUsdtClaimsFromFeeOutput: sdkClaimsFromFeeOutput(),
  };
}

/**
 * Refuse an L-USDT step when the Liquid account cannot pay its L-BTC fees:
 * the lockup or claim transaction, and the PSET that refunds or claims the
 * HTLC. Without L-BTC an L-USDT lockup could not even be refunded.
 */
export async function assertLiquidFeeReserve(deps: MakerV2SettleDeps): Promise<void> {
  if (!deps.getLiquidFeeBalanceSat) throw new Error("The Liquid account is not available");
  const balance = await deps.getLiquidFeeBalanceSat();
  if (balance < LIQUID_FEE_RESERVE_SAT) {
    throw new Error(
      `L-USDT swaps pay their network fees in L-BTC: keep at least ${LIQUID_FEE_RESERVE_SAT} sat ` +
        `of L-BTC in the Liquid account (it holds ${balance}).`,
    );
  }
}

export type MakerV2RefundOutcome =
  | { readonly state: "broadcast"; readonly txid: string }
  | { readonly state: "confirmed"; readonly txid: string }
  | {
      readonly state: "waiting";
      readonly refundableAtHeight: number;
      readonly currentHeight: number | null;
    }
  | { readonly state: "not-refundable"; readonly status: string; readonly reason?: string }
  /** Refundable, but only on the user's confirmation (see isChainRefundAwaitingUser). */
  | { readonly state: "awaiting-confirmation"; readonly status: string };

/** What the user approved on the refund review. */
export interface MakerV2RefundOptions {
  /** The user reviewed and confirmed this refund. */
  readonly userConfirmed?: boolean;
  /** The fee rate the review showed; the refund never pays more per vbyte. */
  readonly maxFeeSatPerVb?: number;
}

// ── Chain access ───────────────────────────────────────────────────────────

/**
 * Esplora REST base for the swap's Liquid chain.
 *
 * A plain Esplora the user configured for the same network wins. A waterfalls
 * endpoint does not serve Esplora's broadcast and tip routes, so with quick
 * sync on (the default) this falls back to the public Esplora for the network.
 */
async function liquidEsploraFor(network: Network): Promise<string> {
  const liquidNet = network === "mainnet" ? "mainnet" : "testnet";
  const stored = await chrome.storage.local.get([STORAGE_KEYS.PROTOCOLS]);
  const protocols = stored[STORAGE_KEYS.PROTOCOLS] as
    Parameters<typeof sanitizeStoredProtocolConfigs>[0] | undefined;
  const liquid = sanitizeStoredProtocolConfigs(protocols).liquid;
  const custom = typeof liquid.esploraUrl === "string" ? liquid.esploraUrl.trim() : "";
  if (custom && liquid.network === liquidNet && liquid.waterfalls === false) {
    return custom.replace(/\/+$/, "");
  }
  return getDefaultLiquidEsplora(liquidNet).replace(/\/+$/, "");
}

/**
 * Esplora REST base for the swap's Bitcoin chain: the RGB-L1 account's own
 * indexer when it is an Esplora on the same network (rgb-lib only speaks
 * Esplora over HTTP, so it always is one), otherwise the default indexer for
 * the network — KaleidoSwap's Mutinynet Esplora on signet, the same chain the
 * signet maker locks on.
 */
export async function bitcoinEsploraFor(network: Network): Promise<string> {
  const bitcoinNet = network === "mainnet" ? "mainnet" : "mutinynet";
  const stored = await chrome.storage.local.get([STORAGE_KEYS.PROTOCOLS]);
  const protocols = stored[STORAGE_KEYS.PROTOCOLS] as
    Parameters<typeof sanitizeStoredProtocolConfigs>[0] | undefined;
  const rgbL1 = sanitizeStoredProtocolConfigs(protocols).rgbL1 as {
    network: string;
    indexerUrl?: unknown;
  };
  const custom = typeof rgbL1.indexerUrl === "string" ? rgbL1.indexerUrl.trim() : "";
  if (custom && /^https?:\/\//i.test(custom) && rgbL1.network === bitcoinNet) {
    return custom.replace(/\/+$/, "");
  }
  return getDefaultRgbL1Indexer(bitcoinNet).replace(/\/+$/, "");
}

/** Esplora REST base for the chain `record` settles on. */
export function esploraForRecord(record: MakerV2SwapRecord): Promise<string> {
  const network = recordNetwork(record);
  return recordChain(record) === "bitcoin" ? bitcoinEsploraFor(network) : liquidEsploraFor(network);
}

/**
 * Fee rate for a refund or claim on `chain`. Liquid pays its floor plus
 * margin. Bitcoin pays Esplora's estimate for the next couple of blocks,
 * clamped, and the floor when the estimate cannot be read — a slow
 * confirmation is retried by the watcher; a refused one is not cheaper.
 */
async function settleFeeRate(chain: SwapChain, esploraUrl: string): Promise<number> {
  if (chain === "liquid") return LIQUID_REFUND_FEE_SAT_PER_VB;
  try {
    const estimates = (await esploraJson(`${esploraUrl}/fee-estimates`)) as Record<string, unknown>;
    const rate = Number(estimates?.[BITCOIN_FEE_TARGET_BLOCKS]);
    if (Number.isFinite(rate) && rate > 0) {
      return Math.min(Math.max(rate, BITCOIN_MIN_FEE_SAT_PER_VB), BITCOIN_MAX_FEE_SAT_PER_VB);
    }
  } catch (err) {
    settleLog.warn("fee estimate unavailable; paying the floor", { error: errorMessage(err) });
  }
  return BITCOIN_MIN_FEE_SAT_PER_VB;
}

/** The `TxParams` Esplora field for `chain`. */
function esploraParam(
  chain: SwapChain,
  esploraUrl: string,
): Pick<TxParams, "bitcoinEsploraUrl" | "liquidEsploraUrl"> {
  return chain === "bitcoin" ? { bitcoinEsploraUrl: esploraUrl } : { liquidEsploraUrl: esploraUrl };
}

/** Broadcast a built refund or claim through this wallet's Esplora for `chain`. */
async function broadcastOn(
  tx: {
    broadcast(network: string, bitcoin?: string | null, liquid?: string | null): Promise<string>;
  },
  chain: SwapChain,
  network: Network,
  esploraUrl: string,
): Promise<string> {
  if (chain === "bitcoin") {
    const txid = await tx.broadcast(network, esploraUrl, undefined);
    // The send guards must never take a claim or refund for the send they judge.
    await rememberOwnSpend(txid);
    return txid;
  }
  try {
    const txid = await tx.broadcast(network, undefined, esploraUrl);
    await rememberOwnSpend(txid);
    return txid;
  } finally {
    // A claim or refund spends from, or pays into, this wallet's Liquid
    // account. A rejected broadcast may still have reached the network, so
    // the snapshot is dropped either way; a needless rescan costs nothing.
    noteLiquidTransactionBroadcast();
  }
}

/** A transaction's raw hex from this wallet's Esplora, or null when unreadable. */
async function rawTransaction(esploraUrl: string, txid: string): Promise<string | null> {
  try {
    const res = await fetch(`${esploraUrl}/tx/${txid}/hex`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const hex = (await res.text()).trim();
    return /^(?:[0-9a-f]{2})+$/i.test(hex) ? hex : null;
  } catch {
    return null;
  }
}

async function tipHeight(esploraUrl: string): Promise<number | null> {
  try {
    const res = await fetch(`${esploraUrl}/blocks/tip/height`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const height = Number((await res.text()).trim());
    return Number.isSafeInteger(height) ? height : null;
  } catch {
    return null;
  }
}

/** Whether the network already knows `txid` (mempool or chain). */
async function esploraHasTx(esploraUrl: string, txid: string): Promise<boolean> {
  try {
    const res = await fetch(`${esploraUrl}/tx/${txid}/status`, {
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Resend a refund or claim already built and recorded.
 *
 * `BtcLikeTransaction` cannot be rebuilt from hex on the JS side, so a resend
 * goes straight to Esplora's `POST /tx` — the same endpoint the SDK's own
 * `broadcast` uses.
 */
async function rebroadcast(
  esploraUrl: string,
  hex: string,
  txid: string,
  chain: SwapChain,
): Promise<void> {
  await rememberOwnSpend(txid);
  if (await esploraHasTx(esploraUrl, txid)) return;
  // Like a first broadcast: the wallet's Liquid state changes whether or
  // not this attempt's response arrives.
  if (chain === "liquid") noteLiquidTransactionBroadcast();
  const res = await fetch(`${esploraUrl}/tx`, {
    method: "POST",
    body: hex,
    signal: AbortSignal.timeout(20_000),
  });
  if (res.ok) return;
  const body = (await res.text().catch(() => "")).slice(0, 300);
  // Accepted between the status check and the post.
  if (await esploraHasTx(esploraUrl, txid)) return;
  throw new Error(`Esplora refused the transaction (${res.status}): ${body}`);
}

/** The lockup's input is gone — spent by the maker's claim or another refund. */
function isInputSpentError(message: string): boolean {
  return /missingorspent|missing-inputs|bad-txns-inputs|already spent/i.test(message);
}

// ── Refund ─────────────────────────────────────────────────────────────────

const inFlight = new Map<string, Promise<unknown>>();

function oncePerSwap<T>(id: string, work: () => Promise<T>): Promise<T> {
  const running = inFlight.get(id);
  if (running) return running as Promise<T>;
  const next = work().finally(() => inFlight.delete(id));
  inFlight.set(id, next);
  return next;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Refund a funded submarine swap the maker failed or let expire.
 *
 * `knownStatus` lets the watcher pass the status it just polled instead of
 * asking the maker twice. Throws for a swap that cannot be refunded from here
 * (unfunded, L-USDT, created before refund data was stored); answers
 * `waiting` while the timelock has not passed and `not-refundable` while the
 * maker still reports the swap as live and its timeout block has not been
 * reached — or, past it, while the maker is paying or has paid the invoice.
 */
/** Read a proxy-free lock's consignment back from the RGB wallet that funded it. */
async function recoverRgbLockConsignment(
  record: MakerV2SwapRecord,
  wallet: RgbHtlcWallet,
): Promise<MakerV2SwapRecord> {
  if (
    !record.rgbLock ||
    !record.fundedTxid ||
    typeof wallet.rgbHtlcLockConsignment !== "function"
  ) {
    return record;
  }
  const found = await wallet.rgbHtlcLockConsignment({
    assetId: record.rgbLock.assetId,
    lockTxid: record.fundedTxid,
  });
  if (!found?.consignment || !Number.isInteger(found.vout) || found.vout < 0) return record;
  settleLog.info("RGB lock consignment recovered from the wallet", { id: record.id });
  return updateMakerV2Swap(record.id, {
    rgbLockConsignment: found.consignment,
    rgbLockVout: found.vout,
    lastError: undefined,
  });
}

export function refundMakerV2Swap(
  id: string,
  deps: MakerV2SettleDeps,
  knownStatus?: string,
  options: MakerV2RefundOptions = {},
): Promise<MakerV2RefundOutcome> {
  return oncePerSwap(id, () => refundOnce(id, deps, knownStatus, options));
}

async function refundOnce(
  id: string,
  deps: MakerV2SettleDeps,
  knownStatus?: string,
  options: MakerV2RefundOptions = {},
): Promise<MakerV2RefundOutcome> {
  let record = await getMakerV2SwapRecord(id);
  if (!record) throw new Error(`unknown swap ${id}`);
  if (isReverse(record))
    throw new Error(`swap ${id} is a reverse swap — it is claimed, not refunded`);
  // A built claim has revealed the preimage: the maker takes the Bitcoin
  // lockup with it, and a refund would race a claim this wallet already made.
  // Unless the claim is dead: the maker's lockup it spends is gone (refunded
  // by the maker, or lost) and the chain never took the claim.
  if (isChain(record) && record.claimTxid && !record.refundTxid) {
    const approved = options.userConfirmed || record.refundApprovedAt;
    if (!(approved && isChainClaimDead(record))) {
      throw new Error(`swap ${id} has a claim out — it is settled by the claim, not refunded`);
    }
    const claimEsplora = await (recordClaimChain(record) === "bitcoin"
      ? bitcoinEsploraFor(recordNetwork(record))
      : liquidEsploraFor(recordNetwork(record)));
    // Throws when the chain cannot be read: only "not found" is absent.
    if ((await esploraTxState(claimEsplora, record.claimTxid)) !== "unknown") {
      throw new Error(`swap ${id}: its claim ${record.claimTxid} is on chain — it is not refunded`);
    }
  }
  // An interrupted send may have broadcast without returning its txid.
  // The SDK locates the lockup on chain before constructing its refund;
  // keep this recovery available without trusting a maker-supplied txid.
  if (!record.fundedTxid && !record.fundingStartedAt)
    throw new Error(`swap ${id} was never funded — nothing to refund`);
  if (record.refundConfirmedAt && record.refundTxid) {
    return { state: "confirmed", txid: record.refundTxid };
  }
  const network = recordNetwork(record);
  const chain = recordChain(record);
  const esploraUrl = await esploraForRecord(record);
  // Saved bytes need neither the seed, the current account network nor the maker.
  if (record.refundTxid) return settleSavedRefund(record, esploraUrl, deps);

  const mnemonic = await deps.getMnemonic();
  if (!mnemonic) throw new Error("Unlock the wallet to refund a swap");
  // The refund pays an account address, which must be on the lockup's chain.
  // A wallet moved to the other network leaves the swap for later.
  const current = await resolveMakerV2Network(chain);
  if (current !== network) {
    throw new Error(
      `swap ${id} was created on ${network}, but the ${chainAccountLabel(chain)} is on ${current}`,
    );
  }

  let status = knownStatus;
  let makerUnavailable = false;
  if (status === undefined) {
    try {
      const client = await getMakerV2Client(mnemonic);
      status = statusOf(await client.swap(id));
    } catch (err) {
      makerUnavailable = true;
      status = record.status ?? "";
      settleLog.warn("maker unavailable; checking the refund timelock", {
        id,
        error: errorMessage(err),
      });
    }
  }
  if (status !== record.status) record = await updateMakerV2Swap(id, { status });
  // The maker refunded its own lockup, or it was lost: the claim is dead and
  // the Bitcoin lockup is this wallet's, on the user's confirmation.
  const awaitingUser = isChainRefundAwaitingUser(record);
  if (awaitingUser) {
    if (!record.fundedTxid) {
      await reconcileBitcoinFunding(record);
      record = (await getMakerV2SwapRecord(id)) ?? record;
    }
    const spend = await ownLockupSpend(record, esploraUrl);
    if (spend.state === "spent") {
      await updateMakerV2Swap(id, {
        ownLockupSpender: spend.txid,
        lastError: `the lockup was spent by ${spend.txid}, which is not this wallet's refund`,
      });
      settleLog.warn("chain lockup taken before a refund", { id, spender: spend.txid });
      return { state: "not-refundable", status, reason: "the lockup is already spent" };
    }
    // Approved once is approved until it settles: a cooperative refusal
    // leaves the refund to the watcher from the timeout block.
    if (!options.userConfirmed && !record.refundApprovedAt) {
      return { state: "awaiting-confirmation", status };
    }
    if (spend.state === "unknown") {
      throw new Error(`swap ${id}: could not read its lockup from ${esploraUrl}; try again`);
    }
    if (options.userConfirmed) {
      record = await updateMakerV2Swap(id, {
        refundApprovedAt: record.refundApprovedAt ?? Date.now(),
        ...(options.maxFeeSatPerVb ? { refundApprovedFeeRate: options.maxFeeSatPerVb } : {}),
      });
    }
  }
  const failedByMaker =
    awaitingUser ||
    (!makerUnavailable &&
      (isChain(record) ? CHAIN_REFUNDABLE_STATUSES : SUBMARINE_REFUNDABLE_STATUSES).has(
        canonicalWireStatus(status),
      ));
  // A lockup is not settled on the maker's word: the chain says
  // whether the maker took it. Taken (confirmed) ends the swap; still there
  // under a "claimed" maker leaves the timeout refund open.
  let settledButUnspent = false;
  if (
    !failedByMaker &&
    (isAssetSubmarine(record) || (status === "transaction.claimed" && settlesOnChain(record)))
  ) {
    const spend = await ownLockupSpend(record, esploraUrl);
    if (spend.state === "spent") {
      if (spend.confirmed && !record.lockupClaimedAt) {
        await updateMakerV2Swap(id, {
          lockupClaimedAt: Date.now(),
          lockupUnspentSeenAt: undefined,
          lastError: undefined,
        });
        settleLog.info("lockup claimed on chain", { id, spender: spend.txid });
      }
      return { state: "not-refundable", status };
    }
    if (spend.state === "unspent" && SUBMARINE_SETTLED_STATUSES.has(status)) {
      settledButUnspent = status === "transaction.claimed";
      if (!record.lockupUnspentSeenAt) {
        record = await updateMakerV2Swap(id, { lockupUnspentSeenAt: Date.now() });
      }
    }
  }
  let height: number | null | undefined;
  if (!failedByMaker) {
    // A transport failure must not veto an on-chain timeout. Keep any known
    // paying/paid status conservative, but do not require an unavailable maker
    // to declare failure. An actual unknown wire status is still refused.
    const eligible =
      settledButUnspent ||
      (isChain(record) && makerUnavailable) ||
      (makerUnavailable
        ? !SUBMARINE_MAKER_PAYING_STATUSES.has(status) && !SUBMARINE_SETTLED_STATUSES.has(status)
        : unpaidLiveStatuses(record).has(status));
    if (!eligible || !(isSelfRefundableLockup(record) || isAssetLockup(record))) {
      return { state: "not-refundable", status };
    }
    const timeout = submarineTimeoutHeight(record);
    if (timeout === undefined) return { state: "not-refundable", status };
    height = await tipHeight(esploraUrl);
    if (height === null || height < timeout) return { state: "not-refundable", status };
  }
  if (!isSelfRefundableLockup(record) && !isAssetLockup(record)) {
    throw new Error(
      `swap ${id} locked ${record.pairId.split("/")[0]}, which this wallet cannot refund`,
    );
  }
  const createResponse = record.createResponse;
  if (!createResponse) {
    throw new Error(
      `swap ${id} was created before this wallet stored refund data. Use "Recover swaps" ` +
        "to fetch its script from the maker.",
    );
  }

  const timeoutBlockHeight = submarineTimeoutHeight(record) ?? Number.NaN;
  if (height === undefined) height = await tipHeight(esploraUrl);
  if (
    record.refundableAtHeight !== undefined &&
    (height === null || height < record.refundableAtHeight)
  ) {
    // Already established the cooperative path is refused; nothing changes
    // until the chain reaches the timeout.
    return {
      state: "waiting",
      refundableAtHeight: record.refundableAtHeight,
      currentHeight: height,
    };
  }

  const config = await loadMakerV2Config(null);
  if (!config) throw new Error("The maker-rs v2 venue is not configured");

  if (isAssetLockup(record)) {
    return refundAssetSubmarine({
      record,
      deps,
      mnemonic,
      network,
      esploraUrl,
      failedByMaker,
      height,
      makerUrl: config.makerUrl,
    });
  }

  const key = SwapMasterKey.fromWalletMnemonic(mnemonic, network).deriveSwapKey(
    BigInt(record.refundKeyIndex),
  );
  const script = isChain(record)
    ? SwapScript.fromChain(
        chain,
        network,
        "lockup",
        (createResponse as { lockupDetails: unknown }).lockupDetails,
        key.publicKey,
      )
    : SwapScript.fromSubmarine(chain, network, createResponse, key.publicKey);
  try {
    let refundAddress = record.refundAddress;
    if (!refundAddress) {
      refundAddress = await refundAddressFor(deps, chain, network);
      record = await updateMakerV2Swap(id, { refundAddress });
    }
    // The cooperative refund is authorised by the swap's credential. A record
    // without it (restored, or from before it was kept) gets it back from the
    // maker by proving the swap key: /v2/swap/{id}/auth/challenge + recover.
    let swapAuth = record.swapAuth;
    if (!swapAuth && failedByMaker) {
      swapAuth = await recoverChainSwapAuth(mnemonic, id, key.secretKey);
      if (swapAuth) record = await updateMakerV2Swap(id, { swapAuth });
    }
    const feeRate = await settleFeeRate(chain, esploraUrl);
    const params: TxParams = {
      outputAddress: refundAddress,
      swapId: id,
      keysSecretHex: key.secretKey,
      swapAuth,
      makerBaseUrl: config.makerUrl,
      network,
      ...esploraParam(chain, esploraUrl),
      feeSatPerVb: reviewedFeeRate(
        feeRate,
        options.maxFeeSatPerVb ?? (awaitingUser ? record.refundApprovedFeeRate : undefined),
      ),
    };

    let tx;
    if (!failedByMaker) {
      // Past the timeout with the maker still calling the swap live: the
      // chain allows the script path, and a maker that has not failed the
      // swap has nothing to co-sign for.
      settleLog.info("refunding by timeout", {
        id,
        status,
        height,
        timeoutBlockHeight,
      });
      tx = await script.constructRefund({ ...params, cooperative: false });
    } else {
      try {
        tx = await script.constructRefund(params);
      } catch (cooperativeError) {
        if (
          !Number.isSafeInteger(timeoutBlockHeight) ||
          height === null ||
          height < timeoutBlockHeight
        ) {
          settleLog.info("cooperative refund refused; waiting for the timelock", {
            id,
            height,
            timeoutBlockHeight,
            error: errorMessage(cooperativeError),
          });
          await updateMakerV2Swap(id, {
            refundableAtHeight: timeoutBlockHeight,
            lastError: undefined,
          });
          return {
            state: "waiting",
            refundableAtHeight: timeoutBlockHeight,
            currentHeight: height,
          };
        }
        tx = await script.constructRefund({ ...params, cooperative: false });
      }
    }

    const txid = tx.txid();
    try {
      await updateMakerV2Swap(id, { refundTxid: txid, refundTxHex: tx.hex() });
      await broadcastOn(tx, chain, network, esploraUrl);
    } catch (err) {
      await updateMakerV2Swap(id, { lastError: errorMessage(err) });
      throw err;
    } finally {
      tx.free();
    }
    await updateMakerV2Swap(id, { refundBroadcastAt: Date.now(), lastError: undefined });
    settleLog.info("refund broadcast", { id, txid });
    return { state: "broadcast", txid };
  } finally {
    script.free();
  }
}

// ── Refund review ──────────────────────────────────────────────────────────

/**
 * vbytes of a one-input, one-output refund of a P2TR lockup to a P2TR or
 * P2WPKH address: the cooperative keyspend (one Schnorr signature) and the
 * script path (signature, refund leaf, control block). Rounded up so the
 * estimate shown is never below what is paid.
 */
export const REFUND_VBYTES_COOPERATIVE = 112;
export const REFUND_VBYTES_SCRIPT_PATH = 140;

/** What the refund review shows before the user confirms. */
export type MakerV2RefundPreview =
  | {
      readonly state: "ready" | "waiting";
      /** "cooperative": signed with the maker now. "script": the refund leaf, from the timeout block. */
      readonly path: "cooperative" | "script";
      /** This wallet's own Bitcoin address the refund pays; null while unavailable. */
      readonly destination: string | null;
      /** The account behind `destination`, and whether it is online. */
      readonly destinationAccount: RefundDestinationAccount;
      /** Why no address could be had (wallet locked, indexer unreachable): retry. */
      readonly destinationError?: string;
      readonly lockupTxid: string;
      readonly lockupVout: number;
      readonly lockupSat: number;
      readonly lockupConfirmed: boolean;
      readonly feeSatPerVb: number;
      readonly estimatedFeeSat: number;
      /** lockupSat less the estimated fee. */
      readonly receiveSat: number;
      readonly timeoutBlockHeight: number | null;
      readonly currentHeight: number | null;
      /** Blocks until the script-path refund is valid; 0 when it already is. */
      readonly blocksRemaining: number | null;
      /** A cooperative refund needs the swap credential; recovered from the maker when missing. */
      readonly swapAuthStored: boolean;
    }
  | { readonly state: "refunding" | "refunded"; readonly txid: string }
  /** Not a Bitcoin lockup: refunded by its own path, to this wallet's own account. */
  | { readonly state: "direct" }
  | { readonly state: "not-refundable"; readonly reason: string };

/** Estimated fee of a refund on `path` at `feeSatPerVb`, in whole sats. */
export function estimateRefundFeeSat(path: "cooperative" | "script", feeSatPerVb: number): number {
  const vbytes = path === "cooperative" ? REFUND_VBYTES_COOPERATIVE : REFUND_VBYTES_SCRIPT_PATH;
  return Math.ceil(vbytes * feeSatPerVb);
}

/**
 * The review of a Bitcoin lockup refund (a chain swap, or a BTC submarine):
 * this wallet's destination, the lockup read from its own Esplora, the fee
 * at the current rate, and the path (cooperative now, or the refund leaf from
 * the timeout block). Builds and signs nothing. Fixes the refund address on
 * the record, so the refund pays the address the review showed.
 */
export async function previewMakerV2Refund(
  id: string,
  deps: MakerV2SettleDeps,
): Promise<MakerV2RefundPreview> {
  let record = await getMakerV2SwapRecord(id);
  if (!record) throw new Error(`unknown swap ${id}`);
  if (record.refundTxid) {
    return record.refundConfirmedAt
      ? { state: "refunded", txid: record.refundTxid }
      : { state: "refunding", txid: record.refundTxid };
  }
  if (isReverse(record) || recordChain(record) !== "bitcoin" || isAssetLockup(record)) {
    // L-USDT and USDT-RGB lockups keep their own refund path, unreviewed.
    return isReverse(record)
      ? { state: "not-refundable", reason: "a reverse swap is claimed" }
      : { state: "direct" };
  }
  if (record.ownLockupSpender) {
    return { state: "not-refundable", reason: "the lockup is already spent" };
  }
  if (!record.fundedTxid) {
    await reconcileBitcoinFunding(record);
    record = (await getMakerV2SwapRecord(id)) ?? record;
  }
  const esploraUrl = await esploraForRecord(record);
  const own = await ownLockupOutput(record, esploraUrl);
  if (!own || typeof own.value !== "number") {
    return { state: "not-refundable", reason: "the lockup is not on this wallet's Esplora" };
  }
  const spend = await ownLockupSpend(record, esploraUrl);
  if (spend.state === "spent") {
    return { state: "not-refundable", reason: "the lockup is already spent" };
  }
  // The lockup and the fee are shown whatever the destination's state. The
  // destination is this wallet's own vanilla BTC address on the swap's chain:
  // from the RGB-L1 wallet when it is online, else derived from the seed.
  let destination: string | null = record.refundAddress ?? null;
  let destinationError: string | undefined;
  const swapNetwork = recordNetwork(record);
  if (!destination) {
    try {
      destination = await refundAddressFor(deps, "bitcoin", swapNetwork);
      record = await updateMakerV2Swap(id, { refundAddress: destination });
    } catch (err) {
      destinationError = errorMessage(err);
      settleLog.warn("refund review: no Bitcoin address to refund to", { id });
    }
  }
  const online = (await deps.isBitcoinAccountOnline?.(swapNetwork)) ?? false;
  const accountIssue = online ? null : await bitcoinAccountIssue(swapNetwork);
  const destinationAccount: RefundDestinationAccount = {
    chain: bitcoinChainFor(swapNetwork),
    state: accountIssue ? accountIssue.code : "online",
    ...(accountIssue && "accountNetwork" in accountIssue
      ? { accountNetwork: accountIssue.accountNetwork }
      : {}),
  };
  const timeout = submarineTimeoutHeight(record) ?? null;
  const height = await tipHeight(esploraUrl);
  const blocksRemaining =
    timeout === null || height === null ? null : Math.max(0, timeout - height);
  const makerFailed =
    isChainRefundAwaitingUser(record) ||
    refundableStatusesFor(record).has(canonicalWireStatus(record.status));
  // A maker that already refused to co-sign leaves the refund leaf.
  const path: "cooperative" | "script" =
    makerFailed && record.refundableAtHeight === undefined ? "cooperative" : "script";
  const feeSatPerVb = reviewedFeeRate(await settleFeeRate("bitcoin", esploraUrl), undefined);
  const estimatedFeeSat = estimateRefundFeeSat(path, feeSatPerVb);
  return {
    state: path === "script" && blocksRemaining !== 0 ? "waiting" : "ready",
    path,
    destination,
    destinationAccount,
    ...(destinationError ? { destinationError } : {}),
    lockupTxid: own.txid,
    lockupVout: own.vout,
    lockupSat: own.value,
    lockupConfirmed: own.confirmed,
    feeSatPerVb,
    estimatedFeeSat,
    receiveSat: Math.max(0, own.value - estimatedFeeSat),
    timeoutBlockHeight: timeout,
    currentHeight: height,
    blocksRemaining,
    swapAuthStored: Boolean(record.swapAuth),
  };
}

function refundableStatusesFor(record: MakerV2SwapRecord): ReadonlySet<string> {
  return isChain(record) ? CHAIN_REFUNDABLE_STATUSES : SUBMARINE_REFUNDABLE_STATUSES;
}

/**
 * The fee rate to pay: the current estimate, never above what the review
 * showed the user.
 */
export function reviewedFeeRate(current: number, reviewed: number | undefined): number {
  if (reviewed === undefined || !Number.isFinite(reviewed) || reviewed <= 0) return current;
  return Math.max(BITCOIN_MIN_FEE_SAT_PER_VB, Math.min(current, reviewed));
}

/**
 * Recover a swap's `X-Swap-Auth` from the maker with the swap key (SDK
 * `recoverSwapAuth`: `/v2/swap/{id}/auth/challenge`, signed, then
 * `/auth/recover`). Null when the maker cannot be reached or refuses; the
 * refund then falls back to the script path once the timeout passes.
 */
async function recoverChainSwapAuth(
  mnemonic: string,
  id: string,
  keySecretHex: string,
): Promise<string | undefined> {
  try {
    const client = await getMakerV2Client(mnemonic);
    const recovered = await client.recoverSwapAuth(id, keySecretHex);
    return typeof recovered === "string" && recovered ? recovered : undefined;
  } catch (err) {
    settleLog.warn("could not recover the swap credential", { id, error: errorMessage(err) });
    return undefined;
  }
}

/** Follow saved refund bytes until confirmation, including after worker restarts. */
async function settleSavedRefund(
  record: MakerV2SwapRecord,
  esploraUrl: string,
  deps?: MakerV2SettleDeps,
): Promise<MakerV2RefundOutcome> {
  const txid = record.refundTxid as string;
  try {
    const state = await esploraTxState(esploraUrl, txid);
    // A USDT refund is done once the USDT is back in the RGB-L1 wallet's
    // state, not only once the BTC transaction confirms.
    if (
      state !== "unknown" &&
      record.rgbLock &&
      isAssetSubmarine(record) &&
      !record.rgbProvidedAt
    ) {
      if (!deps?.getRgbHtlcWallet) throw new Error("USDT-RGB refunds need the RGB-L1 account");
      record = await finishRgbRefund(record, await deps.getRgbHtlcWallet(), txid);
    }
    if (state === "confirmed") {
      await updateMakerV2Swap(record.id, {
        refundBroadcastAt: record.refundBroadcastAt ?? Date.now(),
        refundConfirmedAt: Date.now(),
        lastError: undefined,
      });
      return { state: "confirmed", txid };
    }
    if (state === "unknown") {
      if (!record.refundTxHex) throw new Error(`refund ${txid} has no stored transaction bytes`);
      await rebroadcast(esploraUrl, record.refundTxHex, txid, recordChain(record));
    }
    await updateMakerV2Swap(record.id, {
      refundBroadcastAt: record.refundBroadcastAt ?? Date.now(),
      lastError: undefined,
    });
    return { state: "broadcast", txid };
  } catch (err) {
    // Never discard signed bytes on an ambiguous error or mempool conflict.
    await updateMakerV2Swap(record.id, { lastError: errorMessage(err) });
    throw err;
  }
}

// ── Asset submarines ───────────────────────────────────────────────────────
//
// USDT on RGB and L-USDT lockups. The BTC rules hold — bytes stored before
// broadcast, one settle per swap, the refund pays this wallet's own address on
// the lockup chain — with three differences:
//
// - Settled is the chain's word, not the maker's. `transaction.claimed` ends
//   the swap only once this wallet's Esplora shows the lockup output spent in
//   a block (`lockupClaimedAt`). Still unspent past the timeout, it is
//   refunded like any timed-out lockup.
// - An L-USDT refund cannot pay its fee in L-USDT. The SDK builds a PSET that
//   pins the swap input and a full-value payout; the Liquid account adds L-BTC
//   for the fee (LiquidPsetFunder). Script path only, from the timeout block.
// - A USDT-RGB refund is a colored spend. The RGB-L1 wallet accepts the lock's
//   consignment (the same one the maker was sent), colors the spend so the
//   USDT follows the refund, and is told about the broadcast before it
//   happens. The maker co-signs an early refund once it has failed the swap
//   (`rgb-coop-refund-v1`, authorised by `swapAuth`); otherwise the script
//   path from the timeout. The HTLC's own sats pay the fee.

/** This wallet's lockup output: the funding transaction's output to the swap address. */
async function ownLockupOutput(
  record: MakerV2SwapRecord,
  esploraUrl: string,
): Promise<{ txid: string; vout: number; value?: number; confirmed: boolean } | null> {
  const txid = record.fundedTxid;
  if (!txid || !TXID.test(txid)) return null;
  const tx = (await esploraJson(`${esploraUrl}/tx/${txid}`).catch(() => null)) as {
    status?: { confirmed?: boolean };
    vout?: Array<{ scriptpubkey?: string; scriptpubkey_address?: string; value?: number }>;
  } | null;
  if (!tx) return null;
  // Esplora names a confidential Liquid output by its unconfidential address,
  // so a Liquid lockup is also matched by the script its address pays.
  const script =
    recordChain(record) === "liquid" && record.address
      ? liquidAddressScriptPubkey(record.address)
      : null;
  const vout = (tx.vout ?? []).findIndex(
    (o) =>
      o.scriptpubkey_address === record.address ||
      (script !== null && o.scriptpubkey?.toLowerCase() === script),
  );
  if (vout < 0) return null;
  const value = tx.vout![vout].value;
  return {
    txid,
    vout,
    ...(typeof value === "number" ? { value } : {}),
    confirmed: tx.status?.confirmed === true,
  };
}

/** Whether the chain shows this wallet's lockup spent, and by what. */
async function ownLockupSpend(
  record: MakerV2SwapRecord,
  esploraUrl: string,
): Promise<
  | { readonly state: "spent"; readonly txid: string; readonly confirmed: boolean }
  | { readonly state: "unspent" }
  | { readonly state: "unknown" }
> {
  const own = await ownLockupOutput(record, esploraUrl);
  if (!own) return { state: "unknown" };
  const outspend = (await esploraJson(`${esploraUrl}/tx/${own.txid}/outspend/${own.vout}`).catch(
    () => null,
  )) as { spent?: unknown; txid?: unknown; status?: { confirmed?: unknown } } | null;
  if (!outspend) return { state: "unknown" };
  if (outspend.spent === true && typeof outspend.txid === "string") {
    return { state: "spent", txid: outspend.txid, confirmed: outspend.status?.confirmed === true };
  }
  return { state: "unspent" };
}

/**
 * Build an L-USDT claim or refund: the SDK's caller-funded PSET, its L-BTC fee
 * paid by the Liquid account, then the swap input's witness. Refuses a
 * template that does not move this swap's asset and amount to `outputAddress`.
 */
async function buildLiquidAssetSpend(args: {
  kind: "claim" | "refund";
  record: MakerV2SwapRecord;
  script: SwapScript;
  deps: MakerV2SettleDeps;
  outputAddress: string;
  makerUrl: string;
  network: Network;
  esploraUrl: string;
  lockupTxHex: string;
  keysSecretHex: string;
  preimageHex?: string;
}): Promise<{
  tx: Awaited<ReturnType<PreparedLiquidSpend["finalizeClaim"]>>;
}> {
  const { kind, record, script, deps, network } = args;
  // A chain swap's claim moves the maker's L-USDT lock, not the BTC this wallet sent.
  const units =
    kind === "claim" && isChain(record) ? (record.receiveAmount ?? 0) : record.expectedAmount;
  if (!deps.getLiquidPsetFunder) throw new Error(LIQUID_PSET_UNSUPPORTED);
  const funder = await deps.getLiquidPsetFunder();
  await assertLiquidFeeReserve(deps);
  const params: LiquidPsetParams = {
    outputAddress: args.outputAddress,
    swapId: record.id,
    maxFee: BigInt(LIQUID_ASSET_SPEND_MAX_FEE_SAT),
    quotedFeeCap: BigInt(LIQUID_ASSET_SPEND_MAX_FEE_SAT),
    makerBaseUrl: args.makerUrl,
    network,
    liquidEsploraUrl: args.esploraUrl,
    lockupTxHex: args.lockupTxHex,
  };
  const spend =
    kind === "claim"
      ? await script.prepareLiquidClaim(params)
      : await script.prepareLiquidRefund(params);
  try {
    const template = spend.template();
    const policy = lbtcAssetIdFor(network);
    if (
      template.swapAssetId !== record.assetId ||
      Number(template.amount) !== units ||
      template.policyAssetId !== policy ||
      Number(template.maxFee) > LIQUID_ASSET_SPEND_MAX_FEE_SAT
    ) {
      throw new Error(
        `swap ${record.id}: the L-USDT ${kind} template does not move this swap's ` +
          `${units} units of ${record.assetId}. Not signing it.`,
      );
    }
    const funded = await funder.fundLiquidPset({
      pset: template.pset,
      swapInputIndex: template.swapInputIndex,
      paymentOutputIndex: template.paymentOutputIndex,
      policyAssetId: policy,
      maxFeeSat: Number(template.maxFee),
      outputAddress: args.outputAddress,
      swapAssetId: template.swapAssetId,
      swapAmount: template.amount,
      lockupTxHex: args.lockupTxHex,
    });
    const secrets = funded.paymentOutputSecrets;
    if (secrets.assetId !== record.assetId || BigInt(secrets.value) !== BigInt(template.amount)) {
      throw new Error(`swap ${record.id}: the funded ${kind} does not pay the whole L-USDT lockup`);
    }
    const fundedPset = {
      pset: funded.pset,
      paymentOutputSecrets: { ...secrets, value: BigInt(secrets.value) },
    };
    const tx =
      kind === "claim"
        ? await spend.finalizeClaim(fundedPset, args.keysSecretHex, args.preimageHex ?? "")
        : spend.finalizeRefund(fundedPset, args.keysSecretHex);
    return { tx };
  } finally {
    spend.free();
  }
}

/** After a USDT refund is out: apply it in the RGB-L1 wallet and take the USDT back. */
async function finishRgbRefund(
  record: MakerV2SwapRecord,
  wallet: RgbHtlcWallet,
  txid: string,
): Promise<MakerV2SwapRecord> {
  const lock = record.rgbLock!;
  const operationId = record.rgbRefundOperationId;
  if (!operationId || record.rgbProvidedAt) return record;
  const operation = await wallet.getRgbHtlcOperation(txid);
  if (operation?.status === "prepared") await wallet.applyRgbHtlcOperation(operationId);
  await wallet.provideRgbHtlcReceive({ operationId, assetId: lock.assetId, txid });
  return updateMakerV2Swap(record.id, { rgbProvidedAt: Date.now() });
}

function waitingForTimeout(
  timeout: number | undefined,
  height: number | null | undefined,
): MakerV2RefundOutcome {
  return { state: "waiting", refundableAtHeight: timeout ?? 0, currentHeight: height ?? null };
}

async function refundAssetSubmarine(args: {
  record: MakerV2SwapRecord;
  deps: MakerV2SettleDeps;
  mnemonic: string;
  network: Network;
  esploraUrl: string;
  failedByMaker: boolean;
  height: number | null | undefined;
  makerUrl: string;
}): Promise<MakerV2RefundOutcome> {
  let { record } = args;
  const { deps, mnemonic, network, esploraUrl, failedByMaker, makerUrl } = args;
  const id = record.id;
  const chain = recordChain(record);
  const timeout = submarineTimeoutHeight(record);
  const height = args.height === undefined ? await tipHeight(esploraUrl) : args.height;
  const pastTimeout = timeout !== undefined && typeof height === "number" && height >= timeout;
  const own = await ownLockupOutput(record, esploraUrl);
  if (!own) {
    throw new Error(
      `swap ${id}: this wallet's lockup is not on ${esploraUrl} yet` +
        (record.fundedTxid ? "" : " (its funding transaction was never recorded)"),
    );
  }
  const ownHex = await rawTransaction(esploraUrl, own.txid);
  if (!ownHex) throw new Error(`swap ${id}: could not read the lockup ${own.txid}`);
  const key = SwapMasterKey.fromWalletMnemonic(mnemonic, network).deriveSwapKey(
    BigInt(record.refundKeyIndex),
  );
  const script = isChain(record)
    ? SwapScript.fromChain(
        chain,
        network,
        "lockup",
        (record.createResponse as { lockupDetails: unknown }).lockupDetails,
        key.publicKey,
      )
    : SwapScript.fromSubmarine(chain, network, record.createResponse!, key.publicKey);
  try {
    // ── L-USDT: wallet-funded PSET, script path from the timeout ───────────
    if (!record.rgbLock) {
      if (!pastTimeout) {
        await updateMakerV2Swap(id, { refundableAtHeight: timeout, lastError: undefined });
        return waitingForTimeout(timeout, height);
      }
      let refundAddress = record.refundAddress;
      if (!refundAddress) {
        refundAddress = await deps.getLiquidAddress();
        record = await updateMakerV2Swap(id, { refundAddress });
      }
      const built = await buildLiquidAssetSpend({
        kind: "refund",
        record,
        script,
        deps,
        outputAddress: refundAddress,
        makerUrl,
        network,
        esploraUrl,
        lockupTxHex: ownHex,
        keysSecretHex: key.secretKey,
      });
      return await storeAndBroadcastRefund(record, built.tx, chain, network, esploraUrl, (hex) => {
        // The funded PSET is rebuilt, so the swap input is found by outpoint.
        const spends = spentOutpoints(hex, chain);
        return spends.filter((o) => o.txid === own.txid && o.vout === own.vout).length === 1;
      });
    }

    // ── USDT on RGB: colored spend, cooperative or after the timeout ───────
    const lock = record.rgbLock;
    if (!deps.getRgbHtlcWallet) throw new Error("USDT-RGB refunds need the RGB-L1 account");
    const wallet = await deps.getRgbHtlcWallet();
    if (own.value !== lock.htlcSat) {
      throw new Error(
        `swap ${id}: the lockup carries ${String(own.value)} sat, not the ${lock.htlcSat} it was funded with`,
      );
    }
    const cooperative =
      failedByMaker && !pastTimeout && Boolean(record.swapAuth) && Boolean(lock.cooperativeRefund);
    if (!cooperative && !pastTimeout) {
      await updateMakerV2Swap(id, { refundableAtHeight: timeout, lastError: undefined });
      return waitingForTimeout(timeout, height);
    }
    const lockOutpoint = `${own.txid}:${own.vout}`;
    if (!record.rgbLockAcceptedAt) {
      const endpoint = lock.transportEndpoints?.[0];
      if (!record.rgbLockConsignment && !endpoint) {
        record = await recoverRgbLockConsignment(record, wallet);
      }
      if (!record.rgbLockConsignment && !endpoint) {
        // A refund without the RGB transition would burn the USDT: leave the lock as it is.
        throw new Error(
          `swap ${id}: the RGB wallet holds no consignment for this lock; the USDT stays in the HTLC until it is recovered`,
        );
      }
      const accepted = await wallet.acceptRgbHtlcLock({
        recipientId: lock.recipientId,
        ...(record.rgbLockConsignment
          ? { consignment: record.rgbLockConsignment }
          : { consignmentEndpoint: endpoint }),
        blinding: lock.blinding,
        minConfirmations: lock.minConfirmations,
        assetId: lock.assetId,
        amount: lock.amount,
        lockTxid: own.txid,
        lockVout: own.vout,
        assetSchema: rgbLockSchema(lock.assetId),
      });
      if (accepted.status !== "accepted") return waitingForTimeout(timeout, height);
      record = await updateMakerV2Swap(id, { rgbLockAcceptedAt: Date.now() });
    }
    if (!record.refundAddress) {
      const payout = await wallet.rgbHtlcPayoutAddress({ assetId: lock.assetId });
      record = await updateMakerV2Swap(id, {
        refundAddress: payout.address,
        rgbPayoutRecipientId: payout.recipientId,
      });
    }
    for (const stale of await wallet.listRgbHtlcOperationsSpending(lockOutpoint)) {
      if (stale.status !== "prepared") continue;
      if (stale.broadcast !== "not_attempted") {
        throw new Error(
          `swap ${id}: the RGB wallet holds a broadcast refund (${stale.txid}) this record lost`,
        );
      }
      await wallet.abortRgbHtlcOperation(stale.operationId);
    }
    const feeRate = Math.ceil(await settleFeeRate("bitcoin", esploraUrl));
    const params = {
      outputAddress: record.refundAddress!,
      funding: { kind: "htlcValue" as const, feeRateSatVb: BigInt(feeRate) },
      maxFee: BigInt(lock.htlcSat),
      swapId: id,
      makerBaseUrl: makerUrl,
      network,
      bitcoinEsploraUrl: esploraUrl,
      lockupTxHex: ownHex,
    };
    const spend = cooperative
      ? await script.prepareRgbCooperativeRefund(params)
      : await script.prepareRgbRefund(params);
    try {
      const template = spend.template();
      if (
        template.assetId !== lock.assetId ||
        Number(template.amount) !== lock.amount ||
        template.swapOutpoint !== lockOutpoint
      ) {
        throw new Error(`swap ${id}: the refund template does not spend this wallet's lock`);
      }
      const operation = await wallet.prepareRgbHtlcSpend({
        psbt: template.psbt,
        assetId: lock.assetId,
        outputIndex: template.paymentOutputIndex,
        amount: lock.amount,
        inputOutpoints: [template.swapOutpoint],
      });
      record = await updateMakerV2Swap(id, { rgbRefundOperationId: operation.operationId });
      const allocations = operation.allocations;
      if (
        allocations.length !== 1 ||
        allocations[0].vout !== template.paymentOutputIndex ||
        allocations[0].amount !== lock.amount
      ) {
        await wallet.abortRgbHtlcOperation(operation.operationId);
        throw new Error(`swap ${id}: the colored refund does not return the whole lock`);
      }
      const colored = {
        psbt: operation.coloredPsbt,
        allocations: allocations.map((a) => ({
          assetId: a.assetId,
          vout: a.vout,
          amount: BigInt(a.amount!),
        })),
      };
      let finalized;
      if (cooperative) {
        try {
          const session = spend.beginCooperativeRefund(colored, key.secretKey, id);
          try {
            const client = await getMakerV2Client(mnemonic);
            const response = await getRgbRefundPartialSig(
              client,
              id,
              session.request(),
              record.swapAuth!,
            );
            finalized = session.complete(response, key.secretKey);
          } finally {
            session.free();
          }
        } catch (err) {
          // The maker would not co-sign: nothing left the wallet. Wait for
          // the timeout, from which the script path needs no maker.
          await wallet.abortRgbHtlcOperation(operation.operationId);
          settleLog.info("cooperative USDT refund refused; waiting for the timelock", {
            id,
            error: errorMessage(err),
          });
          await updateMakerV2Swap(id, {
            refundableAtHeight: timeout,
            rgbRefundOperationId: undefined,
            lastError: undefined,
          });
          return waitingForTimeout(timeout, height);
        }
      } else {
        finalized = spend.finalizeRefund(colored, key.secretKey);
      }
      const tx = finalized.transaction;
      if (!tx) throw new Error(`swap ${id}: the HTLC-funded refund is not final`);
      const outcome = await storeAndBroadcastRefund(
        record,
        tx,
        "bitcoin",
        network,
        esploraUrl,
        (hex) => {
          const spends = spentOutpoints(hex, "bitcoin");
          return (
            tx.txid() === operation.txid &&
            spends.length === 1 &&
            `${spends[0].txid}:${spends[0].vout}` === lockOutpoint
          );
        },
        () => wallet.markRgbHtlcBroadcast(operation.operationId),
      );
      try {
        const latest = await getMakerV2SwapRecord(id);
        if (latest && outcome.state === "broadcast") {
          await finishRgbRefund(latest, wallet, outcome.txid);
        }
      } catch (err) {
        // The refund is out; the watcher finishes the hand-over next tick.
        await updateMakerV2Swap(id, { lastError: errorMessage(err) });
      }
      return outcome;
    } finally {
      spend.free();
    }
  } finally {
    script.free();
  }
}

/**
 * Store refund bytes, then broadcast them — the same order as every other
 * refund. `spendsOwnLockup` must confirm the bytes spend this wallet's lockup
 * before anything is stored.
 */
async function storeAndBroadcastRefund(
  record: MakerV2SwapRecord,
  tx: {
    txid(): string;
    hex(): string;
    free(): void;
    broadcast(network: string, bitcoin?: string | null, liquid?: string | null): Promise<string>;
  },
  chain: SwapChain,
  network: Network,
  esploraUrl: string,
  spendsOwnLockup: (hex: string) => boolean,
  beforeBroadcast?: () => Promise<void>,
): Promise<MakerV2RefundOutcome> {
  const id = record.id;
  let txid: string;
  try {
    txid = tx.txid();
    const hex = tx.hex();
    if (!spendsOwnLockup(hex)) {
      const message =
        "the refund the SDK built does not spend this wallet's lockup. Not sending it.";
      await updateMakerV2Swap(id, { lastError: message });
      throw new Error(`swap ${id}: ${message}`);
    }
    await updateMakerV2Swap(id, { refundTxid: txid, refundTxHex: hex });
    await beforeBroadcast?.();
    await broadcastOn(tx, chain, network, esploraUrl);
  } catch (err) {
    await updateMakerV2Swap(id, { lastError: errorMessage(err) });
    throw err;
  } finally {
    tx.free();
  }
  await updateMakerV2Swap(id, { refundBroadcastAt: Date.now(), lastError: undefined });
  settleLog.info("asset refund broadcast", { id, txid });
  return { state: "broadcast", txid };
}

// ── Reverse claim ──────────────────────────────────────────────────────────

export type MakerV2ClaimOutcome =
  /** The network has the claim; the watcher follows it until it confirms. */
  | { readonly state: "broadcast"; readonly txid: string }
  /** The chain shows the claim confirmed. Done. */
  | { readonly state: "confirmed"; readonly txid: string }
  /** No confirmed lockup to claim yet (or the maker gave the swap up). */
  | { readonly state: "not-claimable"; readonly status: string; readonly reason?: string }
  /** The lockup was spent by a transaction that is not this wallet's claim. */
  | { readonly state: "lost"; readonly txid: string };

/** L-BTC's asset id on the Liquid chain a swap network locks on. */
function lbtcAssetId(network: Network): string {
  return liquidPolicyAssetId(network);
}

export interface LockupOutpoint {
  readonly txid: string;
  readonly vout: number;
}

/** What the wallet's own Esplora says about a reverse swap's lockup. */
export type LockupVerification =
  | { readonly state: "confirmed"; readonly outpoints: readonly LockupOutpoint[] }
  | {
      readonly state: "unconfirmed" | "missing" | "mismatch";
      readonly detail: string;
      /** Unconfirmed only: the deepest matching lockup output, and the depth required. */
      readonly confirmations?: number;
      readonly needed?: number;
      readonly txid?: string;
    };

/**
 * The SDK's claim of an L-USDT lockup from its L-BTC claim-fee output. Typed
 * here until the installed SDK declares it; {@link claimsFromFeeOutput} only
 * says yes when it is there.
 */
interface FeeOutputClaimScript {
  constructLiquidFeeOutputClaim(
    preimageHex: string,
    feeOutputSat: bigint,
    params: TxParams,
  ): ReturnType<SwapScript["constructClaim"]>;
}

interface EsploraUtxo {
  txid?: unknown;
  vout?: unknown;
  status?: { confirmed?: unknown; block_height?: unknown } | null;
  value?: unknown;
  asset?: unknown;
  valuecommitment?: unknown;
  assetcommitment?: unknown;
}

const TXID = /^[0-9a-f]{64}$/;

/** Why an output at the lockup address is not the agreed lockup, or null. */
function lockupOutputProblem(
  utxo: EsploraUtxo,
  expectedAmount: number,
  asset: string,
  hasBlindingKey: boolean,
  assetLabel = "L-BTC",
): string | null {
  const unit = assetLabel === "L-BTC" ? "sat" : "units";
  const explicit = utxo.value !== undefined || utxo.asset !== undefined;
  const confidential = utxo.valuecommitment !== undefined || utxo.assetcommitment !== undefined;
  if (explicit && confidential) return "mixes explicit and confidential fields";
  if (explicit) {
    if (utxo.asset !== asset) return `carries asset ${String(utxo.asset)}, not ${assetLabel}`;
    if (utxo.value !== expectedAmount) {
      return `carries ${String(utxo.value)} ${unit}, not the ${expectedAmount} ${unit} agreed`;
    }
    return null;
  }
  if (confidential) {
    if (typeof utxo.valuecommitment !== "string" || typeof utxo.assetcommitment !== "string") {
      return "is missing a commitment";
    }
    if (!hasBlindingKey) return "is confidential, and the swap has no blinding key to open it";
    // swap-sdk v0.10.0 LiquidSwapScript.select_utxo calls decode_swap_output
    // and requires exact value for SwapTxKind::Claim (liquid.rs:716-758).
    // The asset and amount behind the commitments are opened with the swap's
    // blinding key, locally, by the SDK while it builds the claim for this
    // exact outpoint — see claimOnce.
    return null;
  }
  return "carries neither an explicit nor a confidential amount";
}

/** Why a Bitcoin output at the lockup address is not the agreed lockup, or null. */
function bitcoinLockupOutputProblem(utxo: EsploraUtxo, expectedAmount: number): string | null {
  if (
    utxo.asset !== undefined ||
    utxo.valuecommitment !== undefined ||
    utxo.assetcommitment !== undefined
  ) {
    return "carries Liquid fields, so this is not a Bitcoin Esplora";
  }
  if (typeof utxo.value !== "number") return "carries no amount";
  if (utxo.value !== expectedAmount) {
    return `carries ${utxo.value} sat, not the ${expectedAmount} sat agreed`;
  }
  return null;
}

/**
 * Look for the reverse swap's lockup on this wallet's own Esplora for the
 * swap's chain and network — never the maker's word for it.
 *
 * Asks for the unspent outputs at the lockup address, so every candidate is
 * bound to the lockup script by Esplora itself. A candidate counts only when
 * it is in a block and carries the agreed amount. On Bitcoin every output is
 * explicit and checked here. On Liquid an explicit output must also be L-BTC;
 * a confidential one must carry both commitments, and the swap must hold the
 * blinding key that opens them. Throws when Esplora cannot be read: no answer
 * is not "unconfirmed", and a claim must not go ahead on it.
 */
/**
 * The output a claim spends: a reverse swap's lockup, or a chain swap's
 * Liquid lockup (the maker's side, not the Bitcoin one this wallet funded).
 */
interface ClaimLockupSpec {
  readonly address: string;
  readonly amount: number;
  readonly chain: SwapChain;
  readonly asset: string;
  readonly assetLabel: string;
  readonly hasBlindingKey: boolean;
}

function claimLockupSpec(record: MakerV2SwapRecord): ClaimLockupSpec {
  if (isChain(record)) {
    const side = record.createResponse?.claimDetails as
      { lockupAddress?: unknown; blindingKey?: unknown } | undefined;
    const lusdt = isChainAssetClaim(record);
    return {
      address: typeof side?.lockupAddress === "string" ? side.lockupAddress : "",
      amount: record.receiveAmount ?? 0,
      chain: recordClaimChain(record),
      asset: lusdt && record.assetId ? record.assetId : lbtcAssetId(recordNetwork(record)),
      assetLabel: lusdt ? "L-USDT" : "L-BTC",
      hasBlindingKey: typeof side?.blindingKey === "string",
    };
  }
  const lusdt = isLiquidAssetReverse(record);
  return {
    address: record.address,
    amount: record.expectedAmount,
    chain: recordChain(record),
    asset: lusdt && record.assetId ? record.assetId : lbtcAssetId(recordNetwork(record)),
    assetLabel: lusdt ? "L-USDT" : "L-BTC",
    hasBlindingKey: typeof record.createResponse?.blindingKey === "string",
  };
}

export async function verifyReverseLockup(
  record: MakerV2SwapRecord,
  esploraUrl: string,
): Promise<LockupVerification> {
  const spec = claimLockupSpec(record);
  if (!spec.address) return { state: "mismatch", detail: "the swap has no lockup address" };
  let body: unknown;
  try {
    const res = await fetch(`${esploraUrl}/address/${encodeURIComponent(spec.address)}/utxo`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
  } catch (err) {
    throw new Error(
      `could not read the lockup from ${esploraUrl} (${errorMessage(err)}); ` +
        "not claiming until the chain can be checked",
      { cause: err },
    );
  }
  if (!Array.isArray(body)) {
    throw new Error(`${esploraUrl} returned no UTXO list for the lockup address`);
  }
  const onBitcoin = spec.chain === "bitcoin";
  // Revealing the preimage is irreversible: wait beyond a single-block fork.
  const depth = onBitcoin ? BITCOIN_CLAIM_CONFIRMATIONS : LIQUID_CLAIM_CONFIRMATIONS;
  const tip = await tipHeight(esploraUrl);
  if (tip === null || tip <= 0) {
    throw new Error(
      `could not verify ${onBitcoin ? "Bitcoin" : "Liquid"} confirmation depth; not claiming`,
    );
  }
  const { asset, hasBlindingKey } = spec;
  const confirmed: LockupOutpoint[] = [];
  const problems: string[] = [];
  let unconfirmed = 0;
  let deepest: { confirmations: number; txid?: string } = { confirmations: 0 };
  for (const entry of body as EsploraUtxo[]) {
    const txid = typeof entry?.txid === "string" ? entry.txid : "";
    const vout = entry?.vout;
    if (!TXID.test(txid) || typeof vout !== "number" || !Number.isSafeInteger(vout) || vout < 0) {
      problems.push("a malformed UTXO entry");
      continue;
    }
    const problem = onBitcoin
      ? bitcoinLockupOutputProblem(entry, spec.amount)
      : lockupOutputProblem(entry, spec.amount, asset, hasBlindingKey, spec.assetLabel);
    if (problem) {
      problems.push(`${txid}:${vout} ${problem}`);
      continue;
    }
    const height = entry.status?.block_height;
    if (
      entry.status?.confirmed === true &&
      typeof height === "number" &&
      Number.isSafeInteger(height) &&
      height > 0 &&
      tip - height + 1 >= depth
    ) {
      confirmed.push({ txid, vout });
    } else {
      unconfirmed += 1;
      const depthNow =
        typeof height === "number" && Number.isSafeInteger(height) && height > 0
          ? Math.max(0, tip - height + 1)
          : 0;
      if (depthNow >= deepest.confirmations) deepest = { confirmations: depthNow, txid };
    }
  }
  if (confirmed.length > 0) return { state: "confirmed", outpoints: confirmed };
  if (unconfirmed > 0) {
    return {
      state: "unconfirmed",
      detail: `the ${onBitcoin ? "Bitcoin" : "Liquid"} lockup needs at least ${depth} confirmations`,
      confirmations: deepest.confirmations,
      needed: depth,
      txid: deepest.txid,
    };
  }
  if (problems.length > 0) {
    return {
      state: "mismatch",
      detail: `no output at the lockup address matches: ${problems.join("; ")}`,
    };
  }
  return { state: "missing", detail: "no lockup output at the swap address on chain" };
}

function readVarint(bytes: Uint8Array, at: number): [number, number] {
  const first = bytes[at];
  if (first === undefined) throw new Error("truncated transaction");
  if (first < 0xfd) return [first, at + 1];
  const width = first === 0xfd ? 2 : first === 0xfe ? 4 : 8;
  if (at + 1 + width > bytes.length) throw new Error("truncated transaction");
  let value = 0;
  for (let i = width - 1; i >= 0; i--) value = value * 256 + bytes[at + 1 + i];
  if (!Number.isSafeInteger(value)) throw new Error("varint out of range");
  return [value, at + 1 + width];
}

/**
 * The outpoints a transaction spends, read straight from its bytes. Used to
 * see which output the SDK actually built a claim against.
 *
 * Elements: version, the one flag byte Elements always writes, then the
 * inputs. Bitcoin: version, the segwit marker and flag when present (a claim
 * spends a taproot output, so it always is), then the inputs.
 */
export function spentOutpoints(hex: string, chain: SwapChain = "liquid"): LockupOutpoint[] {
  const bytes = hexToBytes(hex);
  let at = 4;
  if (chain === "bitcoin") {
    // A legacy transaction cannot have zero inputs, so a zero here is the
    // segwit marker, which must be followed by flag 1.
    if (bytes[at] === 0) {
      if (bytes[at + 1] !== 1) throw new Error("not a Bitcoin transaction");
      at += 2;
    }
  } else {
    const flag = bytes[at];
    if (flag !== 0 && flag !== 1) throw new Error("not an Elements transaction");
    at += 1;
  }
  const [count, afterCount] = readVarint(bytes, at);
  at = afterCount;
  const spent: LockupOutpoint[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 36 > bytes.length) throw new Error("truncated transaction");
    const txid = bytesToHex(bytes.slice(at, at + 32).reverse());
    at += 32;
    const raw =
      (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
    at += 4;
    // Elements issuance (bit 31) and peg-in (bit 30) inputs carry extra data
    // a claim never has; refuse rather than mis-parse.
    if (chain === "liquid" && raw !== 0xffffffff && raw >= 0x40000000)
      throw new Error("unexpected issuance or peg-in input");
    let scriptLength: number;
    [scriptLength, at] = readVarint(bytes, at);
    at += scriptLength + 4;
    if (at > bytes.length) throw new Error("truncated transaction");
    spent.push({ txid, vout: raw });
  }
  return spent;
}

/** Esplora's view of `txid`: in a block, in the mempool, or not known. */
async function esploraTxState(
  esploraUrl: string,
  txid: string,
): Promise<"confirmed" | "mempool" | "unknown"> {
  const res = await fetch(`${esploraUrl}/tx/${txid}/status`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return "unknown";
  if (!res.ok) throw new Error(`Esplora answered ${res.status} for ${txid}`);
  const status = (await res.json().catch(() => ({}))) as { confirmed?: unknown };
  return status?.confirmed === true ? "confirmed" : "mempool";
}

async function esploraJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Esplora answered ${res.status} for ${url}`);
  return res.json();
}

/** Signal from {@link settleSavedClaim}: the saved claim can never confirm,
 * and a confirmed lockup is there to build a new one against. */
const REBUILD = Symbol("rebuild");

/**
 * The lockup a saved claim spends is gone from under it. Whose spend is it?
 *
 * Only this wallet can produce a spend of a reverse lockup that is not the
 * maker's timeout refund: the claim leaf needs this wallet's signature and the
 * preimage, the keyspend needs this wallet's MuSig2 partial signature. So a
 * spending input that carries the preimage, or a single keyspend signature, is
 * a claim of ours (an earlier build, say) and is adopted; anything else is
 * the maker's refund.
 */
async function resolveSpentLockup(
  record: MakerV2SwapRecord,
  esploraUrl: string,
): Promise<MakerV2ClaimOutcome | typeof REBUILD | null> {
  const id = record.id;
  const claimTxid = record.claimTxid as string;
  const lockup =
    record.lockupTxid !== undefined && record.lockupVout !== undefined
      ? { txid: record.lockupTxid, vout: record.lockupVout }
      : record.claimTxHex
        ? spentOutpoints(record.claimTxHex, recordClaimChain(record))[0]
        : undefined;
  if (!lockup) return null;
  const outspend = (await esploraJson(
    `${esploraUrl}/tx/${lockup.txid}/outspend/${lockup.vout}`,
  )) as { spent?: unknown; txid?: unknown; vin?: unknown; status?: { confirmed?: unknown } };
  if (outspend?.spent !== true || typeof outspend.txid !== "string") {
    // The output the claim spends does not exist (a lockup that never made it
    // into a block). If a confirmed lockup is there now, claim that instead —
    // the old claim can never confirm.
    const now = await verifyReverseLockup(record, esploraUrl);
    const elsewhere =
      now.state === "confirmed" &&
      !now.outpoints.some((o) => o.txid === lockup.txid && o.vout === lockup.vout);
    return elsewhere ? REBUILD : null;
  }
  const spender = outspend.txid;
  const confirmed = outspend.status?.confirmed === true;
  if (spender === claimTxid) {
    if (confirmed) return markClaimConfirmed(record, claimTxid);
    await updateMakerV2Swap(id, {
      claimBroadcastAt: record.claimBroadcastAt ?? Date.now(),
      lastError: undefined,
    });
    return { state: "broadcast", txid: claimTxid };
  }
  const tx = (await esploraJson(`${esploraUrl}/tx/${spender}`)) as {
    vin?: Array<{ witness?: unknown }>;
  };
  const vin = typeof outspend.vin === "number" ? outspend.vin : -1;
  const witness = tx?.vin?.[vin]?.witness;
  const items = Array.isArray(witness) ? witness.filter((w) => typeof w === "string") : [];
  const hash = record.preimageHash?.toLowerCase();
  const revealsOurPreimage = items.some((item) => {
    try {
      return bytesToHex(sha256(hexToBytes(item))) === hash;
    } catch {
      return false;
    }
  });
  if (revealsOurPreimage || items.length === 1) {
    let claimTxHex: string | undefined;
    try {
      const res = await fetch(`${esploraUrl}/tx/${spender}/hex`, {
        signal: AbortSignal.timeout(10_000),
      });
      claimTxHex = res.ok ? (await res.text()).trim() : undefined;
    } catch {
      claimTxHex = undefined;
    }
    settleLog.info("adopting an earlier claim found on chain", { id, txid: spender });
    await updateMakerV2Swap(id, {
      claimTxid: spender,
      ...(claimTxHex ? { claimTxHex } : {}),
      lockupTxid: lockup.txid,
      lockupVout: lockup.vout,
      claimBroadcastAt: record.claimBroadcastAt ?? Date.now(),
      ...(confirmed ? { claimConfirmedAt: Date.now() } : {}),
      lastError: undefined,
    });
    return { state: confirmed ? "confirmed" : "broadcast", txid: spender };
  }
  const message = `the lockup was spent by ${spender}, which is not this wallet's claim`;
  settleLog.warn("reverse lockup lost", { id, spender });
  await updateMakerV2Swap(id, { lockupLostAt: Date.now(), lastError: message });
  return { state: "lost", txid: spender };
}

async function markClaimConfirmed(
  record: MakerV2SwapRecord,
  txid: string,
): Promise<MakerV2ClaimOutcome> {
  await updateMakerV2Swap(record.id, {
    claimBroadcastAt: record.claimBroadcastAt ?? Date.now(),
    claimConfirmedAt: Date.now(),
    lastError: undefined,
  });
  settleLog.info("claim confirmed", { id: record.id, txid });
  return { state: "confirmed", txid };
}

/**
 * Drive a claim that is already built to confirmation, from the chain alone:
 * no seed, no maker. Resends the recorded bytes — never a second claim —
 * until Esplora shows them in a block. Throws (with the bytes kept) when the
 * network cannot be reached or refuses them for a reason the chain does not
 * explain.
 */
async function settleSavedClaim(
  record: MakerV2SwapRecord,
  esploraUrl: string,
): Promise<MakerV2ClaimOutcome | typeof REBUILD> {
  const id = record.id;
  const txid = record.claimTxid as string;
  let seen: "confirmed" | "mempool" | "unknown";
  try {
    seen = await esploraTxState(esploraUrl, txid);
  } catch {
    // Unknown is not "dropped": resending is harmless if it is out already.
    seen = "unknown";
  }
  if (seen === "confirmed") return markClaimConfirmed(record, txid);
  if (seen === "mempool") {
    if (!record.claimBroadcastAt || record.lastError) {
      await updateMakerV2Swap(id, {
        claimBroadcastAt: record.claimBroadcastAt ?? Date.now(),
        lastError: undefined,
      });
    }
    return { state: "broadcast", txid };
  }
  try {
    if (!record.claimTxHex) {
      throw new Error(`the network does not have claim ${txid}, and its bytes are not stored`);
    }
    await rebroadcast(esploraUrl, record.claimTxHex, txid, recordChain(record));
  } catch (err) {
    const message = errorMessage(err);
    if (isInputSpentError(message)) {
      const resolved = await resolveSpentLockup(record, esploraUrl).catch(() => null);
      if (resolved) return resolved;
    }
    await updateMakerV2Swap(id, { lastError: message });
    throw err;
  }
  await updateMakerV2Swap(id, {
    claimBroadcastAt: record.claimBroadcastAt ?? Date.now(),
    lastError: undefined,
  });
  settleLog.info("claim rebroadcast", { id, txid });
  return { state: "broadcast", txid };
}

/**
 * The CLTV height a refund leaf script enforces: the number pushed right before
 * OP_CHECKLOCKTIMEVERIFY (0xb1). Read from the script the SDK builds the claim
 * against, never from the maker's separate `timeoutBlockHeight` field. Null
 * when the script carries no readable locktime.
 */
export function refundLeafLocktime(output: unknown): number | null {
  if (typeof output !== "string" || !/^(?:[0-9a-f]{2})+$/i.test(output)) return null;
  const bytes = hexToBytes(output);
  // Walk the script as opcodes and pushes, so a 0xb1 byte inside pushed data
  // (a key, a hash) is never mistaken for OP_CHECKLOCKTIMEVERIFY.
  let at = 0;
  let previous: { start: number; end: number } | null = null;
  let locktime: number | null = null;
  let seen = 0;
  while (at < bytes.length) {
    const op = bytes[at];
    let dataStart = at + 1;
    let length = 0;
    if (op >= 0x01 && op <= 0x4b) length = op;
    else if (op === 0x4c) {
      length = bytes[at + 1] ?? Number.NaN;
      dataStart = at + 2;
    } else if (op === 0x4d) {
      length = (bytes[at + 1] ?? Number.NaN) + (bytes[at + 2] ?? Number.NaN) * 256;
      dataStart = at + 3;
    } else if (op === 0x4e) return null;
    if (!Number.isSafeInteger(length) || dataStart + length > bytes.length) return null;
    if (op === 0xb1) {
      seen += 1;
      if (previous === null) return null;
      const first = bytes[previous.start];
      if (first >= 0x51 && first <= 0x60 && previous.end === previous.start + 1) {
        locktime = first - 0x50;
      } else if (first >= 0x01 && first <= 0x05 && previous.end - previous.start === first + 1) {
        const data = bytes.slice(previous.start + 1, previous.end);
        // Minimal, positive script number.
        if (data[first - 1] & 0x80) return null;
        if (first > 1 && data[first - 1] === 0 && !(data[first - 2] & 0x80)) return null;
        let value = 0;
        for (let i = first - 1; i >= 0; i--) value = value * 256 + data[i];
        locktime = value;
      } else return null;
    }
    previous = { start: at, end: dataStart + length };
    at = dataStart + length;
  }
  // One CLTV, and a block height: from 500,000,000 a locktime is a timestamp.
  if (seen !== 1 || locktime === null || locktime <= 0 || locktime >= 500_000_000) return null;
  return locktime;
}

/** The refund script sets the actual deadline. A separate height can only shorten it. */
function claimDeadline(details: unknown): number | null {
  const terms = details as
    { swapTree?: { refundLeaf?: { output?: unknown } }; timeoutBlockHeight?: unknown } | undefined;
  const leaf = refundLeafLocktime(terms?.swapTree?.refundLeaf?.output);
  if (leaf === null) return null;
  const field = Number(terms?.timeoutBlockHeight);
  return Number.isSafeInteger(field) && field > 0 ? Math.min(leaf, field) : leaf;
}

/**
 * Why a new claim must not be published now, or null when it may. A claim
 * reveals the preimage, which lets the maker take the user's payment (the
 * hold invoice or the Bitcoin lockup). Near its refund timeout the maker
 * could also take back its own lockup and keep both.
 */
async function claimDeadlineProblem(
  record: MakerV2SwapRecord,
  chain: SwapChain,
  esploraUrl: string,
): Promise<string | null> {
  const deadline = claimDeadline(
    isChain(record) ? record.createResponse?.claimDetails : record.createResponse,
  );
  const tip = await tipHeight(esploraUrl);
  if (deadline === null || tip === null || tip <= 0) return "could not check the claim deadline";
  const onBitcoin = chain === "bitcoin";
  const margin = onBitcoin ? CLAIM_SAFETY_MARGIN_BLOCKS_BITCOIN : CLAIM_SAFETY_MARGIN_BLOCKS_LIQUID;
  return tip + margin >= deadline
    ? `too close to the maker's ${onBitcoin ? "Bitcoin" : "Liquid"} timeout`
    : null;
}

/** Why `outpoint` cannot be claimed any more (or cannot be checked), or null. */
async function lockupSpendProblem(
  outpoint: LockupOutpoint,
  esploraUrl: string,
): Promise<string | null> {
  const spend = (await esploraJson(
    `${esploraUrl}/tx/${outpoint.txid}/outspend/${outpoint.vout}`,
  ).catch(() => null)) as { spent?: unknown } | null;
  return spend?.spent === false ? null : "could not confirm that the lockup is still unspent";
}

/** The maker's status for a swap, or "" when the maker cannot be asked. */
async function makerStatusHint(mnemonic: string, id: string, makerUrl?: string): Promise<string> {
  try {
    return statusOf(await withSwapMaker(mnemonic, makerUrl, (client) => client.swap(id)));
  } catch (err) {
    settleLog.warn("maker status unavailable; deciding from the chain", {
      id,
      error: errorMessage(err),
    });
    return "";
  }
}

/**
 * Claim a reverse swap's lockup (on-chain BTC or L-BTC).
 *
 * ## The preimage is released only against a confirmed lockup
 *
 * The claim reveals the preimage, and the preimage is what lets the maker
 * settle the user's hold invoice. Revealing it against a lockup that is not
 * really there — unconfirmed and then double-spent, never broadcast, or of the
 * wrong asset or amount — hands the maker the payment for nothing. So:
 *
 * - The maker's status is a hint for when to look, never proof. The lockup
 *   must be confirmed on this wallet's own Esplora for the swap's chain and
 *   network, at the lockup address, with the agreed asset and amount
 *   ({@link verifyReverseLockup}). Anything short of that — mempool only,
 *   missing, mismatched, Esplora unreachable — means no claim this time; the
 *   watcher asks again next tick.
 * - The verified lockup transaction is pinned (`TxParams.claimLockup`): its
 *   raw bytes come from this wallet's Esplora, the SDK checks them against the
 *   txid and builds against that transaction only, so it never falls back to
 *   one the maker supplies.
 * - The claim is built by the script path only (`cooperative: false`). The
 *   cooperative path sends the preimage to the maker from inside
 *   `constructClaim`, before this wallet holds claim bytes of its own; if the
 *   maker then declines to co-sign, only a script-path fallback built at once
 *   keeps that from costing the lockup. The script path builds locally and
 *   tells the maker nothing.
 * - Before anything is stored or sent, the built claim's input is read back
 *   from its bytes and must be one of the outpoints just verified. The SDK
 *   has opened that output with the swap's blinding key and required the
 *   agreed asset and exact amount while building it; Esplora has confirmed
 *   that same outpoint. A claim against anything else is discarded unsent.
 * - The claim is persisted, then broadcast. The broadcast is the first and
 *   only place the preimage leaves this wallet, so there is no moment at
 *   which it is out and the bytes that collect for it are not stored.
 *
 * The script path costs a larger witness — tens of sats at Liquid's fee
 * rate, about a hundred vbytes more than a keyspend on Bitcoin — and shows the
 * HTLC script on chain. With the lockup pinned, the cooperative keyspend can
 * come back together with that immediate script-path fallback.
 *
 * ## A claim, once built, is followed to the chain
 *
 * Once claim bytes exist the preimage may be public, so they are resent until
 * Esplora shows them confirmed, whatever the maker reports (an
 * `invoice.settled` maker has the preimage, not necessarily this wallet its
 * L-BTC) and whether or not the maker answers. That part needs neither the
 * seed nor the maker. If the lockup turns out spent, the spender decides: an
 * earlier claim of ours is adopted, anything else is the maker's refund.
 *
 * The preimage is re-derived from the seed and checked against the swap's
 * hash before anything is built.
 */
export function claimMakerV2ReverseSwap(
  id: string,
  deps: MakerV2SettleDeps,
  knownStatus?: string,
): Promise<MakerV2ClaimOutcome> {
  return oncePerSwap(id, () => claimOnce(id, deps, knownStatus));
}

async function claimOnce(
  id: string,
  deps: MakerV2SettleDeps,
  knownStatus?: string,
): Promise<MakerV2ClaimOutcome> {
  let record = await getMakerV2SwapRecord(id);
  if (!record) throw new Error(`unknown swap ${id}`);
  if (!isReverse(record) && !isChain(record)) {
    throw new Error(`swap ${id} is not a reverse or chain swap`);
  }
  if (isRgbReverse(record)) return claimRgbOnce(record, deps, knownStatus);
  if (record.claimConfirmedAt && record.claimTxid) {
    return { state: "confirmed", txid: record.claimTxid };
  }
  if (record.lockupLostAt) {
    return { state: "not-claimable", status: record.status ?? "", reason: record.lastError };
  }
  // A refund out means the Bitcoin lockup is being taken back: claiming too
  // would hand the maker the preimage for a lockup this wallet no longer offers.
  if (isChain(record) && record.refundTxid) {
    return { state: "not-claimable", status: record.status ?? "", reason: "a refund is out" };
  }
  const network = recordNetwork(record);
  const chain = recordClaimChain(record);
  const esploraUrl = await (chain === "bitcoin"
    ? bitcoinEsploraFor(network)
    : liquidEsploraFor(network));

  let replacing: string | undefined;
  if (record.claimTxid) {
    const settled = await settleSavedClaim(record, esploraUrl);
    if (settled !== REBUILD) return settled;
    replacing = record.claimTxid;
    settleLog.warn("saved claim spends a lockup that never confirmed; rebuilding", {
      id,
      previous: replacing,
    });
  }

  // Recovery proves ownership of a preimage, not the terms the payer accepted.
  // Even a valid maker-signed invoice can be replaced with a cheaper invoice
  // for the same hash. Only locally created terms may authorize a new claim.
  // Already-broadcast claims above still need rebroadcast/confirmation tracking.
  if (record.restored) {
    const reason =
      "Recovered reverse swap has no trusted local payment terms; automatic claim disabled";
    await updateMakerV2Swap(id, { lastError: reason });
    return { state: "not-claimable", status: record.status ?? "", reason };
  }

  const mnemonic = await deps.getMnemonic();
  if (!mnemonic) throw new Error("Unlock the wallet to claim a swap");
  const current = await resolveMakerV2Network(chain);
  if (current !== network) {
    throw new Error(
      `swap ${id} was created on ${network}, but the ${chainAccountLabel(chain)} is on ${current}`,
    );
  }

  const status = knownStatus ?? (await makerStatusHint(mnemonic, id));
  if (status && status !== record.status) record = await updateMakerV2Swap(id, { status });
  // A maker that gave up on a swap this wallet never claimed: the preimage
  // never left, so the hold invoice cannot settle and there is nothing to
  // take. (Once a claim was built, `replacing`, the preimage may be out and
  // the lockup is claimed regardless.)
  if (
    !replacing &&
    (isChain(record) ? CHAIN_ABANDONED_STATUSES : REVERSE_ABANDONED_STATUSES).has(status)
  ) {
    return { state: "not-claimable", status };
  }

  const lockup = await verifyReverseLockup(record, esploraUrl);
  if (lockup.state === "mismatch") {
    await updateMakerV2Swap(id, { lastError: lockup.detail });
    throw new Error(`swap ${id}: ${lockup.detail}`);
  }
  if (lockup.state !== "confirmed") {
    if (lockup.state === "unconfirmed" && lockup.needed !== undefined) {
      await updateMakerV2Swap(id, {
        lockupProgress: {
          txid: lockup.txid,
          confirmations: lockup.confirmations ?? 0,
          needed: lockup.needed,
          checkedAt: Date.now(),
          seenAt: record.lockupProgress?.seenAt ?? Date.now(),
        },
      });
    }
    return { state: "not-claimable", status, reason: lockup.detail };
  }

  const createResponse = record.createResponse;
  if (!createResponse) throw new Error(`swap ${id} has no stored script to claim against`);
  // Once a claim was built (`replacing`) the preimage may be out, so the
  // lockup is claimed whatever the deadline.
  if (!replacing) {
    const reason = await claimDeadlineProblem(record, chain, esploraUrl);
    if (reason) return { state: "not-claimable", status, reason };
  }
  const config = await loadMakerV2Config(null);
  if (!config) throw new Error("The maker-rs v2 venue is not configured");
  const pinned = lockup.outpoints[0]!;
  const pinnedHex = await rawTransaction(esploraUrl, pinned.txid);
  if (!pinnedHex) {
    return {
      state: "not-claimable",
      status,
      reason: `could not read lockup ${pinned.txid} from ${esploraUrl}`,
    };
  }

  const master = SwapMasterKey.fromWalletMnemonic(mnemonic, network);
  const preimage = await reversePreimageFor(record, mnemonic, master);
  if (!record.preimageHash || preimage.sha256.toLowerCase() !== record.preimageHash.toLowerCase()) {
    // Never reveal a preimage the swap was not made with.
    throw new Error(`swap ${id}: the re-derived preimage does not match the swap's hash`);
  }
  const key = master.deriveSwapKey(
    BigInt(
      isChain(record) ? (record.claimKeyIndex ?? record.refundKeyIndex) : record.refundKeyIndex,
    ),
  );
  const script = isChain(record)
    ? SwapScript.fromChain(
        chain,
        network,
        "claim",
        (createResponse as { claimDetails: unknown }).claimDetails,
        key.publicKey,
      )
    : SwapScript.fromReverse(chain, network, createResponse, key.publicKey);
  try {
    let claimAddress = record.claimAddress;
    if (!claimAddress) {
      claimAddress = await settleAddressFor(deps, chain);
      record = await updateMakerV2Swap(id, { claimAddress });
    }
    const params: TxParams = {
      outputAddress: claimAddress,
      swapId: id,
      keysSecretHex: key.secretKey,
      makerBaseUrl: config.makerUrl,
      network,
      ...esploraParam(chain, esploraUrl),
      feeSatPerVb: await settleFeeRate(chain, esploraUrl),
      claimLockup: { chain, hex: pinnedHex, txid: pinned.txid },
      // Script path: built locally, nothing sent to the maker. See above.
      cooperative: false,
    };
    // L-USDT cannot pay its own claim fee. When the maker's lockup carries an
    // L-BTC claim-fee output, the claim spends it beside the L-USDT and pays
    // the fee from it. Otherwise the SDK pins the swap input and the
    // full-value payout, and this wallet's L-BTC is added to pay the fee.
    const feeOutputSat = claimsFromFeeOutput(record) ? claimFeeOutputSat(record) : null;
    // The SDK finds the fee output in the lockup read from this wallet's own
    // Esplora. A lockup without it, whatever the create response said, is
    // claimed the old way: with the wallet's L-BTC, if it has enough.
    let feeOutputClaim: Awaited<ReturnType<SwapScript["constructClaim"]>> | null = null;
    if (feeOutputSat !== null) {
      try {
        const built = await (
          script as unknown as FeeOutputClaimScript
        ).constructLiquidFeeOutputClaim(preimage.preimage, BigInt(feeOutputSat), params);
        try {
          // The SDK is checked here too: its claim must spend the verified
          // L-USDT output and the advertised L-BTC output, and pay the rest
          // to this wallet's claim address.
          const spends = spentOutpoints(built.hex(), chain);
          const swapInput = spends.find((o) =>
            lockup.outpoints.some((v) => v.txid === o.txid && v.vout === o.vout),
          );
          const feeInput = spends.find((o) => o !== swapInput);
          if (spends.length !== 2 || !swapInput || !feeInput || feeInput.txid !== swapInput.txid) {
            throw new Error("the claim does not spend the lockup's two outputs");
          }
          assertFeeOutputClaim({
            claimHex: built.hex(),
            lockupHex: pinnedHex,
            swapVout: swapInput.vout,
            feeVout: feeInput.vout,
            assetId: record.assetId ?? "",
            units: isChain(record) ? (record.receiveAmount ?? 0) : record.expectedAmount,
            policyAssetId: lbtcAssetIdFor(network),
            feeSat: feeOutputSat,
            payoutAddress: claimAddress,
          });
          feeOutputClaim = built;
        } catch (err) {
          built.free();
          throw err;
        }
      } catch (err) {
        settleLog.warn("claim from the lockup's fee output failed; using wallet L-BTC", {
          id,
          error: errorMessage(err),
        });
      }
    }
    const assetClaim =
      !feeOutputClaim && (isLiquidAssetReverse(record) || isChainAssetClaim(record))
        ? await buildLiquidAssetSpend({
            kind: "claim",
            record,
            script,
            deps,
            outputAddress: claimAddress,
            makerUrl: config.makerUrl,
            network,
            esploraUrl,
            lockupTxHex: pinnedHex,
            keysSecretHex: key.secretKey,
            preimageHex: preimage.preimage,
          })
        : null;
    const tx =
      feeOutputClaim ??
      (assetClaim ? assetClaim.tx : await script.constructClaim(preimage.preimage, params));
    let txid: string;
    try {
      txid = tx.txid();
      const hex = tx.hex();
      const spends = spentOutpoints(hex, chain);
      const isLockup = (o: LockupOutpoint) =>
        lockup.outpoints.some((v) => v.txid === o.txid && v.vout === o.vout);
      // Only the swap input may spend a verified lockup; the rest are the
      // wallet's own L-BTC fee inputs. A claim from the lockup's own fee
      // output spends exactly that output beside it, from the same lockup
      // transaction, and nothing of the wallet's.
      const input = feeOutputClaim
        ? spends.length === 2 &&
          spends.filter(isLockup).length === 1 &&
          spends.every((o) => o.txid === pinned.txid)
          ? spends.find(isLockup)
          : undefined
        : assetClaim
          ? spends.filter(isLockup).length === 1
            ? spends.find(isLockup)
            : undefined
          : spends.length === 1
            ? spends[0]
            : undefined;
      if (!input || !isLockup(input)) {
        const what = spends.map((o) => `${o.txid}:${o.vout}`).join(", ") || "nothing";
        const message =
          `the claim the SDK built spends ${what}, not a lockup output this wallet ` +
          "verified confirmed. Not broadcasting it.";
        await updateMakerV2Swap(id, { lastError: message });
        throw new Error(`swap ${id}: ${message}`);
      }
      // Building can take a while. Checked again before the claim is stored,
      // because a stored claim is resent whatever the deadline.
      if (!replacing) {
        const reason =
          (await claimDeadlineProblem(record, chain, esploraUrl)) ??
          (await lockupSpendProblem(input, esploraUrl));
        if (reason) return { state: "not-claimable", status, reason };
      }
      // Persisted before the broadcast, which is the first time the preimage
      // leaves this wallet.
      await updateMakerV2Swap(id, {
        claimTxid: txid,
        claimTxHex: hex,
        lockupTxid: input.txid,
        lockupVout: input.vout,
        claimBroadcastAt: undefined,
      });
      try {
        await broadcastOn(tx, chain, network, esploraUrl);
      } catch (err) {
        await updateMakerV2Swap(id, { lastError: errorMessage(err) });
        throw err;
      }
    } finally {
      tx.free();
    }
    await updateMakerV2Swap(id, { claimBroadcastAt: Date.now(), lastError: undefined });
    settleLog.info("claim broadcast", { id, txid, ...(replacing ? { replacing } : {}) });
    return { state: "broadcast", txid };
  } finally {
    script.free();
  }
}

// ── Paying a reverse swap from this wallet ─────────────────────────────────
//
// The maker's invoice is a hold invoice: the payment stays pending until the
// maker settles it with the preimage, which it only learns from this wallet's
// claim, three confirmations after its lock. So the payment is started here
// and left running; its outcome is recorded on the swap whenever it resolves,
// and the watcher claims in the meantime.
//
// Paying it twice would let the maker take both payments, so a second attempt
// is allowed only once the paying account reports the first one failed.

/** What the popup hears back: the payment was started, nothing more. */
export interface MakerV2ReversePaymentStarted {
  readonly state: "started";
  readonly protocol: ReversePaymentProtocol;
}

/** How a payment ended, as far as the paying account knows. */
export type ReversePaymentOutcome = "succeeded" | "failed" | "pending";

/** One account that pays a BOLT11 invoice: a protocol adapter, or the external NWC/LND wallet. */
/** The Intents corridor swap that paid a reverse swap's invoice from Arkade. */
export interface CorridorPayment {
  readonly rfqId: string;
  readonly fundAmountSats: number;
}

export interface ReversePayer {
  pay(
    invoice: string,
    requestId: string,
    onCorridorFunded?: (corridor: CorridorPayment) => Promise<void>,
  ): Promise<ReversePaymentOutcome>;
  /** What became of an earlier payment of `paymentHash`. */
  outcome(paymentHash: string): Promise<ReversePaymentOutcome>;
}

/** The external NWC/LND wallet, as the background's Lightning service exposes it. */
export interface ExternalLightningPayments {
  payInvoice(request: { bolt11: string; requestId: string }): Promise<{ status: string }>;
  lookupPayment(request: { paymentHash: string }): Promise<{ status: string }>;
}

/**
 * Arkade's reach into Lightning: an Intents corridor quote for the invoice,
 * then funding the quoted lockup. For a USDT-RGB reverse the maker is the
 * corridor's solver and pays its own hold invoice in-process.
 */
export interface ArkadeLightningPayments {
  quote(
    invoice: string,
  ): Promise<{ rfqId: string; fundAmountSats: number; invoiceAmountSats: number }>;
  fund(rfqId: string): Promise<unknown>;
  /** What became of the corridor send of `paymentHash`. */
  outcome(paymentHash: string): Promise<ReversePaymentOutcome>;
}

function externalOutcome(status: string): ReversePaymentOutcome {
  if (status === "succeeded") return "succeeded";
  // `not-found`: the wallet never started a payment for this hash (the
  // request was lost before it reached it), so nothing can still settle.
  if (status === "failed" || status === "expired" || status === "not-found") return "failed";
  return "pending";
}

/** The payer for `protocol`, or an error when this wallet has none connected. */
async function reversePayerFor(
  protocol: ReversePaymentProtocol,
  middleware: MiddlewareDeps,
  getExternalLightning?: () => Promise<ExternalLightningPayments>,
  getArkadeLightning?: () => Promise<ArkadeLightningPayments>,
): Promise<ReversePayer> {
  if (!REVERSE_PAYMENT_PROTOCOLS.includes(protocol)) {
    throw new Error(`${String(protocol)} cannot pay a Lightning invoice`);
  }
  if (protocol === "ARKADE") {
    if (!getArkadeLightning) throw new Error("Arkade is not available to pay this swap");
    const arkade = await getArkadeLightning();
    return {
      pay: async (invoice, _requestId, onCorridorFunded) => {
        const quote = await arkade.quote(invoice);
        // The corridor's spread rides on top of the invoice, as a submarine's
        // fees do: the same bound applies before anything is locked.
        assertLockupWithinBound(quote.fundAmountSats, quote.invoiceAmountSats);
        await arkade.fund(quote.rfqId);
        // Link the corridor swap to this one, so history shows a single swap.
        await onCorridorFunded?.({
          rfqId: quote.rfqId,
          fundAmountSats: quote.fundAmountSats,
        }).catch(() => undefined);
        // A hold invoice settles only once the claim reveals the preimage.
        return "pending";
      },
      outcome: (paymentHash) => arkade.outcome(paymentHash),
    };
  }
  if (protocol === "EXTERNAL_LN") {
    if (!getExternalLightning) throw new Error("No external Lightning wallet is available");
    const wallet = await getExternalLightning();
    return {
      pay: async (invoice, requestId) =>
        externalOutcome((await wallet.payInvoice({ bolt11: invoice, requestId })).status),
      outcome: async (paymentHash) => {
        try {
          return externalOutcome((await wallet.lookupPayment({ paymentHash })).status);
        } catch (err) {
          // NWC reports an unknown hash as an error rather than a status.
          if ((err as { code?: unknown })?.code === "PAYMENT_NOT_FOUND") return "failed";
          throw err;
        }
      },
    };
  }
  const adapter = await withProtocolAdapter(middleware, protocol);
  return {
    pay: async (invoice) => {
      const result = await adapter.sendPayment({ invoice });
      return result?.status === "confirmed"
        ? "succeeded"
        : result?.status === "failed"
          ? "failed"
          : "pending";
    },
    outcome: async (paymentHash) => {
      const status = (await adapter.getPaymentStatus(paymentHash))?.status;
      return status === "confirmed" ? "succeeded" : status === "failed" ? "failed" : "pending";
    },
  };
}

export function payMakerV2ReverseSwap(
  id: string,
  protocol: ReversePaymentProtocol,
  middleware: MiddlewareDeps,
  getExternalLightning?: () => Promise<ExternalLightningPayments>,
  getArkadeLightning?: () => Promise<ArkadeLightningPayments>,
): Promise<MakerV2ReversePaymentStarted> {
  return oncePerSwap(`pay:${id}`, async () => {
    const record = await getMakerV2SwapRecord(id);
    if (!record || !isReverse(record)) throw new Error(`unknown reverse swap ${id}`);
    if (record.restored)
      throw new Error(`Swap ${id} was recovered from the maker and cannot be paid`);
    if (record.claimTxid) throw new Error(`Swap ${id} is already claimed`);
    if (record.status && REVERSE_ABANDONED_STATUSES.has(record.status)) {
      throw new Error(`The maker gave swap ${id} up (${record.status}). Start a new swap.`);
    }
    // The maker's lock, as stored at create, against what the review showed.
    assertApprovedReceive(record.expectedAmount, record.approvedMinReceive, "units");
    assertReverseInvoicePayable(record);
    // The maker pays its own invoice in-process only for a USDT-RGB lock.
    if (protocol === "ARKADE" && !isRgbReverse(record)) {
      throw new Error("Arkade can pay only a Lightning → USDT-RGB swap");
    }
    const payer = await reversePayerFor(
      protocol,
      middleware,
      getExternalLightning,
      getArkadeLightning,
    );

    if (record.paymentStartedAt) {
      const previous = record.paymentProtocol
        ? await reversePayerFor(
            record.paymentProtocol,
            middleware,
            getExternalLightning,
            getArkadeLightning,
          )
            .then((earlier) => earlier.outcome(record.preimageHash!))
            .catch(() => null)
        : null;
      if (previous !== "failed") {
        throw new Error("A payment for this swap is already in flight. Do not pay it twice.");
      }
    }

    const reserved = await reserveMakerV2ReversePayment(id, protocol, record.paymentStartedAt);
    // One request id per attempt, so a wallet that deduplicates by it never
    // pays the same attempt twice.
    const requestId = `maker-v2:${id}:${reserved.paymentStartedAt}`;
    void payer
      .pay(reserved.invoice, requestId, async (corridor) => {
        await updateMakerV2Swap(id, {
          corridorSwapId: corridor.rfqId,
          corridorFundSat: corridor.fundAmountSats,
        });
      })
      .then(async (outcome) => {
        if (outcome === "failed") {
          await updateMakerV2Swap(id, { lastError: "The Lightning payment failed. Pay again." });
        } else if (outcome === "succeeded") {
          await updateMakerV2Swap(id, { paymentSettledAt: Date.now() });
        }
      })
      .catch(async (err) => {
        // Ambiguous: the payment may still be routing. A retry waits until the
        // paying account says it failed.
        await updateMakerV2Swap(id, { lastError: `Lightning payment: ${errorMessage(err)}` }).catch(
          () => undefined,
        );
      });
    await ensureMakerV2WatchAlarm();
    settleLog.info("reverse swap payment started", { id, protocol });
    return { state: "started", protocol };
  });
}

/** The invoice is still the one the swap was created against, and live. */
function assertReverseInvoicePayable(record: MakerV2SwapRecord): void {
  let decoded: ReturnType<typeof decodeInvoice> | null;
  try {
    decoded = decodeInvoice(record.invoice);
  } catch {
    decoded = null;
  }
  if (!decoded) throw new Error("the swap's invoice could not be decoded");
  if (Number(decoded.satoshi ?? 0) !== record.invoiceAmount) {
    throw new Error("the swap's invoice amount does not match the swap. Refusing to pay.");
  }
  if (
    !record.preimageHash ||
    (decoded.paymentHash ?? "").toLowerCase() !== record.preimageHash.toLowerCase()
  ) {
    throw new Error("the swap's invoice is not locked to this wallet's preimage. Refusing to pay.");
  }
  const expiresAt = (decoded.timestamp + (decoded.expiry ?? 3600)) * 1000;
  if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
    throw new Error("the swap's invoice has expired. Start a new swap.");
  }
}

// ── USDT-RGB claim ─────────────────────────────────────────────────────────
//
// The maker locks USDT-RGB in a P2TR HTLC on Bitcoin L1: a few hundred sats
// carrying an RGB allocation, with a consignment posted to an RGB proxy. The
// claim spends that output to a witness receive of this wallet's RGB-L1
// account, and the RGB-L1 wallet colors the spend so the allocation follows.
//
// The rules of the BTC claim hold: the preimage leaves the wallet only in a
// broadcast, against a lock confirmed on this wallet's own Esplora, and the
// claim bytes are stored before that broadcast. On top of them, the RGB-L1
// wallet must accept the lock's consignment (which checks it assigns exactly
// the agreed USDT to the HTLC output) before anything is built, and it
// records the colored spend so a restart picks up where it stopped. The HTLC
// value pays the claim fee, so the wallet needs no BTC of its own.

/** The lock output: confirmed often enough, at the lockup address, carrying `htlcSat`. */
async function verifyRgbLock(
  record: MakerV2SwapRecord,
  esploraUrl: string,
  lockTxid: string,
  minConfirmations: number,
): Promise<
  | { readonly state: "confirmed"; readonly vout: number; readonly hex: string }
  | {
      readonly state: "pending" | "mismatch";
      readonly detail: string;
      readonly confirmations?: number;
      readonly needed?: number;
    }
> {
  const lock = record.rgbLock!;
  const tx = (await esploraJson(`${esploraUrl}/tx/${lockTxid}`).catch(() => null)) as {
    status?: { confirmed?: boolean; block_height?: number };
    vout?: Array<{ scriptpubkey_address?: string; value?: number }>;
  } | null;
  if (!tx) return { state: "pending", detail: "the lock is not on this wallet's Esplora yet" };
  const vout = (tx.vout ?? []).findIndex((o) => o.scriptpubkey_address === record.address);
  if (vout < 0)
    return {
      state: "mismatch",
      detail: `the lock ${lockTxid} pays no output to the swap's address`,
    };
  if (tx.vout![vout].value !== lock.htlcSat) {
    return {
      state: "mismatch",
      detail: `the lock carries ${tx.vout![vout].value} sat, not the ${lock.htlcSat} agreed`,
    };
  }
  // Revealing the preimage is irreversible: wait beyond a single-block fork,
  // as for a BTC lockup, and at least as long as the RGB transfer asks.
  const needed = Math.max(BITCOIN_CLAIM_CONFIRMATIONS, minConfirmations);
  if (!tx.status?.confirmed || typeof tx.status.block_height !== "number") {
    return { state: "pending", detail: "the lock is not confirmed yet", confirmations: 0, needed };
  }
  const tip = await tipHeight(esploraUrl);
  const confirmations = tip === null ? 0 : Math.max(0, tip - tx.status.block_height + 1);
  if (confirmations < needed) {
    return {
      state: "pending",
      detail: `the lock has ${confirmations} of ${needed} confirmations`,
      confirmations,
      needed,
    };
  }
  const res = await fetch(`${esploraUrl}/tx/${lockTxid}/hex`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return { state: "pending", detail: `Esplora answered ${res.status} for the lock` };
  return { state: "confirmed", vout, hex: (await res.text()).trim() };
}

/**
 * After the claim is out: move it into the RGB-L1 wallet's state and hand its
 * consignment to the payout receive. Both are recorded by the wallet, so a
 * repeat after a restart is harmless.
 */
async function finishRgbClaim(
  record: MakerV2SwapRecord,
  wallet: RgbHtlcWallet,
  txid: string,
): Promise<MakerV2SwapRecord> {
  const lock = record.rgbLock!;
  const operationId = record.rgbOperationId;
  if (!operationId || record.rgbProvidedAt) return record;
  const operation = await wallet.getRgbHtlcOperation(txid);
  if (operation?.status === "prepared") await wallet.applyRgbHtlcOperation(operationId);
  await wallet.provideRgbHtlcReceive({ operationId, assetId: lock.assetId, txid });
  return updateMakerV2Swap(record.id, { rgbProvidedAt: Date.now() });
}

/** Funding can remain confirmed after its output was refunded. Check the actual outpoint
 * and its script deadline immediately before the first publication of an RGB claim. */
async function assertRgbClaimPublishable(
  record: MakerV2SwapRecord,
  esploraUrl: string,
  outpoint: LockupOutpoint,
): Promise<void> {
  const deadline = claimDeadline(record.createResponse);
  const height = await tipHeight(esploraUrl);
  if (deadline === null || height === null || height <= 0) {
    throw new Error("Cannot verify the RGB claim deadline");
  }
  if (height + CLAIM_SAFETY_MARGIN_BLOCKS_BITCOIN >= deadline) {
    throw new Error("Too close to the RGB lock's refund deadline to publish a new claim");
  }
  const spend = (await esploraJson(
    `${esploraUrl}/tx/${outpoint.txid}/outspend/${outpoint.vout}`,
  )) as { spent?: unknown };
  if (spend?.spent !== false) throw new Error("Cannot confirm that the RGB lock is still unspent");
}

async function followRgbClaim(
  record: MakerV2SwapRecord,
  wallet: RgbHtlcWallet,
  esploraUrl: string,
): Promise<MakerV2ClaimOutcome> {
  const txid = record.claimTxid!;
  try {
    // A worker can stop after storing the signed transaction but before its first broadcast.
    if (!record.claimBroadcastAt && !(await esploraHasTx(esploraUrl, txid))) {
      const [input] = spentOutpoints(record.claimTxHex!, "bitcoin");
      if (!input) throw new Error("The stored RGB claim has no lock input");
      await assertRgbClaimPublishable(record, esploraUrl, input);
      const operation = await wallet.getRgbHtlcOperation(txid);
      if (operation?.broadcast === "not_attempted") {
        await wallet.markRgbHtlcBroadcast(operation.operationId);
      }
    }
    await rebroadcast(esploraUrl, record.claimTxHex!, txid, recordChain(record));
  } catch (err) {
    await updateMakerV2Swap(record.id, { lastError: errorMessage(err) });
    throw err;
  }
  let current = await updateMakerV2Swap(record.id, {
    claimBroadcastAt: record.claimBroadcastAt ?? Date.now(),
  });
  current = await finishRgbClaim(current, wallet, txid);
  if ((await esploraTxState(esploraUrl, txid)) === "confirmed" && current.rgbProvidedAt) {
    return markClaimConfirmed(current, txid);
  }
  await updateMakerV2Swap(record.id, { lastError: undefined });
  return { state: "broadcast", txid };
}

async function claimRgbOnce(
  initial: MakerV2SwapRecord,
  deps: MakerV2SettleDeps,
  knownStatus?: string,
): Promise<MakerV2ClaimOutcome> {
  let record = initial;
  const id = record.id;
  const lock = record.rgbLock;
  if (!lock) throw new Error(`swap ${id} has no RGB lock terms`);
  if (record.claimConfirmedAt && record.claimTxid)
    return { state: "confirmed", txid: record.claimTxid };
  if (!deps.getRgbHtlcWallet) throw new Error("USDT-RGB claims need the RGB-L1 account");
  const network = recordNetwork(record);
  const esploraUrl = await bitcoinEsploraFor(network);
  const wallet = await deps.getRgbHtlcWallet();

  if (record.claimTxid && record.claimTxHex) return followRgbClaim(record, wallet, esploraUrl);

  if (record.restored) {
    const reason =
      "Recovered reverse swap has no trusted local payment terms; automatic claim disabled";
    await updateMakerV2Swap(id, { lastError: reason });
    return { state: "not-claimable", status: record.status ?? "", reason };
  }
  const mnemonic = await deps.getMnemonic();
  if (!mnemonic) throw new Error("Unlock the wallet to claim a swap");
  const current = await resolveMakerV2Network("bitcoin");
  if (current !== network) {
    throw new Error(
      `swap ${id} was created on ${network}, but the Bitcoin account is on ${current}`,
    );
  }
  const status = knownStatus ?? (await makerStatusHint(mnemonic, id, record.dappMakerUrl));
  if (status && status !== record.status) record = await updateMakerV2Swap(id, { status });
  if (REVERSE_ABANDONED_STATUSES.has(status)) return { state: "not-claimable", status };

  const lockTxid =
    record.lockupTxid ??
    (await withSwapMaker(mnemonic, record.dappMakerUrl, (client) => reverseLockTxid(client, id)));
  if (!lockTxid)
    return { state: "not-claimable", status, reason: "the maker has not locked the USDT yet" };
  const verified = await verifyRgbLock(record, esploraUrl, lockTxid, lock.minConfirmations);
  if (verified.state === "mismatch") {
    await updateMakerV2Swap(id, { lastError: verified.detail });
    throw new Error(`swap ${id}: ${verified.detail}`);
  }
  if (verified.state !== "confirmed") {
    if (verified.needed !== undefined) {
      await updateMakerV2Swap(id, {
        lockupProgress: {
          txid: lockTxid,
          confirmations: verified.confirmations ?? 0,
          needed: verified.needed,
          checkedAt: Date.now(),
          seenAt: record.lockupProgress?.seenAt ?? Date.now(),
        },
      });
    }
    return { state: "not-claimable", status, reason: verified.detail };
  }
  const lockOutpoint = `${lockTxid}:${verified.vout}`;
  record = await updateMakerV2Swap(id, { lockupTxid: lockTxid, lockupVout: verified.vout });

  if (!record.rgbLockAcceptedAt) {
    const endpoint = lock.transportEndpoints?.[0];
    let consignment: string | undefined;
    if (!endpoint) {
      if (!record.swapAuth)
        throw new Error(`swap ${id}: no credential to fetch the maker's RGB lock`);
      const swapAuth = record.swapAuth;
      const handed = await withSwapMaker(mnemonic, record.dappMakerUrl, (client) =>
        client.getReverseRgbLock(id, swapAuth),
      );
      if (handed.txid !== lockTxid || handed.vout !== verified.vout) {
        throw new Error(`swap ${id}: the maker's lock consignment is for another output`);
      }
      consignment = handed.consignment;
    }
    const accepted = await wallet.acceptRgbHtlcLock({
      recipientId: lock.recipientId,
      ...(consignment ? { consignment } : { consignmentEndpoint: endpoint }),
      blinding: lock.blinding,
      minConfirmations: lock.minConfirmations,
      assetId: lock.assetId,
      amount: lock.amount,
      lockTxid,
      lockVout: verified.vout,
      assetSchema: rgbLockSchema(lock.assetId),
    });
    if (accepted.status !== "accepted") {
      return {
        state: "not-claimable",
        status,
        reason: "the RGB wallet waits for more lock confirmations",
      };
    }
    record = await updateMakerV2Swap(id, { rgbLockAcceptedAt: Date.now() });
  }

  if (!record.claimAddress) {
    const payout = await wallet.rgbHtlcPayoutAddress({ assetId: lock.assetId });
    record = await updateMakerV2Swap(id, {
      claimAddress: payout.address,
      rgbPayoutRecipientId: payout.recipientId,
    });
  }

  // A colored spend prepared on an earlier pass that never went out is stale:
  // its PSBT was never signed, so nothing can confirm it.
  for (const stale of await wallet.listRgbHtlcOperationsSpending(lockOutpoint)) {
    if (stale.status !== "prepared") continue;
    if (stale.broadcast !== "not_attempted") {
      throw new Error(
        `swap ${id}: the RGB wallet holds a broadcast claim (${stale.txid}) this record lost`,
      );
    }
    await wallet.abortRgbHtlcOperation(stale.operationId);
  }

  const createResponse = record.createResponse;
  if (!createResponse) throw new Error(`swap ${id} has no stored script to claim against`);
  const makerUrl = record.dappMakerUrl ?? (await loadMakerV2Config(null))?.makerUrl;
  if (!makerUrl) throw new Error("The maker-rs v2 venue is not configured");
  const master = SwapMasterKey.fromWalletMnemonic(mnemonic, network);
  const preimage = await reversePreimageFor(record, mnemonic, master);
  if (!record.preimageHash || preimage.sha256.toLowerCase() !== record.preimageHash.toLowerCase()) {
    throw new Error(`swap ${id}: the re-derived preimage does not match the swap's hash`);
  }
  const key = master.deriveSwapKey(BigInt(record.refundKeyIndex));
  const feeRate = lock.claimFeeRate ?? Math.ceil(await settleFeeRate("bitcoin", esploraUrl));
  const script = SwapScript.fromReverse("bitcoin", network, createResponse, key.publicKey);
  try {
    const spend = await script.prepareRgbClaim({
      outputAddress: record.claimAddress!,
      funding: { kind: "htlcValue", feeRateSatVb: BigInt(feeRate) },
      maxFee: BigInt(lock.htlcSat),
      swapId: id,
      makerBaseUrl: makerUrl,
      network,
      bitcoinEsploraUrl: esploraUrl,
      lockupTxHex: verified.hex,
    });
    try {
      const template = spend.template();
      if (
        template.assetId !== lock.assetId ||
        Number(template.amount) !== lock.amount ||
        template.swapOutpoint !== lockOutpoint
      ) {
        throw new Error(`swap ${id}: the claim template does not spend the verified lock`);
      }
      const operation = await wallet.prepareRgbHtlcSpend({
        psbt: template.psbt,
        assetId: lock.assetId,
        outputIndex: template.paymentOutputIndex,
        amount: lock.amount,
        inputOutpoints: [template.swapOutpoint],
      });
      record = await updateMakerV2Swap(id, { rgbOperationId: operation.operationId });
      const allocations = operation.allocations;
      if (
        allocations.length !== 1 ||
        allocations[0].vout !== template.paymentOutputIndex ||
        allocations[0].amount !== lock.amount
      ) {
        throw new Error(`swap ${id}: the colored claim does not pay the whole lock to this wallet`);
      }
      await assertRgbClaimPublishable(record, esploraUrl, { txid: lockTxid, vout: verified.vout });
      const finalized = spend.finalizeClaim(
        {
          psbt: operation.coloredPsbt,
          allocations: allocations.map((a) => ({
            assetId: a.assetId,
            vout: a.vout,
            amount: BigInt(a.amount!),
          })),
        },
        key.secretKey,
        preimage.preimage,
      );
      const tx = finalized.transaction;
      if (!tx) throw new Error(`swap ${id}: the HTLC-funded claim is not final`);
      let txid: string;
      try {
        txid = tx.txid();
        const hex = tx.hex();
        const spends = spentOutpoints(hex, "bitcoin");
        if (
          txid !== operation.txid ||
          spends.length !== 1 ||
          `${spends[0].txid}:${spends[0].vout}` !== lockOutpoint
        ) {
          throw new Error(`swap ${id}: the finalized claim is not the colored spend of the lock`);
        }
        // Stored, then marked in the RGB wallet, then broadcast: the broadcast
        // is the first time the preimage leaves this wallet.
        record = await updateMakerV2Swap(id, {
          claimTxid: txid,
          claimTxHex: hex,
          claimBroadcastAt: undefined,
        });
        await wallet.markRgbHtlcBroadcast(operation.operationId);
        try {
          await broadcastOn(tx, "bitcoin", network, esploraUrl);
        } catch (err) {
          await updateMakerV2Swap(id, { lastError: errorMessage(err) });
          throw err;
        }
      } finally {
        tx.free();
      }
      record = await updateMakerV2Swap(id, { claimBroadcastAt: Date.now(), lastError: undefined });
      settleLog.info("USDT-RGB claim broadcast", { id, txid });
      try {
        await finishRgbClaim(record, wallet, txid);
      } catch (err) {
        // The claim is out; the watcher finishes the hand-over next tick.
        await updateMakerV2Swap(id, { lastError: errorMessage(err) });
      }
      return { state: "broadcast", txid };
    } finally {
      spend.free();
    }
  } finally {
    script.free();
  }
}

async function reverseLockTxid(client: SwapClient, id: string): Promise<string | null> {
  try {
    const tx = (await client.reverseTx(id)) as { id?: unknown } | null;
    return typeof tx?.id === "string" && /^[0-9a-f]{64}$/i.test(tx.id) ? tx.id : null;
  } catch {
    return null;
  }
}

// ── Funding reconciliation and maker status ────────────────────────────────

/**
 * A Bitcoin or USDT-RGB lockup whose send was reserved but never recorded a
 * txid (the worker went away mid-send, or the engine returned no id): find it
 * on this wallet's Esplora. The lockup address is minted for this swap alone,
 * so an output paying exactly the expected amount to it is this wallet's
 * lockup. With the txid recorded, the watcher reads a USDT-RGB lock's
 * consignment back from the RGB wallet, hands it to the maker, and can refund.
 *
 * Anyone can pay the lockup address, so a USDT-RGB candidate is recorded only
 * when `rgbWallet` holds this wallet's own lock transfer for it, and only when
 * exactly one candidate is. Without the RGB wallet nothing is recorded.
 *
 * Without the txid the swap's Activity row cannot fold the on-chain send into
 * itself, and the refund has no lockup to show. Liquid lockups are blinded
 * and are left to the SDK's own lookup at refund time.
 */
export async function reconcileBitcoinFunding(
  record: MakerV2SwapRecord,
  rgbWallet?: Pick<RgbHtlcWallet, "rgbHtlcLockConsignment">,
): Promise<string | null> {
  if (record.fundedTxid) return record.fundedTxid;
  // A restored record may come back without the lockup txid: its address is
  // still this wallet's to look up, like a send whose txid was never stored.
  if ((!record.fundingStartedAt && !record.restored) || isReverse(record)) return null;
  if (recordChain(record) !== "bitcoin" || (isAssetLockup(record) && !record.rgbLock)) return null;
  if (!record.address) return null;
  const rgbLock = record.rgbLock;
  if (rgbLock && typeof rgbWallet?.rgbHtlcLockConsignment !== "function") return null;
  // A USDT-RGB lockup carries the asset on an output of exactly htlcSat sat.
  const lockupSat = rgbLock ? rgbLock.htlcSat : record.expectedAmount;
  const esploraUrl = await bitcoinEsploraFor(recordNetwork(record));
  const txs = (await esploraJson(`${esploraUrl}/address/${record.address}/txs`).catch(
    () => null,
  )) as Array<{
    txid?: string;
    status?: { confirmed?: boolean; block_height?: number };
    vout?: Array<{ scriptpubkey_address?: string; value?: number }>;
  }> | null;
  if (!Array.isArray(txs)) return null;
  const matching = txs.filter(
    (tx) =>
      typeof tx.txid === "string" &&
      TXID.test(tx.txid) &&
      (tx.vout ?? []).some(
        (out) => out.scriptpubkey_address === record.address && out.value === lockupSat,
      ),
  );
  // This wallet never sent a restored record's lockup. Any payment to its
  // address pays the swap's script, so it is refundable by this wallet's key;
  // only a confirmed one is taken, the earliest when there are several, so a
  // later payment of the same amount cannot displace or block it.
  if (record.restored && !record.fundingStartedAt) {
    const confirmed = matching
      .filter((tx) => tx.status?.confirmed === true)
      .sort(
        (a, b) =>
          (a.status?.block_height ?? Number.MAX_SAFE_INTEGER) -
          (b.status?.block_height ?? Number.MAX_SAFE_INTEGER),
      );
    matching.splice(0, matching.length, ...confirmed);
  }
  const candidates = matching.map((tx) => tx.txid as string);
  let txid: string | undefined;
  let handOver: { consignment: string; vout: number } | undefined;
  if (rgbLock) {
    const owned: Array<{ txid: string; found: { consignment: string; vout: number } }> = [];
    for (const candidate of new Set(candidates)) {
      const found = await rgbWallet!.rgbHtlcLockConsignment!({
        assetId: rgbLock.assetId,
        lockTxid: candidate,
      }).catch(() => null);
      if (found?.consignment && Number.isInteger(found.vout) && found.vout >= 0) {
        owned.push({ txid: candidate, found });
      }
    }
    if (owned.length !== 1) {
      if (owned.length > 1) {
        settleLog.warn("several lockups match an unreconciled USDT-RGB funding; not recording", {
          id: record.id,
        });
      }
      return null;
    }
    txid = owned[0]!.txid;
    handOver = owned[0]!.found;
  } else {
    txid = candidates[0];
  }
  if (!txid) return null;
  await markMakerV2SwapFunded(record.id, txid, handOver);
  settleLog.info("lockup found on chain for an unreconciled funding", { id: record.id, txid });
  return txid;
}

/**
 * Look up, on this wallet's own Esplora, the lockups of restored Bitcoin
 * submarines that came back without a txid, so their refund can be reviewed.
 * Returns the ids that gained one. Never throws.
 */
export async function reconcileRestoredFundings(): Promise<string[]> {
  const found: string[] = [];
  for (const record of Object.values(await loadMakerV2Swaps())) {
    if (!record.restored || record.fundedTxid || isReverse(record) || isChain(record)) continue;
    const txid = await reconcileBitcoinFunding(record).catch((err: unknown) => {
      settleLog.warn("could not look up a restored lockup", {
        id: record.id,
        error: errorMessage(err),
      });
      return null;
    });
    if (txid) found.push(record.id);
  }
  return found;
}

/**
 * How long after a funding attempt a lockup must stay unseen before the swap
 * is shown as probably not sent.
 */
const FUNDING_NOT_SEEN_GRACE_MS = 60 * 60_000;

/**
 * Keep the display hint `fundingNotSeenAt` current for an unresolved funding:
 * set while the maker reports the swap expired and this wallet's own Esplora
 * shows nothing touching the lockup address, cleared as soon as anything
 * does. It is a hint for the swap screens only; watching, reconciling and
 * refunding go on exactly as for any unresolved funding. Never throws.
 */
async function noteFundingNotSeen(
  record: MakerV2SwapRecord,
  status: string,
  now: number,
): Promise<void> {
  try {
    if (record.fundedTxid || !record.fundingStartedAt || record.restored) return;
    if (isReverse(record) || !record.address) return;
    let notSeen = false;
    if (
      canonicalWireStatus(status) === "swap.expired" &&
      now - record.fundingStartedAt >= FUNDING_NOT_SEEN_GRACE_MS
    ) {
      const esploraUrl = await esploraForRecord(record);
      const stats = (await esploraJson(`${esploraUrl}/address/${record.address}`).catch(
        () => null,
      )) as {
        chain_stats?: { tx_count?: unknown };
        mempool_stats?: { tx_count?: unknown };
      } | null;
      notSeen = stats?.chain_stats?.tx_count === 0 && stats?.mempool_stats?.tx_count === 0;
    }
    if (notSeen === Boolean(record.fundingNotSeenAt)) return;
    await updateMakerV2Swap(record.id, { fundingNotSeenAt: notSeen ? now : undefined });
  } catch (err) {
    settleLog.warn("could not update the funding-not-seen hint", {
      id: record.id,
      error: errorMessage(err),
    });
  }
}

/** At most one status sweep per this long; Activity may mount often. */
const STATUS_REFRESH_MIN_INTERVAL_MS = 20_000;
/** The newest open swaps a sweep asks the maker about. */
const STATUS_REFRESH_MAX_SWAPS = 10;
let lastStatusRefreshAt = 0;
/** Final maker statuses for a swap this wallet paid into. */
const SETTLED_MAKER_STATUSES = new Set(["transaction.claimed", "invoice.settled"]);

/** Whether a stored swap can still change: nothing on this side has finished it. */
function isOpenRecord(record: MakerV2SwapRecord): boolean {
  if (isChainRefundAwaitingUser(record)) return true;
  if (record.claimConfirmedAt || record.refundConfirmedAt || record.lockupLostAt) return false;
  // The maker has already finished it its side; nothing more to learn.
  if (record.status && SETTLED_MAKER_STATUSES.has(record.status)) return false;
  if (isReverse(record)) return Boolean(record.paymentStartedAt || record.claimTxid);
  return Boolean(record.fundedTxid || record.fundingStartedAt);
}

async function readRecordedStatus(
  record: MakerV2SwapRecord,
  currentClient: SwapClient | null,
  mnemonic: string | null,
): Promise<string> {
  if (record.dappMakerUrl) {
    return statusOf(
      await withSwapMaker(mnemonic, record.dappMakerUrl, (maker) => maker.swap(record.id)),
    );
  }
  return currentClient ? statusOf(await currentClient.swap(record.id)) : "";
}

/**
 * Ask the maker (`GET /v2/swap/{id}`) for the status of the newest open swaps
 * and store what changed, so the swap list shows the maker's real status and
 * not the last one the watcher happened to record. Also reconciles Bitcoin
 * lockups whose txid was never recorded. Never throws.
 */
export async function refreshMakerV2SwapStatuses(
  mnemonic: string | null,
  now = Date.now(),
  { force = false }: { force?: boolean } = {},
): Promise<{ checked: number; updated: number }> {
  if (!force && now - lastStatusRefreshAt < STATUS_REFRESH_MIN_INTERVAL_MS) {
    return { checked: 0, updated: 0 };
  }
  lastStatusRefreshAt = now;
  const open = Object.values(await loadMakerV2Swaps())
    .filter(isOpenRecord)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, STATUS_REFRESH_MAX_SWAPS);
  if (open.length === 0) return { checked: 0, updated: 0 };
  let client: SwapClient | null = null;
  try {
    client = await getMakerV2Client(mnemonic);
  } catch (err) {
    settleLog.warn("maker client unavailable for the status sweep", { error: errorMessage(err) });
  }
  let updated = 0;
  for (const record of open) {
    try {
      if (!record.fundedTxid && record.fundingStartedAt) await reconcileBitcoinFunding(record);
      const status = await readRecordedStatus(record, client, mnemonic);
      if (status) {
        await noteFundingNotSeen((await getMakerV2SwapRecord(record.id)) ?? record, status, now);
      }
      if (status && status !== record.status) {
        await updateMakerV2Swap(record.id, { status });
        updated++;
      }
    } catch (err) {
      settleLog.warn("status sweep skipped a swap", { id: record.id, error: errorMessage(err) });
    }
  }
  return { checked: open.length, updated };
}

/**
 * On unlock: one status sweep (the maker may have refunded its side of a chain
 * swap while the wallet was locked), then arm the watcher, which keeps any
 * refund awaiting the user surfaced and its lockup re-checked. Never throws.
 */
export async function scanMakerV2RefundsAfterUnlock(mnemonic: string): Promise<void> {
  try {
    await refreshMakerV2SwapStatuses(mnemonic, Date.now(), { force: true });
  } catch (err) {
    settleLog.warn("unlock refund scan failed", { error: errorMessage(err) });
  }
  await ensureMakerV2WatchAlarm();
}

/** Test seam: forget the last sweep so the next one runs. */
export function resetMakerV2StatusRefreshForTests(): void {
  lastStatusRefreshAt = 0;
}

// ── Listing ────────────────────────────────────────────────────────────────

/**
 * The tips of the chains the swap list needs, so a swap past its timeout
 * shows as refundable while the maker still calls it live: one per chain and
 * network that a stored swap could be refundable on by height alone. Null
 * (and no request) when no stored swap could be.
 */
export async function makerV2TipForListing(): Promise<MakerV2ChainTip[] | null> {
  const swaps = Object.values(await loadMakerV2Swaps());
  const wanted = new Map<string, { chain: SwapChain; network: Network }>();
  for (const record of swaps) {
    if (
      isRefundActive(record) &&
      (isSelfRefundableLockup(record) || isAssetLockup(record)) &&
      (Boolean(record.status && unpaidLiveStatuses(record).has(record.status)) ||
        (settlesOnChain(record) && Boolean(record.lockupUnspentSeenAt))) &&
      submarineTimeoutHeight(record) !== undefined
    ) {
      const chain = recordChain(record);
      const network = recordNetwork(record);
      wanted.set(`${chain}:${network}`, { chain, network });
    }
  }
  if (wanted.size === 0) return null;
  const tips = await Promise.all(
    [...wanted.values()].map(async ({ chain, network }): Promise<MakerV2ChainTip | null> => {
      try {
        const esploraUrl =
          chain === "bitcoin" ? await bitcoinEsploraFor(network) : await liquidEsploraFor(network);
        return { chain, network, height: await tipHeight(esploraUrl) };
      } catch (err) {
        // The list still renders; only the timeout hint is lost.
        settleLog.warn("could not read a chain tip for the swap list", {
          chain,
          error: errorMessage(err),
        });
        return null;
      }
    }),
  );
  return tips.filter((tip): tip is MakerV2ChainTip => tip !== null);
}

// ── Watcher ────────────────────────────────────────────────────────────────

async function activeSwaps(): Promise<MakerV2SwapRecord[]> {
  return Object.values(await loadMakerV2Swaps()).filter(
    (record) => isSubmarineActive(record) || isReverseActive(record) || isChainActive(record),
  );
}

/**
 * Whether the user approved a refund in place of this chain swap's claim and
 * the chain does not know the claim. A claim that is out, or a chain that
 * cannot be read, keeps the claim followed.
 */
async function approvedRefundReplacesClaim(record: MakerV2SwapRecord): Promise<boolean> {
  if (!record.claimTxid || !record.refundApprovedAt || !isChainRefundAwaitingUser(record)) {
    return false;
  }
  try {
    const network = recordNetwork(record);
    const esploraUrl = await (recordClaimChain(record) === "bitcoin"
      ? bitcoinEsploraFor(network)
      : liquidEsploraFor(network));
    return (await esploraTxState(esploraUrl, record.claimTxid)) === "unknown";
  } catch {
    return false;
  }
}

/** Arm the watcher if any swap needs watching. Safe to call repeatedly. */
export async function ensureMakerV2WatchAlarm(): Promise<void> {
  try {
    if ((await activeSwaps()).length === 0) return;
    const existing = await chrome.alarms.get(MAKER_V2_WATCH_ALARM);
    if (existing) return;
    chrome.alarms.create(MAKER_V2_WATCH_ALARM, {
      delayInMinutes: 0,
      periodInMinutes: WATCH_INTERVAL_MINUTES,
    });
    settleLog.info(`watcher armed (every ${WATCH_INTERVAL_MINUTES}m)`);
  } catch (err) {
    settleLog.warn("could not arm the watcher", { error: errorMessage(err) });
  }
}

/**
 * One pass over every active swap. Never throws: a maker or Esplora hiccup is
 * unknown, not failed, and the next tick retries.
 *
 * Claims and refunds that are already built go first and need neither the seed
 * nor the maker: they are resent until the chain shows them confirmed. Every
 * other reverse swap is checked against the chain whenever the maker hints a
 * lockup is out — or cannot be asked at all.
 */
export async function handleMakerV2WatchAlarm(deps: MakerV2SettleDeps): Promise<void> {
  try {
    const swaps = await activeSwaps();
    if (swaps.length === 0) {
      await noteClaimsAwaitingUnlock(0);
      await chrome.alarms.clear(MAKER_V2_WATCH_ALARM);
      settleLog.info("watcher stopped — no active swaps");
      return;
    }

    const rest: MakerV2SwapRecord[] = [];
    for (const record of swaps) {
      // A chain swap with a refund out follows the refund, even with a dead claim.
      const claims =
        isReverse(record) ||
        (isChain(record) &&
          Boolean(record.claimTxid) &&
          !record.refundTxid &&
          !(await approvedRefundReplacesClaim(record)));
      if (!(claims ? record.claimTxid : record.refundTxid)) {
        rest.push(record);
        continue;
      }
      try {
        const outcome = claims
          ? await claimMakerV2ReverseSwap(record.id, deps)
          : await refundMakerV2Swap(record.id, deps);
        if (outcome.state === "confirmed") {
          settleLog.info("watcher saw settlement confirm", { id: record.id, txid: outcome.txid });
        }
      } catch (err) {
        await recordWatchFailure(record.id, err);
      }
    }

    const mnemonic = await deps.getMnemonic();
    await noteClaimsAwaitingUnlock(
      mnemonic ? 0 : swapsAwaitingClaim(await loadMakerV2Swaps()).length,
    );
    // Keys derive from the seed; a locked wallet waits for the next tick.
    if (!mnemonic) return;
    // Each chain follows its own account's network; an account on a network
    // no maker serves leaves its swaps waiting.
    const networks: Partial<Record<SwapChain, Network | null>> = {};
    const networkOf = async (chain: SwapChain): Promise<Network | null> => {
      if (!(chain in networks)) {
        networks[chain] = await resolveMakerV2Network(chain).catch(() => null);
      }
      return networks[chain] ?? null;
    };
    let client: SwapClient | null = null;
    try {
      client = await getMakerV2Client(mnemonic);
    } catch (err) {
      settleLog.warn("maker client unavailable", { error: errorMessage(err) });
    }

    for (const record of rest) {
      if (!record.fundedTxid && record.fundingStartedAt) {
        const rgbWallet =
          record.rgbLock && deps.getRgbHtlcWallet
            ? await deps.getRgbHtlcWallet().catch(() => undefined)
            : undefined;
        await reconcileBitcoinFunding(record, rgbWallet).catch((err: unknown) =>
          settleLog.warn("could not reconcile a lockup", {
            id: record.id,
            error: errorMessage(err),
          }),
        );
      }
      // A swap from the other network waits until the account moves back.
      if (recordNetwork(record) !== (await networkOf(recordChain(record)))) continue;
      if (
        isChain(record) &&
        recordNetwork(record) !== (await networkOf(recordClaimChain(record)))
      ) {
        continue;
      }
      try {
        if (isChain(record)) {
          let status = "";
          try {
            if (client) status = statusOf(await client.swap(record.id));
          } catch (err) {
            settleLog.warn("maker status unavailable; checking the chain", {
              id: record.id,
              error: errorMessage(err),
            });
          }
          if (status && status !== record.status) {
            await updateMakerV2Swap(record.id, { status });
          }
          // Claim first when the maker hints its lockup is out; the refund
          // path stays open until a claim is built, and decides from the
          // chain's timeout when the maker cannot be asked.
          // A refund the user approved replaces a dead claim.
          if (
            !record.restored &&
            !(record.refundApprovedAt && isChainRefundAwaitingUser(record)) &&
            (!status || CHAIN_LOCKUP_HINT_STATUSES.has(status))
          ) {
            // A lockup this wallet will not claim (wrong amount or asset) must
            // not keep its own lockup from being refunded below.
            const claimed = await claimMakerV2ReverseSwap(record.id, deps, status).catch(
              (err: unknown) => {
                settleLog.warn("chain swap claim failed; checking the refund", {
                  id: record.id,
                  error: errorMessage(err),
                });
                return null;
              },
            );
            if (claimed?.state === "broadcast") {
              settleLog.info("watcher claimed a chain swap", { id: record.id, txid: claimed.txid });
              continue;
            }
          }
          const outcome = await refundMakerV2Swap(record.id, deps, status || undefined);
          if (outcome.state === "broadcast") {
            settleLog.info("watcher broadcast a refund", { id: record.id, txid: outcome.txid });
          }
          continue;
        }
        if (isReverse(record)) {
          let status = "";
          try {
            status = await readRecordedStatus(record, client, mnemonic);
          } catch (err) {
            settleLog.warn("maker status unavailable; checking the chain", {
              id: record.id,
              error: errorMessage(err),
            });
          }
          if (status && status !== record.status) {
            await updateMakerV2Swap(record.id, { status });
          }
          // The maker's status only says when to look; the claim itself
          // checks the chain. No answer at all is a reason to look, too.
          if (!status || REVERSE_LOCKUP_HINT_STATUSES.has(status)) {
            const outcome = await claimMakerV2ReverseSwap(record.id, deps, status);
            if (outcome.state === "broadcast") {
              settleLog.info("watcher claimed a swap", { id: record.id, txid: outcome.txid });
            }
          }
          continue;
        }

        // The lockup may have been reconciled from the chain just above.
        const reconciled = (await getMakerV2SwapRecord(record.id)) ?? record;
        if (
          isAssetSubmarine(reconciled) &&
          reconciled.rgbLock &&
          !reconciled.rgbLock.transportEndpoints?.length &&
          reconciled.fundedTxid &&
          !reconciled.rgbLockConsignment &&
          deps.getRgbHtlcWallet
        ) {
          await recoverRgbLockConsignment(reconciled, await deps.getRgbHtlcWallet()).catch(
            (err: unknown) =>
              settleLog.warn("RGB lock consignment not recovered", {
                id: record.id,
                error: errorMessage(err),
              }),
          );
        }
        const current = (await getMakerV2SwapRecord(record.id)) ?? record;
        if (client && current.rgbLockConsignment && !current.rgbLockPostedAt) {
          await postMakerV2RgbLock(record.id, client).catch((err: unknown) =>
            settleLog.warn("RGB lock hand-over failed", {
              id: record.id,
              error: errorMessage(err),
            }),
          );
        }
        // The refund path handles maker outages using the stored timeout and
        // the chain. Do not gate it on a successful status poll here.
        const outcome = await refundMakerV2Swap(record.id, deps);
        if (outcome.state === "broadcast") {
          settleLog.info("watcher broadcast a refund", { id: record.id, txid: outcome.txid });
        }
      } catch (err) {
        await recordWatchFailure(record.id, err);
      }
    }
  } catch (err) {
    settleLog.warn("watch pass failed", { error: errorMessage(err) });
  }
}

/**
 * Record how many claims wait for the wallet to be unlocked, for the lock
 * screen, and tell the user once when the first one starts waiting. Never
 * throws: a missed notice must not stop the watch pass.
 */
async function noteClaimsAwaitingUnlock(count: number): Promise<void> {
  const key = STORAGE_KEYS.MAKER_V2_CLAIMS_AWAITING_UNLOCK;
  try {
    const previous = Number((await chrome.storage.local.get(key))[key] ?? 0);
    if (previous === count) return;
    if (count === 0) await chrome.storage.local.remove(key);
    else await chrome.storage.local.set({ [key]: count });
    if (previous === 0 && count > 0 && chrome.notifications?.create) {
      await chrome.notifications.create({
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon128.png"),
        title: await translateNotificationText("Swap waiting for you"),
        message: await translateNotificationText(
          "Unlock the wallet to receive the funds from your swap.",
        ),
      });
    }
  } catch (err) {
    settleLog.warn("could not record claims awaiting unlock", { error: errorMessage(err) });
  }
}

function statusOf(swap: unknown): string {
  return String((swap as { status?: unknown } | null)?.status ?? "");
}

async function recordWatchFailure(id: string, err: unknown): Promise<void> {
  const message = errorMessage(err);
  settleLog.warn("watch pass failed for a swap", { id, error: message });
  await updateMakerV2Swap(id, { lastError: message }).catch(() => undefined);
}
