import {
  MAKER_RGB_USDT_CONTRACT_ID,
  MAKER_RGB_USDT_SCHEMA,
  type MakerRgbUsdtSchema,
} from "@/lib/assets/known-assets";
/**
 * The v2 swap client and the RGB Lightning client use distinct APIs and
 * store their maker URLs separately.
 *
 * An optional organization key attributes new swaps to that organization.
 * It cannot move funds. Keep it separate from the per-swap `swapAuth`
 * used for claims and refunds. Send it only to the configured maker.
 */

import { decodeInvoice } from "@getalby/lightning-tools";
import { rememberOwnSpend } from "@/background/own-spends";
import { init, SwapClient, SwapMasterKey, SwapScript, type Network } from "kaleidoswap";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { mnemonicToSeed } from "@scure/bip39";

import { mutinynetMakerLane, NEXT_MAKER_URL } from "@/lib/swap/maker-endpoints";
import { log } from "@/lib/log";
import {
  assertAssetLockupWithinBound,
  assertApprovedReceive,
  assertLiquidUsdtCreate,
  assertLiquidUsdtReverseLock,
  assertChainLockupAmount,
  expectedAssetLockupUnits,
  maxFeeBps,
  pairPartnerFeeBps,
  isAssetSubmarineFrom,
  L_USDT_ASSETS,
  lbtcAssetIdFor,
  MAKER_PAIR_IDS,
  readAssetSubmarinePair,
  readChainPair,
  chainMakerPairId,
  isChainSwapRoute,
  readLiquidUsdtReversePair,
  RGB_SUBMARINE_MAX_HTLC_SAT,
  rgbSubmarineLockFromCreate,
  withoutForeignUsdtRgb,
  type AssetPairTerms,
  type AssetSubmarineFrom,
} from "./maker-v2-assets";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { sanitizeStoredProtocolConfigs } from "@/lib/wallet/networks";
import {
  clearEncryptedPartnerApiKey,
  loadDecryptedPartnerApiKey,
  saveEncryptedPartnerApiKey,
} from "@/lib/wallet/credential-store";
import { createSerialQueue } from "@/lib/runtime/serial-queue";

const makerV2Log = log.scope("MakerV2");

/**
 * Validate the complete organization key locally so the user can correct
 * a format error before contacting the maker.
 */
const PARTNER_KEY = /^kld_(test|live)_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/;
/**
 * A copied public identifier lacks the secret part of the key. Detect it
 * separately to explain which value the user needs.
 */
const PARTNER_KEY_PREFIX_ONLY = /^kld_(test|live)_[0-9a-f]{32}$/;

export interface MakerV2Config {
  /** The maker's `/v2` base URL, e.g. `https://maker-next.mutinynet.kaleidoswap.com/v2`. */
  makerUrl: string;
  /** Absent when the venue is configured without attribution. */
  apiKey?: string;
}

let wasmReady: Promise<void> | null = null;
let client: SwapClient | null = null;
let clientKey = "";

/**
 * Load the SDK's wasm once per worker lifetime.
 *
 * The binary is passed explicitly rather than left to the SDK's own `wasmUrl`:
 * that URL is built from `import.meta.url`, which after bundling points at the
 * service-worker bundle instead of the binary. The build copies it to
 * dist/ (scripts/esbuild-swap-sdk-wasm-copy-plugin.mjs).
 */
async function ensureWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = init(chrome.runtime.getURL("kaleido_swap_sdk_bg.wasm")).catch((err: unknown) => {
      // Clear the memo so a transient failure (worker evicted mid-fetch) can be
      // retried instead of poisoning the venue for the worker's whole life.
      wasmReady = null;
      throw err;
    });
  }
  return wasmReady;
}

function normalizeMakerUrl(makerUrl: string): string {
  return makerUrl.trim().replace(/\/+$/, "");
}

/**
 * KaleidoSwap's own maker for each swap network, used until the user stores
 * another. Mainnet has none yet, so a mainnet wallet stays unconfigured.
 */
const DEFAULT_MAKER_V2_URLS: Partial<Record<Network, string>> = {
  signet: NEXT_MAKER_URL,
};

/**
 * The build's partner key for each default maker (VITE_SIGNET_PARTNER_API_KEY),
 * so the extension's swaps are attributed until the user stores a key of their
 * own. Sent only to the default maker of the same network, never to a maker
 * the user configured.
 */
function buildPartnerApiKeys(): Partial<Record<Network, string>> {
  return { signet: process.env.VITE_SIGNET_PARTNER_API_KEY?.trim() || undefined };
}

/** The built-in key when `makerUrl` is the network's default maker, else "". */
async function defaultPartnerApiKey(makerUrl: string): Promise<string> {
  try {
    const network = await resolveMakerV2Network("bitcoin");
    return DEFAULT_MAKER_V2_URLS[network] === makerUrl
      ? (buildPartnerApiKeys()[network] ?? "")
      : "";
  } catch {
    return "";
  }
}

/** The default maker for the Bitcoin account's network, or "" when there is none. */
async function defaultMakerV2Url(): Promise<string> {
  try {
    return DEFAULT_MAKER_V2_URLS[await resolveMakerV2Network("bitcoin")] ?? "";
  } catch {
    // testnet3 or regtest: no KaleidoSwap maker serves them.
    return "";
  }
}

/** The stored maker URL, else the default for the Bitcoin account's network. */
export async function resolveMakerV2Url(): Promise<string> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.MAKER_V2_URL]);
  return (
    normalizeMakerUrl(String(stored[STORAGE_KEYS.MAKER_V2_URL] ?? "")) ||
    (await defaultMakerV2Url())
  );
}

/** Throw with an actionable message unless `apiKey` is a complete key. */
function assertPartnerApiKey(apiKey: string): void {
  const value = apiKey.trim();
  if (PARTNER_KEY.test(value)) return;
  if (PARTNER_KEY_PREFIX_ONLY.test(value)) {
    throw new Error(
      "This is the key's public identifier, not the key. The secret half is " +
        "shown once, when the key is created — issue a new key and copy the " +
        "whole kld_…_… value.",
    );
  }
  throw new Error(
    "Not an organization API key. Expected kld_test_… or kld_live_… as issued " +
      "by the partner panel.",
  );
}

/** Persist the venue's maker URL and, when given, its attribution key. */
export async function saveMakerV2Config(config: MakerV2Config, mnemonic: string): Promise<void> {
  const makerUrl = normalizeMakerUrl(config.makerUrl);
  if (!makerUrl) throw new Error("A maker URL is required");
  const url = new URL(makerUrl);
  // The SDK enforces this too, but a stored value that can never build a
  // client is worth refusing at the point someone types it.
  const isLoopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !isLoopback) {
    throw new Error("The maker URL must be https (or a loopback address)");
  }

  await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_URL]: makerUrl });

  if (config.apiKey) {
    assertPartnerApiKey(config.apiKey);
    await saveEncryptedPartnerApiKey(config.apiKey.trim(), mnemonic, makerUrl);
  } else {
    await clearEncryptedPartnerApiKey();
  }
  resetMakerV2Client();
}

export async function loadMakerV2Config(mnemonic: string | null): Promise<MakerV2Config | null> {
  const makerUrl = await resolveMakerV2Url();
  if (!makerUrl) return null;
  // A locked wallet cannot decrypt the user's own key, so it falls back to the
  // built-in one (public, needs no seed) or, off the default maker, goes
  // unattributed: pairs and quotes need no credential.
  const stored = mnemonic ? await loadDecryptedPartnerApiKey(mnemonic, makerUrl) : "";
  const apiKey = stored || (await defaultPartnerApiKey(makerUrl));
  return { makerUrl, apiKey: apiKey || undefined };
}

function resetMakerV2Client(): void {
  client?.free?.();
  client = null;
  clientKey = "";
}

/**
 * The venue's client, built on first use and reused after.
 *
 * Falls back to the unauthenticated constructor when no key is configured, so
 * the venue works — unattributed — before anyone has pasted a key.
 */
export async function getMakerV2Client(
  mnemonic: string | null,
  approvedMakerUrl?: string,
): Promise<SwapClient> {
  return (await resolveMakerV2Endpoint(mnemonic, approvedMakerUrl)).client;
}

// Keep the URL and client from the same settings snapshot.
async function resolveMakerV2Endpoint(mnemonic: string | null, approvedMakerUrl?: string) {
  const config = await loadMakerV2Config(mnemonic);
  if (!config) throw new Error("The maker-rs v2 venue is not configured");
  const { makerUrl } = config;

  if (approvedMakerUrl !== undefined && makerUrl !== approvedMakerUrl) {
    throw new Error("The selected maker changed. Review the swap again.");
  }

  const cacheKey = `${makerUrl}#${config.apiKey ?? ""}`;
  if (client && clientKey === cacheKey) return { client, makerUrl };

  await ensureWasm();
  resetMakerV2Client();
  client = config.apiKey
    ? SwapClient.forKaleidoMaker({
        makerUrl,
        apiKey: config.apiKey,
      })
    : new SwapClient(makerUrl);
  clientKey = cacheKey;
  makerV2Log.info("maker-rs v2 client ready", {
    makerUrl,
    // The identifier, never the key: this is the same value the panel shows.
    apiKeyId: client.apiKeyId,
    apiKeyEnvironment: client.apiKeyEnvironment,
    attributed: Boolean(config.apiKey),
  });
  return { client, makerUrl };
}

/** A website's swap keeps using the maker approved at creation after a settings change.
 * Status and reverse lock reads use the public API and the per-swap credential.
 * Never send the current maker's partner key to the maker on an old record.
 */
export async function withSwapMaker<T>(
  mnemonic: string | null,
  recordedUrl: string | undefined,
  read: (client: SwapClient) => Promise<T>,
): Promise<T> {
  if (!recordedUrl || recordedUrl === (await resolveMakerV2Url())) {
    return read(await getMakerV2Client(mnemonic, recordedUrl));
  }
  await ensureWasm();
  const original = new SwapClient(recordedUrl);
  try {
    return await read(original);
  } finally {
    original.free();
  }
}

/** The maker's pair tables, made safe to send to the popup. */
export async function listMakerV2Pairs(mnemonic: string | null): Promise<{
  submarine: unknown;
  reverse: unknown;
  chain: unknown;
}> {
  const { client: active, makerUrl } = await resolveMakerV2Endpoint(mnemonic);
  const [submarine, reverse, chain] = await Promise.all([
    active.submarinePairs(),
    active.reversePairs(),
    // Beta serves BTC ↔ Lightning only. Its chain endpoint returns 404.
    mutinynetMakerLane(makerUrl) === "Beta" ? {} : active.chainPairs(),
  ]);
  // Limits and fees cross the wasm boundary as bigint.
  return {
    submarine: withoutForeignUsdtRgb(toMessageSafe(submarine), MAKER_RGB_USDT_CONTRACT_ID),
    reverse: withoutForeignUsdtRgb(toMessageSafe(reverse), MAKER_RGB_USDT_CONTRACT_ID),
    chain: toMessageSafe(chain),
  };
}

/** The maker's view of a swap, made safe to send to the popup. */
export async function getMakerV2Swap(mnemonic: string | null, swapId: string): Promise<unknown> {
  const active = await getMakerV2Client(mnemonic);
  // `events[].ts` crosses the wasm boundary as bigint.
  return toMessageSafe(await active.swap(swapId));
}

export interface MakerV2State {
  /** A maker URL is stored, or the network has a default one. */
  readonly configured: boolean;
  readonly makerUrl: string | null;
  /**
   * True when a key is stored for this maker AND the wallet is unlocked, i.e.
   * the next swap will be attributed. A locked wallet reports `false` with
   * `configured: true`, which is the honest answer: the venue works, the
   * attribution does not until the seed is in memory.
   */
  readonly attributed: boolean;
  /** Public identifier of the configured organization key. */
  readonly apiKeyId: string | null;
  /** `"test"` or `"live"`, read off the key itself. */
  readonly apiKeyEnvironment: string | null;
}

/** Whether a maker is stored or defaulted, without touching the credential. */
export async function isMakerV2Configured(): Promise<boolean> {
  return Boolean(await resolveMakerV2Url());
}

/**
 * What the settings surface renders. Never throws: an unconfigured venue and a
 * maker that cannot be reached are both states to display, not failures.
 */
export async function getMakerV2State(mnemonic: string | null): Promise<MakerV2State> {
  const config = await loadMakerV2Config(mnemonic);
  if (!config) {
    return {
      configured: false,
      makerUrl: null,
      attributed: false,
      apiKeyId: null,
      apiKeyEnvironment: null,
    };
  }
  if (!config.apiKey) {
    return {
      configured: true,
      makerUrl: config.makerUrl,
      attributed: false,
      apiKeyId: null,
      apiKeyEnvironment: null,
    };
  }
  // Building the client parses the key locally — no network call, and the
  // identifier it exposes is the public half.
  try {
    const active = await getMakerV2Client(mnemonic);
    return {
      configured: true,
      makerUrl: config.makerUrl,
      attributed: true,
      apiKeyId: active.apiKeyId ?? null,
      apiKeyEnvironment: active.apiKeyEnvironment ?? null,
    };
  } catch (err) {
    makerV2Log.warn("could not build the attributed client", {
      message: (err as Error)?.message ?? String(err),
    });
    return {
      configured: true,
      makerUrl: config.makerUrl,
      attributed: false,
      apiKeyId: null,
      apiKeyEnvironment: null,
    };
  }
}

// ── Submarine swaps (Liquid or Bitcoin in, Lightning out) ──────────────────
//
// The one swap shape that asks nothing of this wallet but a send. The maker
// pays the invoice and then claims the HTLC itself, so there is no claim
// transaction to build here, no MuSig2 session, and no policy-asset fee input
// to fund — all of which a chain swap's claim would need
// (`e2e/liquid-submarine-flow.sh`: "the maker claims a user-funded Liquid HTLC
// after paying the user's LN invoice").
//
// The refund path is the exception: if the maker takes the lockup and never
// pays, recovering it needs the script machinery this shape otherwise avoids.
// That lives in maker-v2-settle.ts, driven by the `makerV2Watch` alarm and a
// manual Refund. It refunds L-BTC and on-chain BTC lockups, sending the
// stored swapAuth for cooperative refunds. If cooperation is refused,
// recovery falls back to the script path after the lockup timeout.

/**
 * What a record created before the network was resolved per swap was made on.
 * Every such swap ran against the signet maker, so this is a fact about stored
 * data rather than a default for new swaps.
 */
const LEGACY_SWAP_NETWORK: Network = "signet";

/**
 * The chain this wallet settles a swap on: where a submarine swap's lockup is
 * sent from and refunded to, and where a reverse swap's claim pays.
 *
 * `"bitcoin"` is the on-chain BTC wallet (the RGB-L1 account's vanilla
 * coins); `"liquid"` is the Liquid account.
 */
export type SwapChain = "bitcoin" | "liquid";

/** The chain an asset symbol from the maker's route table lives on. */
function chainOfAsset(symbol: string): SwapChain | null {
  // USDT-RGB lives on Bitcoin L1, in the RGB-L1 account's colored coins.
  if (symbol === "BTC" || symbol === "USDT-RGB") return "bitcoin";
  if (symbol === "L-BTC" || symbol === "L-USDT") return "liquid";
  return null;
}

/**
 * The chain a stored swap settles on, read off its pair: a submarine swap's
 * from-asset (what it locked), a reverse swap's to-asset (what it claims).
 * Records from before on-chain BTC was wired are all Liquid, which is also
 * the answer for a record with no pair to read.
 */
export function recordChain(
  record: Partial<Pick<MakerV2SwapRecord, "kind" | "pairId">>,
): SwapChain {
  const [from = "", to = ""] = (record.pairId ?? "").split("/");
  // A chain swap's lockup and refund are on its from-asset's chain; its claim
  // is on the other (see recordClaimChain).
  if (record.kind === "chain") return chainOfAsset(from) ?? "bitcoin";
  return chainOfAsset(record.kind === "reverse" ? to : from) ?? "liquid";
}

/** The chain a swap's claim pays on: a chain swap's to-asset's chain, else the swap's own chain. */
export function recordClaimChain(
  record: Partial<Pick<MakerV2SwapRecord, "kind" | "pairId">>,
): SwapChain {
  if (record.kind !== "chain") return recordChain(record);
  const to = (record.pairId ?? "").split("/")[1] ?? "";
  return chainOfAsset(to) ?? "liquid";
}

/**
 * The swap SDK network matching the wallet account that settles on `chain`.
 *
 * Liquid swaps follow the Liquid account; on-chain BTC swaps follow the
 * RGB-L1 account, which holds this wallet's on-chain BTC. Mainnet maps to
 * `"mainnet"`; Liquid testnet and Bitcoin signet map to `"signet"`, which is
 * the SDK's name for the KaleidoSwap test maker (Mutinynet on the Bitcoin
 * side, Liquid testnet on the Liquid side — `"testnet"` is testnet3, which no
 * KaleidoSwap maker serves and `SwapClient.forNetwork` rejects).
 *
 * The SDK validates the maker's lockup address against this network, so a
 * maker URL that does not match the account fails at create rather than
 * producing a swap that the wallet funds on the wrong chain.
 *
 * Swap keys are BIP85-derived from the wallet seed and do not depend on the
 * network (it only changes the xpub's version bytes), so a swap made under the
 * old hard-coded `"signet"` re-derives the same key either way.
 */
export async function resolveMakerV2Network(chain: SwapChain = "liquid"): Promise<Network> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.PROTOCOLS]);
  const protocols = sanitizeStoredProtocolConfigs(
    stored[STORAGE_KEYS.PROTOCOLS] as Parameters<typeof sanitizeStoredProtocolConfigs>[0],
  );
  return chain === "bitcoin"
    ? bitcoinToSwapNetwork(protocols.rgbL1.network)
    : liquidToSwapNetwork(protocols.liquid.network);
}

/** Pure half of {@link resolveMakerV2Network}, exported for tests. */
export function liquidToSwapNetwork(liquidNetwork: string): Network {
  return liquidNetwork === "mainnet" ? "mainnet" : "signet";
}

/**
 * Pure half of {@link resolveMakerV2Network} for on-chain BTC. Unlike Liquid
 * there is a wrong answer here: an account on testnet3 or regtest has no
 * KaleidoSwap maker, and folding it onto signet would mint lockup addresses
 * for a chain the account cannot pay.
 */
export function bitcoinToSwapNetwork(bitcoinNetwork: string): Network {
  if (bitcoinNetwork === "mainnet") return "mainnet";
  if (bitcoinNetwork === "mutinynet") return "signet";
  throw new Error(
    `On-chain BTC swaps need the Bitcoin account on mainnet or Mutinynet; ` +
      `it is on ${bitcoinNetwork}.`,
  );
}

/** The network a stored swap was created on. */
export function recordNetwork(record: Pick<MakerV2SwapRecord, "network">): Network {
  return record.network ?? LEGACY_SWAP_NETWORK;
}

/** The wallet account that settles on `chain`, for messages. */
export function chainAccountLabel(chain: SwapChain): string {
  return chain === "bitcoin" ? "Bitcoin account" : "Liquid account";
}

/**
 * Refuse to act on a swap whose network is no longer the wallet's.
 *
 * A record outlives the account setting it was created under. Funding it
 * after the account moved would send from one chain to an address minted for
 * the other.
 */
export async function assertSwapNetworkCurrent(
  record: Pick<MakerV2SwapRecord, "id" | "network"> &
    Partial<Pick<MakerV2SwapRecord, "kind" | "pairId">>,
): Promise<void> {
  const chain = recordChain(record);
  const current = await resolveMakerV2Network(chain);
  const swapNetwork = recordNetwork(record);
  if (current !== swapNetwork) {
    const account = chainAccountLabel(chain);
    throw new Error(
      `Swap ${record.id} was created on ${swapNetwork}, but the ${account} is now on ` +
        `${current}. Switch the ${account} back to act on it.`,
    );
  }
  // A chain swap also pays its claim to the account on the other chain.
  if (record.kind === "chain") {
    const claimChain = recordClaimChain(record);
    const claimCurrent = await resolveMakerV2Network(claimChain);
    if (claimCurrent !== swapNetwork) {
      const claimAccount = chainAccountLabel(claimChain);
      throw new Error(
        `Swap ${record.id} was created on ${swapNetwork}, but the ${claimAccount} is now on ` +
          `${claimCurrent}. Switch the ${claimAccount} back to act on it.`,
      );
    }
  }
}

export interface MakerV2SwapRecord {
  /** Set together only for swaps created through the approved website prompt. */
  readonly dappOrigin?: string;
  readonly dappMakerUrl?: string;
  readonly destinationAccount?: string;
  readonly id: string;
  readonly pairId: string;
  /** Where the lockup goes. Kept background-side; never sent to the popup. */
  readonly address: string;
  /** Smallest unit of the from-asset — what must be sent to `address`. */
  readonly expectedAmount: number;
  /** Liquid asset to lock. Absent for a Bitcoin lockup. */
  readonly assetId?: string;
  /** Per-swap taker credential, issued once on create. Background-side only. */
  readonly swapAuth?: string;
  /** BIP85 index of the swap key (refund key; claim key on a reverse swap),
   * so a refund or claim can re-derive it. */
  readonly refundKeyIndex: number;
  /** SDK network the swap was created on. Absent on records from before it
   * was resolved per swap, which were all signet. */
  readonly network?: Network;
  readonly invoice: string;
  /** Sats the invoice settles for, decoded from it at create time. The bound
   * the lockup was accepted against, re-checked before funding. */
  readonly invoiceAmount: number;
  readonly createdAt: number;
  /** Set once the lockup is broadcast. */
  fundedTxid?: string;
  fundingStartedAt?: number;
  /**
   * Display hint only: when last checked, the maker had expired this swap and
   * this wallet's Esplora showed nothing paying its lockup address, so the
   * reserved funding most likely never broadcast. It changes no watch, reconcile
   * or refund decision, and is ignored once a lockup txid is recorded.
   */
  fundingNotSeenAt?: number;
  /**
   * The maker's create response, JSON-safe (64-bit integers narrowed to
   * numbers, `swapAuth` dropped — it is kept on its own field). This is what
   * `SwapScript.fromSubmarine` rebuilds the HTLC from, so without it a stalled
   * lockup cannot be refunded. Absent on records from before refunds existed.
   */
  readonly createResponse?: Record<string, unknown>;
  /** Last wire status the maker reported, e.g. `invoice.failedToPay`. */
  status?: string;
  /** Wallet-owned address on the lockup's chain that the refund pays. Chosen
   * once, on the first refund attempt, so a retry never pays somewhere else. */
  refundAddress?: string;
  /** Refund transaction, recorded BEFORE it is broadcast so a retry after a
   * failed or interrupted broadcast resends these bytes instead of building a
   * second, conflicting refund. */
  refundTxid?: string;
  refundTxHex?: string;
  /** Set once the refund broadcast succeeded (or the network already had it). */
  refundBroadcastAt?: number;
  /** The refund is confirmed on chain, not merely accepted by a mempool. */
  refundConfirmedAt?: number;
  /** Lockup-chain height from which the script-path refund is valid. Set
   * when the cooperative refund was refused before the timeout. */
  refundableAtHeight?: number;
  /** Last settle failure, message only, for display. */
  lastError?: string;
  /** Rebuilt from the maker's swap/restore after a reinstall, not created
   * here: no swapAuth, and the create response is reconstructed. */
  readonly restored?: boolean;
  /**
   * `"reverse"` for Lightning in, on-chain out. Absent means submarine, which
   * every record from before reverse swaps is. On a reverse record
   * `refundKeyIndex` is the CLAIM key's index. The preimage is never stored:
   * it is re-derived from the seed and `preimageNonce` when claiming (see
   * "Reverse-swap preimages" below), or — on a record without a nonce, made
   * before random preimages — from the seed at `refundKeyIndex`.
   */
  readonly kind?: "submarine" | "reverse" | "chain";
  /**
   * Chain only: BIP85 index of the claim key. `refundKeyIndex` is the key that
   * refunds the Bitcoin lockup, so a chain swap holds two indices.
   */
  readonly claimKeyIndex?: number;
  /** Chain only: Liquid asset units the maker locks for this wallet to claim. */
  readonly receiveAmount?: number;
  /** Reverse and chain: `sha256(preimage)`, checked against the re-derivation. */
  readonly preimageHash?: string;
  /** Reverse only: wallet-owned address the claim pays, fixed at create. */
  readonly claimAddress?: string;
  /** Reverse only: claim transaction, recorded before broadcast like a refund. */
  claimTxid?: string;
  claimTxHex?: string;
  /** The network has the claim (accepted, or already known). Not completion:
   * only `claimConfirmedAt` is. */
  claimBroadcastAt?: number;
  /**
   * Reverse only, records created from random preimages on: 32 random bytes
   * (hex) the preimage is derived from with the seed. Not secret on its own.
   */
  readonly preimageNonce?: string;
  /** Reverse only: the lockup output the claim spends, verified confirmed on
   * this wallet's own Esplora before the claim was built. */
  lockupTxid?: string;
  lockupVout?: number;
  /** Reverse only: how deep the maker's lockup was on the last check, for the
   * screen. Display only; the claim re-checks the chain itself. */
  lockupProgress?: {
    txid?: string;
    confirmations: number;
    needed: number;
    checkedAt: number;
    /** When this wallet first saw the lockup on chain. */
    seenAt?: number;
  };
  /** Reverse only, paid from Arkade: the Intents corridor swap and what it locked. */
  corridorSwapId?: string;
  corridorFundSat?: number;
  /** Reverse only: the chain shows the claim confirmed. The swap is done. */
  claimConfirmedAt?: number;
  /** Reverse only: the lockup was spent by a transaction that is not this
   * wallet's claim (the maker's timeout refund). Nothing is left to claim. */
  lockupLostAt?: number;
  /** USDT-RGB reverse only: what the maker committed to lock. */
  readonly rgbLock?: MakerV2RgbLock;
  /** USDT-RGB: the RGB-L1 wallet accepted the lock consignment. */
  rgbLockAcceptedAt?: number;
  /** USDT-RGB submarine only: this wallet's lock consignment (base64), kept for the
   * maker hand-over and for a refund. */
  rgbLockConsignment?: string;
  rgbLockVout?: number;
  /** USDT-RGB submarine only: the maker took the lock consignment. */
  rgbLockPostedAt?: number;
  /** USDT-RGB submarine only: failed hand-overs so far, and the earliest next one. */
  rgbLockPostAttempts?: number;
  rgbLockNextPostAt?: number;
  /** USDT-RGB submarine only: the hand-over can never be made (no swap credential). */
  rgbLockPostAbandoned?: boolean;
  /** USDT-RGB reverse only: the wallet's payout receive, fixed on first use. */
  rgbPayoutRecipientId?: string;
  /** USDT-RGB reverse only: the RGB-L1 wallet's record of the claim spend. */
  rgbOperationId?: string;
  /** USDT-RGB reverse only: the claim's consignment reached the payout receive. */
  rgbProvidedAt?: number;
  /** Reverse only: the wallet account paying the maker's invoice. */
  paymentProtocol?: ReversePaymentProtocol;
  /** Reverse only: a payment of the invoice was started from this wallet. */
  paymentStartedAt?: number;
  /** Reverse only: the paying account reports the payment complete. */
  paymentSettledAt?: number;
  /**
   * Asset routes only: the maker's own id for the pair (`USDT-RGB@L1/BTC@LN`,
   * `L-USDT@LIQUID/BTC@LN`, `BTC@LN/L-USDT@LIQUID`), as published. Display only; `pairId`
   * stays `${from}/${to}` like every other record.
   */
  readonly makerPairId?: string;
  /** Asset routes only: the pair rate the create was checked at (sat per unit
   * on a submarine, units per sat on a reverse), for the re-check before funding. */
  readonly assetRate?: number;
  /** Submarines only: the partner fee the pair declared at create, for the same re-check. */
  readonly partnerFeeBps?: number;
  /** Liquid asset routes only: the asset the fees are charged in (L-BTC). */
  readonly feeAssetId?: string;
  /** Reverse asset routes only: the least the review promised, in payout units.
   * Re-checked against `expectedAmount` before the invoice is paid. */
  readonly approvedMinReceive?: number;
  /**
   * Submarines only: this wallet's own Esplora shows the lockup output
   * spent by a confirmed transaction that is not this wallet's refund. Until
   * then a maker status of `transaction.claimed` is not "done".
   */
  lockupClaimedAt?: number;
  /** Submarines only: the maker said settled but the chain showed the
   * lockup still unspent on the last check, so the timeout refund stays open. */
  lockupUnspentSeenAt?: number;
  /** USDT-RGB submarine only: the RGB-L1 wallet's record of the refund spend. */
  rgbRefundOperationId?: string;
  /**
   * Chain only: this wallet's own Bitcoin lockup was found spent by a
   * transaction that is not this wallet's refund (the maker's claim). Nothing
   * is left to refund.
   */
  ownLockupSpender?: string;
  /**
   * Chain only: the user confirmed the refund of a lockup awaiting it, and the
   * fee rate the review showed. The watcher may finish an approved refund
   * (from the timeout block after a cooperative refusal) without asking again.
   */
  refundApprovedAt?: number;
  refundApprovedFeeRate?: number;
}

/**
 * The wallet accounts that can pay a reverse swap's invoice: Spark, the RGB
 * Lightning node and the external NWC/LND wallet (`EXTERNAL_LN`) pay the
 * BOLT11 directly; Arkade pays it through an Intents corridor quote, which the
 * maker settles in-process when the invoice is its own (USDT-RGB only).
 */
export type ReversePaymentProtocol = "SPARK" | "RGB_LN" | "EXTERNAL_LN" | "ARKADE";
export const REVERSE_PAYMENT_PROTOCOLS: readonly ReversePaymentProtocol[] = [
  "SPARK",
  "RGB_LN",
  "EXTERNAL_LN",
  "ARKADE",
];

/** The RGB half of a USDT-RGB reverse create response, JSON-safe. */
export interface MakerV2RgbLock {
  readonly assetId: string;
  /** Contract units (six decimals for USDT). */
  readonly amount: number;
  readonly recipientId: string;
  /** u64 as a decimal string. */
  readonly blinding: string;
  readonly htlcSat: number;
  readonly claimFeeRate?: number;
  /** Only from makers that relayed the lock through a proxy (before kaleidoswap 0.18). */
  readonly transportEndpoints?: string[];
  readonly minConfirmations: number;
  /** USDT-RGB submarine only: the HTLC output script the lock pays. */
  readonly scriptPubkey?: string;
  /** USDT-RGB submarine only: the early-refund protocol the maker co-signs. */
  readonly cooperativeRefund?: string;
}

/** What the popup is allowed to see: no address, no credential. */
export interface MakerV2SwapQuote {
  readonly id: string;
  readonly pairId: string;
  /** The chain this wallet settles the swap on. */
  readonly chain: SwapChain;
  readonly expectedAmount: number;
  readonly assetId?: string;
  /** Sats the invoice will settle for, read back from the swap. */
  readonly invoiceAmount: number;
  /** A lockup is out, or an attempt was started whose outcome is not yet known. */
  readonly funded: boolean;
  /**
   * The payment hash of the swap's Lightning leg (see
   * {@link lightningPaymentHash}). A caller funds only when it matches the
   * invoice it quoted.
   */
  readonly paymentHash?: string;
  /**
   * A lockup attempt was reserved but no txid was recorded: the send may or
   * may not have broadcast. The swap is not fundable again until the watcher
   * reconciles it from the chain.
   */
  readonly fundingUnresolved: boolean;
  /**
   * The funding is unresolved, the maker expired the swap and no lockup was
   * seen on chain: most likely nothing left the wallet. Display only.
   */
  readonly fundingNotSeen?: boolean;
}

/** A stored swap as the popup's list renders it. Still no address. */
export interface MakerV2SwapSummary extends MakerV2SwapQuote {
  readonly kind: "submarine" | "reverse" | "chain";
  /** Chain only: L-USDT units the claim receives. */
  readonly receiveAmount?: number;
  /** Reverse only: this wallet has started paying the invoice, from this account. */
  readonly paymentProtocol?: ReversePaymentProtocol;
  readonly paying: boolean;
  /** Reverse only: the claim is out. */
  readonly claimed: boolean;
  readonly claimTxid?: string;
  /** Reverse only: the chain shows the claim confirmed. */
  readonly claimConfirmed: boolean;
  /** Reverse only: the lockup was spent by something other than our claim. */
  readonly lockupLost: boolean;
  /** Reverse only: the maker's hold invoice, to pay again after a reopen. */
  readonly invoice?: string;
  readonly createdAt: number;
  readonly fundedTxid?: string;
  readonly status?: string;
  /**
   * No refund is out yet and one can be taken: the maker failed or expired
   * the funded swap, or its timeout block has passed while the maker still
   * reports it live and unpaid.
   */
  readonly refundable: boolean;
  /**
   * Chain only: refundable because the maker refunded its own lockup (or it
   * was lost) and the claim can no longer happen. Refunded only on the user's
   * confirmation, after a review.
   */
  readonly refundAwaitingUser?: boolean;
  /** Chain only: the Bitcoin lockup was taken by something other than our refund. */
  readonly ownLockupSpent?: boolean;
  /** Refundable only because the timeout passed; the maker still says live. */
  readonly timedOut: boolean;
  /** Submarine only: the block the script-path refund is valid from. */
  readonly timeoutBlockHeight?: number;
  readonly refundTxid?: string;
  readonly refunded: boolean;
  readonly refundableAtHeight?: number;
  readonly lastError?: string;
  /** Asset routes only: the maker's published pair id. */
  readonly makerPairId?: string;
  /** Asset submarines only: the chain shows the maker took the lockup. */
  readonly lockupClaimed?: boolean;
}

/**
 * Submarine wire statuses after which the lockup is the taker's to take back.
 * maker-rs `wire_status()`, submarine table — the same set the webapp's
 * submarine status route refunds on.
 */
export const SUBMARINE_REFUNDABLE_STATUSES: ReadonlySet<string> = new Set([
  "invoice.failedToPay",
  "swap.expired",
  "transaction.failed",
  "transaction.lockupFailed",
]);

/**
 * Submarine statuses in which the maker holds (or awaits) the lockup but has
 * not started paying the invoice — maker-rs `wire_status()` for Created,
 * AwaitingPayment, PaymentDetected and PaymentConfirmed.
 *
 * For these unpaid states, the chain timeout determines when the taker
 * can refund via the script path. The maker may still report a confirmed
 * lockup after the timeout block because it tracks expiry by wall time.
 *
 * Deliberately an allowlist rather than "anything but paid". Every status not
 * named here gets no height-only refund:
 *
 * - `invoice.pending` (maker-rs Executing): the maker is paying the invoice
 *   right now. If the payment lands, the lockup is the maker's.
 * - `invoice.paid`: paid; the maker is about to claim. Refunding would take
 *   back a lockup the maker already paid out for.
 * - `transaction.claim.pending` / `transaction.claimed` (Boltz vocabulary;
 *   maker-rs Settled is `transaction.claimed`): the claim is out or done.
 * - `transaction.refunded`, an empty status, or any status a future maker
 *   adds: unknown is not "unpaid".
 *
 * Those still refund once the maker reports a failure status
 * ({@link SUBMARINE_REFUNDABLE_STATUSES}), as before.
 */
export const SUBMARINE_UNPAID_LIVE_STATUSES: ReadonlySet<string> = new Set([
  "swap.created",
  "invoice.set",
  "transaction.mempool",
  "transaction.confirmed",
]);

/**
 * The maker is paying or has paid the invoice: never refunded on height
 * alone. Not consulted by the rule (the allowlist above already leaves these
 * out); named so the exclusion is explicit and tested.
 */
export const SUBMARINE_MAKER_PAYING_STATUSES: ReadonlySet<string> = new Set([
  "invoice.pending",
  "invoice.paid",
  "transaction.claim.pending",
  "transaction.claimed",
]);

/** Submarine statuses after which nothing is left to do on this side. */
export const SUBMARINE_SETTLED_STATUSES: ReadonlySet<string> = new Set([
  "transaction.claimed",
  "transaction.refunded",
]);

/**
 * Reverse wire statuses (maker-rs `wire_status()`, reverse table) after which
 * the maker says it has put a lockup out. A hint for when to look at the
 * chain, never proof: the claim reveals the preimage, which lets the maker
 * settle the hold invoice, so it waits for the wallet's own Esplora to
 * show a confirmed lockup of the agreed asset and amount
 * (maker-v2-settle.ts `verifyReverseLockup`).
 *
 * `invoice.settled` is in this set on purpose. The maker can only settle with
 * the preimage, and it can have the preimage from a claim this wallet built
 * but never got onto the chain — so "settled" means "claim now", not "done".
 */
export const REVERSE_LOCKUP_HINT_STATUSES: ReadonlySet<string> = new Set([
  "transaction.mempool",
  "transaction.confirmed",
  "invoice.settled",
]);

/**
 * Reverse statuses in which the maker has given the swap up. They end the
 * watch only while this wallet has built no claim: without a claim the
 * preimage never left the wallet, the hold invoice cannot settle and the
 * payer gets their payment back. Once a claim exists the preimage may be
 * public, and only the chain decides when the swap is over.
 */
export const REVERSE_ABANDONED_STATUSES: ReadonlySet<string> = new Set([
  "invoice.expired",
  "transaction.refunded",
  "transaction.failed",
  "swap.expired",
]);

/**
 * A wire status in the vocabulary the status sets in this file use. maker-rs
 * reports its own refund of a chain swap's server lockup as
 * `transaction.refunded.mempool` / `transaction.refunded.confirmed`; both are
 * `transaction.refunded` here. The raw value is what gets stored.
 */
export function canonicalWireStatus(status: string | null | undefined): string {
  const value = status ?? "";
  return value.startsWith("transaction.refunded.") ? "transaction.refunded" : value;
}

export function isReverse(record: Pick<MakerV2SwapRecord, "kind">): boolean {
  return record.kind === "reverse";
}

export function isChain(record: Pick<MakerV2SwapRecord, "kind">): boolean {
  return record.kind === "chain";
}

/**
 * Chain wire statuses after which the Bitcoin lockup is the taker's to take
 * back, and the watcher refunds it on its own.
 */
export const CHAIN_REFUNDABLE_STATUSES: ReadonlySet<string> = new Set([
  "transaction.lockupFailed",
  "swap.expired",
  "transaction.failed",
]);

/**
 * The maker refunded its own lockup of a chain swap (maker-rs reports
 * `transaction.refunded.mempool` / `.confirmed`). Its side is over and the
 * claim can no longer happen, so this wallet's Bitcoin lockup is its own to
 * take back. Unlike {@link CHAIN_REFUNDABLE_STATUSES} the watcher does not
 * refund it unasked: it surfaces the swap, and the user confirms the refund.
 */
export function isChainMakerRefunded(record: Pick<MakerV2SwapRecord, "kind" | "status">): boolean {
  return isChain(record) && canonicalWireStatus(record.status) === "transaction.refunded";
}

/**
 * A chain swap whose claim can no longer settle it: the claim never
 * confirmed, and the maker's lockup is gone, either refunded by the maker
 * (its status) or found spent by something other than this wallet's claim
 * (`lockupLostAt`).
 */
export function isChainClaimDead(record: MakerV2SwapRecord): boolean {
  return (
    isChain(record) &&
    !record.claimConfirmedAt &&
    (Boolean(record.lockupLostAt) || isChainMakerRefunded(record))
  );
}

/**
 * A funded chain swap whose own lockup, on-chain BTC or L-USDT, waits for the
 * user to confirm its refund: the claim is dead ({@link isChainClaimDead}), no
 * refund is out, and the lockup was not found taken.
 *
 * Reads only fields every chain record has had since chain swaps shipped
 * (`kind`, `pairId`, `fundedTxid`/`fundingStartedAt`, `status`,
 * `claimConfirmedAt`, `lockupLostAt`, `refundTxid`, `refundConfirmedAt`), so
 * records persisted by earlier builds qualify unchanged.
 */
export function isChainRefundAwaitingUser(record: MakerV2SwapRecord): boolean {
  if (!isChain(record)) return false;
  if (record.pairId.split("/")[0] !== "BTC" && !isChainAssetLock(record)) return false;
  if (!record.fundedTxid && !record.fundingStartedAt) return false;
  if (record.refundTxid || record.refundConfirmedAt || record.ownLockupSpender) return false;
  return isChainClaimDead(record);
}

/**
 * Chain statuses in which no claim of ours is out, so the chain alone releases
 * the Bitcoin lockup once its timeout block passes. A claim reveals the preimage
 * and lets the maker take the lockup: a record with claim bytes is never
 * refunded, whatever the maker says.
 */
export const CHAIN_UNCLAIMED_LIVE_STATUSES: ReadonlySet<string> = new Set([
  "swap.created",
  "transaction.zeroconf.rejected",
  "transaction.mempool",
  "transaction.confirmed",
  "transaction.server.mempool",
  "transaction.server.confirmed",
]);

/** Chain statuses after which the maker says its Liquid lockup is out (or the claim is). A hint to look, never proof. */
export const CHAIN_LOCKUP_HINT_STATUSES: ReadonlySet<string> = new Set([
  "transaction.server.mempool",
  "transaction.server.confirmed",
  "transaction.claim.pending",
  "transaction.claimed",
]);

/** Chain statuses in which the maker has given up; without a claim built nothing is claimed. */
export const CHAIN_ABANDONED_STATUSES: ReadonlySet<string> = new Set([
  "swap.expired",
  "transaction.failed",
  "transaction.lockupFailed",
  "transaction.refunded",
]);

/**
 * A funded chain swap is watched until the claim or the refund confirms, or the
 * Liquid lockup is lost.
 */
export function isChainActive(record: MakerV2SwapRecord): boolean {
  if (!isChain(record)) return false;
  if (!record.fundedTxid && !record.fundingStartedAt) return false;
  // Watched so it is surfaced and its lockup re-checked; refunded only once
  // the user confirms (see isChainRefundAwaitingUser).
  if (isChainRefundAwaitingUser(record)) return true;
  if (record.claimConfirmedAt || record.refundConfirmedAt || record.lockupLostAt) return false;
  if (record.claimTxid || record.refundTxid) return true;
  return canonicalWireStatus(record.status) !== "transaction.refunded";
}

/**
 * Swaps whose next step is a claim this wallet has not built yet. Building it
 * needs the seed, so a locked wallet holds them up. A reverse counts once
 * money is on its way: this wallet paid its invoice, its lockup was seen, or
 * (a hop payout) one of this wallet's submarines funded the invoice it pays.
 */
export function swapsAwaitingClaim(swaps: Record<string, MakerV2SwapRecord>): MakerV2SwapRecord[] {
  const all = Object.values(swaps);
  const fundedHashes = new Set(
    all
      .filter((record) => !isReverse(record) && !isChain(record) && record.fundedTxid)
      .map(lightningPaymentHash)
      .filter((hash): hash is string => Boolean(hash)),
  );
  return all.filter((record) => {
    if (record.claimTxid || record.restored) return false;
    if (isChain(record)) {
      return (
        isChainActive(record) &&
        Boolean(record.fundedTxid) &&
        !record.refundTxid &&
        !isChainRefundAwaitingUser(record)
      );
    }
    if (!isReverseActive(record)) return false;
    if (record.paymentStartedAt || record.lockupProgress) return true;
    if (record.status && REVERSE_LOCKUP_HINT_STATUSES.has(record.status)) return true;
    const hash = lightningPaymentHash(record);
    return Boolean(hash && fundedHashes.has(hash));
  });
}

/** The statuses that make a refund the taker's, for the record's swap kind. */
export function refundableStatuses(record: Pick<MakerV2SwapRecord, "kind">): ReadonlySet<string> {
  return isChain(record) ? CHAIN_REFUNDABLE_STATUSES : SUBMARINE_REFUNDABLE_STATUSES;
}

/** The statuses in which the lockup chain's tip alone releases a refund. */
export function unpaidLiveStatuses(record: Pick<MakerV2SwapRecord, "kind">): ReadonlySet<string> {
  return isChain(record) ? CHAIN_UNCLAIMED_LIVE_STATUSES : SUBMARINE_UNPAID_LIVE_STATUSES;
}

/** A funded swap whose lockup this wallet may have to refund: a submarine or a chain swap. */
export function isRefundActive(record: MakerV2SwapRecord): boolean {
  return isChain(record) ? isChainActive(record) : isSubmarineActive(record);
}

/**
 * The watcher keeps a reverse swap until the chain says it is over: the claim
 * confirmed, or the lockup taken by someone else. A claim that was built is
 * retried whatever the maker reports, because the maker's view of the invoice
 * says nothing about whether this wallet's L-BTC arrived. Without a claim, a
 * maker that gave the swap up ends it (see {@link REVERSE_ABANDONED_STATUSES}).
 */
export function isReverseActive(record: MakerV2SwapRecord): boolean {
  if (!isReverse(record)) return false;
  if (record.claimConfirmedAt || record.lockupLostAt) return false;
  if (record.claimTxid) return true;
  return !(record.status && REVERSE_ABANDONED_STATUSES.has(record.status));
}

/**
 * Funded and not finished: pending refunds stay watched until confirmation.
 *
 * `transaction.claimed` is the maker's word: it only ends a swap this wallet
 * could refund ({@link settlesOnChain}) once this wallet's own Esplora shows
 * the lockup spent ({@link MakerV2SwapRecord.lockupClaimedAt}).
 */
export function isSubmarineActive(record: MakerV2SwapRecord): boolean {
  if (isReverse(record) || isChain(record)) return false;
  if (!record.fundedTxid && !record.fundingStartedAt) return false;
  if (record.refundConfirmedAt) return false;
  if (record.refundTxid) return true;
  if (record.lockupClaimedAt) return false;
  const settled = Boolean(record.status && SUBMARINE_SETTLED_STATUSES.has(record.status));
  if (!settled) return true;
  return (
    Boolean(record.fundedTxid) &&
    (isAssetSubmarine(record) ||
      (record.status === "transaction.claimed" && settlesOnChain(record)))
  );
}

/**
 * A submarine whose end is read from the chain, not from the maker: any asset
 * lockup, and an L-BTC or BTC lockup whose timeout refund this wallet can build.
 */
export function settlesOnChain(record: MakerV2SwapRecord): boolean {
  if (isReverse(record) || isChain(record)) return false;
  return (
    isAssetSubmarine(record) ||
    (isSelfRefundableLockup(record) && submarineTimeoutHeight(record) !== undefined)
  );
}

/** A submarine that locked USDT on RGB or L-USDT rather than sats. */
export function isAssetSubmarine(record: Pick<MakerV2SwapRecord, "kind" | "pairId">): boolean {
  return (
    !isReverse(record) &&
    !isChain(record) &&
    isAssetSubmarineFrom(record.pairId.split("/")[0] ?? "")
  );
}

/** A chain swap that locks L-USDT on Liquid: it is funded and refunded like an asset submarine. */
export function isChainAssetLock(record: Pick<MakerV2SwapRecord, "kind" | "pairId">): boolean {
  return isChain(record) && record.pairId.split("/")[0] === "L-USDT";
}

/** A chain swap that claims L-USDT on Liquid, through a wallet-funded PSET. */
export function isChainAssetClaim(record: Pick<MakerV2SwapRecord, "kind" | "pairId">): boolean {
  return isChain(record) && record.pairId.split("/")[1] === "L-USDT";
}

/** An L-USDT lockup this wallet refunds with a wallet-funded PSET: an asset submarine or a chain swap. */
export function isAssetLockup(record: Pick<MakerV2SwapRecord, "kind" | "pairId">): boolean {
  return isAssetSubmarine(record) || isChainAssetLock(record);
}

/** A reverse swap that pays out L-USDT. */
export function isLiquidAssetReverse(record: Pick<MakerV2SwapRecord, "kind" | "pairId">): boolean {
  return isReverse(record) && record.pairId.split("/")[1] === "L-USDT";
}

/** `claimFeeOutput` on a create whose maker lockup is L-USDT. */
const CLAIM_FEE_OUTPUT_ASK: Record<string, unknown> = { claimFeeOutput: true };

/** The most L-BTC this wallet accepts as a lockup's claim-fee output. */
export const MAX_CLAIM_FEE_OUTPUT_SAT = 5_000;

/**
 * Whether the installed swap SDK can claim an L-USDT lockup from the L-BTC
 * claim-fee output the maker adds to it, so the claim needs no wallet L-BTC.
 */
export function sdkClaimsFromFeeOutput(): boolean {
  const prototype = (SwapScript as unknown as { prototype?: Record<string, unknown> }).prototype;
  return typeof prototype?.constructLiquidFeeOutputClaim === "function";
}

/**
 * Sats of the L-BTC claim-fee output the maker's L-USDT lockup carries for
 * this swap, from its create response, or null when it has none. The output
 * must be in the response's fee asset and within {@link MAX_CLAIM_FEE_OUTPUT_SAT}.
 */
export function claimFeeOutputSat(
  record: Pick<MakerV2SwapRecord, "kind" | "pairId" | "createResponse" | "feeAssetId">,
): number | null {
  if (!isLiquidAssetReverse(record) && !isChainAssetClaim(record)) return null;
  const response = record.createResponse;
  const side = (isChain(record) ? response?.claimDetails : response) as
    Record<string, unknown> | undefined;
  const output = side?.claimFeeOutput as Record<string, unknown> | undefined;
  // record.feeAssetId was checked to be L-BTC when the swap was created.
  if (!output || !record.feeAssetId || output.assetId !== record.feeAssetId) return null;
  const amount = Number(output.amount);
  return Number.isSafeInteger(amount) && amount > 0 && amount <= MAX_CLAIM_FEE_OUTPUT_SAT
    ? amount
    : null;
}

/** An L-USDT claim this wallet makes from the lockup's own L-BTC, with none of its own. */
export function claimsFromFeeOutput(
  record: Pick<MakerV2SwapRecord, "kind" | "pairId" | "createResponse" | "feeAssetId">,
): boolean {
  return sdkClaimsFromFeeOutput() && claimFeeOutputSat(record) !== null;
}

/**
 * The maker reports the submarine settled, but on the last check the
 * chain still showed the lockup unspent: past the timeout that is a refund,
 * whatever the maker says.
 */
function settledButUnspent(record: MakerV2SwapRecord): boolean {
  return (
    settlesOnChain(record) &&
    !record.lockupClaimedAt &&
    Boolean(record.lockupUnspentSeenAt) &&
    record.status === "transaction.claimed"
  );
}

/**
 * A chain tip, as far as the timeout rule needs it: the height, and the chain
 * and network it was read on, so a swap is never judged against another
 * chain's heights. `chain` absent means Liquid, the only chain before on-chain
 * BTC. `height` is null when Esplora could not be reached.
 */
export interface MakerV2ChainTip {
  readonly chain?: SwapChain;
  readonly network: Network;
  readonly height: number | null;
}

/** @deprecated The tip carries its chain now; kept for existing callers. */
export type MakerV2LiquidTip = MakerV2ChainTip;

/** Whether `tip` was read on the chain and network `record` locks on. */
function tipMatches(record: MakerV2SwapRecord, tip: MakerV2ChainTip): boolean {
  return (tip.chain ?? "liquid") === recordChain(record) && recordNetwork(record) === tip.network;
}

export function isLbtcLockup(record: Pick<MakerV2SwapRecord, "pairId">): boolean {
  return record.pairId.split("/")[0] === "L-BTC";
}

/**
 * A lockup this wallet can refund on its own: L-BTC or on-chain BTC, which
 * pay their own fee. An L-USDT lockup needs a wallet-funded refund PSET.
 */
export function isSelfRefundableLockup(record: Pick<MakerV2SwapRecord, "pairId">): boolean {
  const from = record.pairId.split("/")[0];
  return from === "L-BTC" || from === "BTC";
}

/** The lockup's script-path refund height, from the stored create response. */
export function submarineTimeoutHeight(
  record: Pick<MakerV2SwapRecord, "createResponse">,
): number | undefined {
  const response = record.createResponse;
  // A chain swap's refundable side is its lockup details.
  const lockup = response?.lockupDetails as { timeoutBlockHeight?: unknown } | undefined;
  const height = Number(lockup?.timeoutBlockHeight ?? response?.timeoutBlockHeight);
  return Number.isSafeInteger(height) && height > 0 ? height : undefined;
}

/**
 * Whether the chain alone lets this wallet take a lockup back while the maker
 * still reports the swap live: the maker has not started paying (`status` is
 * in {@link SUBMARINE_UNPAID_LIVE_STATUSES}) and the tip has reached the
 * lockup's timeout block, from which the script-path refund is valid.
 */
export function canRefundOnTimeout(
  status: string | undefined,
  timeoutBlockHeight: number | undefined,
  tipHeight: number | null | undefined,
  liveStatuses: ReadonlySet<string> = SUBMARINE_UNPAID_LIVE_STATUSES,
): boolean {
  return (
    Boolean(status && liveStatuses.has(status)) &&
    timeoutBlockHeight !== undefined &&
    typeof tipHeight === "number" &&
    tipHeight >= timeoutBlockHeight
  );
}

/**
 * A funded swap that is past its timeout block while the maker still reports
 * it live — refundable by the script path, though the maker has not said so.
 */
function isSubmarineTimedOut(record: MakerV2SwapRecord, tip?: MakerV2ChainTip | null): boolean {
  if (!tip || !tipMatches(record, tip)) return false;
  if (!isRefundActive(record)) return false;
  if (isChain(record) && record.claimTxid) return false;
  if (!isSelfRefundableLockup(record) && !isAssetLockup(record)) return false;
  const timeout = submarineTimeoutHeight(record);
  if (settledButUnspent(record)) {
    return timeout !== undefined && typeof tip.height === "number" && tip.height >= timeout;
  }
  return canRefundOnTimeout(record.status, timeout, tip.height, unpaidLiveStatuses(record));
}

/**
 * Refundable now: the maker failed or expired the swap, or (given the tip)
 * the lockup's timeout has passed with the maker still not paying.
 */
export function isSubmarineRefundable(
  record: MakerV2SwapRecord,
  tip?: MakerV2ChainTip | null,
): boolean {
  if (isChainRefundAwaitingUser(record)) return true;
  return (
    isRefundActive(record) &&
    !record.refundTxid &&
    !(isChain(record) && record.claimTxid) &&
    (refundableStatuses(record).has(canonicalWireStatus(record.status)) ||
      isSubmarineTimedOut(record, tip))
  );
}

/**
 * How far above the invoice a lockup may sit before this wallet refuses it.
 *
 * The maker's identity submarine path ADDS its fees to the lockup
 * (`from = to + networkFee + floor(to * pct / 100)`), so some headroom over
 * the invoice is correct — a few hundred bps of service fee plus a network
 * fee measured in hundreds of sats. What is not correct is unbounded
 * headroom: the create response is the maker's word, and this is the only
 * party that holds the invoice and can contradict it. The percentage part is
 * {@link maxFeeBps}, which adds only a partner fee the pair declares.
 */
const MAX_LOCKUP_FLAT_SAT = 2_000;

/**
 * Absolute ceiling per swap, while the refund path is unproven.
 *
 * Refunds exist (maker-v2-settle.ts) but have not yet recovered a funded
 * lockup end to end, so the downside of any bug here is still bounded by what
 * one swap can carry. Matches the venue's "small amounts only" posture; raise
 * it once a funded refund has been exercised on signet.
 */
const MAX_LOCKUP_SAT = 1_000_000;

/** The most a lockup may be for an invoice of `invoiceAmount` sats. */
export function maxLockupFor(invoiceAmount: number, partnerFeeBps = 0): number {
  return Math.min(
    Math.floor(invoiceAmount * (1 + maxFeeBps(partnerFeeBps) / 10_000)) + MAX_LOCKUP_FLAT_SAT,
    MAX_LOCKUP_SAT,
  );
}

/**
 * Refuse a lockup the invoice does not justify.
 *
 * Called twice on purpose: once at create, so nothing fundable is ever
 * persisted, and again immediately before the send, because a record outlives
 * the popup session that made it and the amount is read back from storage.
 */
export function assertLockupWithinBound(
  expectedAmount: number,
  invoiceAmount: number,
  partnerFeeBps = 0,
): void {
  if (!Number.isSafeInteger(invoiceAmount) || invoiceAmount <= 0) {
    throw new Error("this invoice carries no amount, so the lockup cannot be bounded");
  }
  if (!Number.isSafeInteger(expectedAmount) || expectedAmount <= 0) {
    throw new Error("the maker quoted no usable lockup amount");
  }
  const ceiling = maxLockupFor(invoiceAmount, partnerFeeBps);
  if (expectedAmount > ceiling) {
    throw new Error(
      `the maker asks for ${expectedAmount} sat to settle a ${invoiceAmount} sat invoice, ` +
        `above the ${ceiling} sat this wallet will lock. Refusing.`,
    );
  }
}

/** The invoice's amount in sats, or a refusal this wallet can act on. */
function invoiceSats(invoice: string): number {
  let decoded: ReturnType<typeof decodeInvoice> | null;
  try {
    decoded = decodeInvoice(invoice);
  } catch {
    decoded = null;
  }
  if (!decoded) throw new Error("that does not look like a Lightning invoice");
  const sats = Number(decoded.satoshi ?? 0);
  if (!Number.isSafeInteger(sats) || sats <= 0) {
    throw new Error("this invoice has no amount — the lockup could not be bounded");
  }
  return sats;
}

/**
 * The payment hash of the swap's Lightning leg: the reverse swap's preimage
 * hash, or the hash of the invoice a submarine pays. History uses it to fold
 * that payment into the swap's own row.
 */
function lightningPaymentHash(
  record: Pick<MakerV2SwapRecord, "invoice" | "kind" | "preimageHash">,
): string | undefined {
  if (isReverse(record)) return record.preimageHash?.toLowerCase();
  if (!record.invoice) return undefined;
  try {
    return decodeInvoice(record.invoice)?.paymentHash?.toLowerCase() ?? undefined;
  } catch {
    return undefined;
  }
}

/** The display hint `fundingNotSeenAt` applies: still no lockup txid. */
function isFundingNotSeen(record: MakerV2SwapRecord): boolean {
  return Boolean(record.fundingNotSeenAt && record.fundingStartedAt && !record.fundedTxid);
}

function toQuote(record: MakerV2SwapRecord): MakerV2SwapQuote {
  return {
    id: record.id,
    pairId: record.pairId,
    chain: recordChain(record),
    expectedAmount: record.expectedAmount,
    assetId: record.assetId,
    invoiceAmount: record.invoiceAmount,
    funded: Boolean(record.fundedTxid || record.fundingStartedAt),
    paymentHash: lightningPaymentHash(record),
    fundingUnresolved: Boolean(record.fundingStartedAt && !record.fundedTxid),
    ...(isFundingNotSeen(record) ? { fundingNotSeen: true } : {}),
    ...(isChain(record) ? { receiveAmount: record.receiveAmount } : {}),
  };
}

/**
 * The funding caller names the swap it quoted by hash: a submarine swap by
 * the payment hash of the invoice it pays, a chain swap by the hash of the
 * claim preimage this wallet generated for it. A swap under any other hash is
 * not the one it reviewed and must not be funded.
 */
export function assertMakerV2SwapPaysInvoice(
  record: Pick<MakerV2SwapRecord, "id" | "invoice" | "kind" | "preimageHash">,
  paymentHash: string,
): void {
  // Only a submarine or chain swap is funded with an on-chain lockup this
  // wallet pays. A reverse swap's "payment hash" is the maker's preimage
  // hash, which the swap list exposes: it can never pin a lockup.
  if (isReverse(record)) {
    throw new Error(`Swap ${record.id} is a reverse swap; it is paid over Lightning, not funded.`);
  }
  if (isChain(record)) {
    // Wallet-made (newReversePreimage), never shown in the swap list: only
    // the caller that created the swap holds it.
    const claimHash = record.preimageHash?.toLowerCase();
    if (!claimHash || claimHash !== paymentHash.toLowerCase()) {
      throw new Error(
        `Swap ${record.id} claims with a different preimage than the one quoted. Not funding it.`,
      );
    }
    return;
  }
  const expected = lightningPaymentHash(record);
  if (!expected || expected !== paymentHash.toLowerCase()) {
    throw new Error(
      `Swap ${record.id} pays a different invoice than the one quoted. Not funding it.`,
    );
  }
}

export async function loadMakerV2Swaps(): Promise<Record<string, MakerV2SwapRecord>> {
  return loadSwaps();
}

// ── Storage ────────────────────────────────────────────────────────────────
//
// Every swap lives in one chrome.storage value, the key counter and the
// preimage nonces in two more. chrome.storage has no compare-and-swap, and a
// read returns an independent snapshot, so two read-modify-writes that
// interleave each write back their own snapshot and the later one silently
// drops what the earlier one changed: a claim's txid and bytes, a funding
// txid, a whole record created meanwhile.
//
// So every mutation of those values runs as one turn of a single queue and
// re-reads inside its turn. The queue is in memory: it serializes the one
// service worker that owns this state (the popup reaches it only through
// messages). A worker evicted mid-turn leaves what its last single `set`
// wrote, which is always a whole map.
//
// Lock ordering: a turn awaits storage and nothing else — no network, no
// other lock — so it cannot deadlock. The per-swap settlement lock in
// maker-v2-settle.ts is always the outer one: settlement awaits the network
// outside any turn, then enqueues short turns to record what happened.

/** Run `work` as the next storage turn. `work` must await only storage. */
const inStorageTurn = createSerialQueue();

/**
 * Apply `mutate` to the swap map as it is now and write it back, as one turn.
 * `mutate` is synchronous by type, so it cannot await the network or another
 * turn while the queue waits on it. Nothing is written if it throws.
 */
function mutateSwaps<T>(mutate: (swaps: Record<string, MakerV2SwapRecord>) => T): Promise<T> {
  return inStorageTurn(async () => {
    const swaps = await loadSwaps();
    const result = mutate(swaps);
    await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_SWAPS]: swaps });
    return result;
  });
}

/** Merge `patch` into a stored record, as one storage turn. */
export async function updateMakerV2Swap(
  id: string,
  patch: Partial<MakerV2SwapRecord>,
): Promise<MakerV2SwapRecord> {
  return mutateSwaps((swaps) => {
    const current = swaps[id];
    if (!current) throw new Error(`unknown swap ${id}`);
    const next = { ...current, ...patch } as MakerV2SwapRecord;
    swaps[id] = next;
    return next;
  });
}

async function loadSwaps(): Promise<Record<string, MakerV2SwapRecord>> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.MAKER_V2_SWAPS]);
  const value = stored[STORAGE_KEYS.MAKER_V2_SWAPS];
  return value && typeof value === "object" ? (value as Record<string, MakerV2SwapRecord>) : {};
}

/**
 * Store a freshly created swap. An id already on file is refused, never
 * replaced: a maker that hands back a colliding id would otherwise wipe the
 * refund or claim state of the swap that owns it.
 */
async function putSwap(record: MakerV2SwapRecord): Promise<void> {
  await mutateSwaps((swaps) => {
    if (Object.hasOwn(swaps, record.id)) {
      throw new Error(
        `the maker returned swap id ${record.id}, which this wallet already holds; ` +
          "refusing to overwrite it",
      );
    }
    swaps[record.id] = record;
  });
}

export async function getMakerV2SwapRecord(id: string): Promise<MakerV2SwapRecord | null> {
  const swaps = await loadSwaps();
  return swaps[id] ?? null;
}

/** The stored key counter, or undefined when there is none worth trusting. */
async function readKeyCounter(): Promise<number | undefined> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]);
  const raw = stored[STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX];
  if (raw === undefined || raw === null) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * The next unused BIP85 swap-key index.
 *
 * Persisted rather than derived from the swap list, because a record can be
 * cleared while its swap is still refundable — reusing that index would derive
 * the same refund key for two swaps.
 *
 * A missing counter means a fresh install, a reinstall or wiped storage, and
 * there the local answer "0" is exactly the dangerous one: the seed may have
 * swaps behind it. So the first allocation asks the maker for the highest
 * index it has seen for this seed's xpub, and refuses to allocate if it cannot
 * find out.
 *
 * The allocation itself is one storage turn: it re-reads the counter (a
 * concurrent allocation may have moved it), takes the max of the counter, the
 * maker's answer and every stored record's index, and persists the counter
 * past the result before returning it — so two simultaneous creates never get
 * one index, and an eviction right after burns the index instead of handing
 * it out again. The maker is asked outside the turn; a turn never waits on
 * the network.
 *
 * What this cannot do is know about indices the maker hides after storage
 * loss. An understated answer then reuses a swap KEY. That costs privacy (two
 * HTLCs share a public key) and makes restore ambiguous, but no funds: every
 * HTLC still commits to its own hashlock and timeout, MuSig2 nonces are fresh
 * per session, and — the part that would cost funds — a reverse swap's
 * preimage no longer depends on the index (see "Reverse-swap preimages").
 */
async function nextKeyIndex(active: SwapClient, master: SwapMasterKey): Promise<number> {
  let makerFloor = 0;
  if ((await readKeyCounter()) === undefined) {
    try {
      makerFloor = assertMakerKeyIndex(
        (await highestRestoredIndex(active, master.masterXpub())) + 1,
        highestLocalIndex(await loadSwaps()) + 1,
      );
    } catch (err) {
      throw new Error(
        "Could not ask the maker which swap keys this wallet has already used " +
          `(${(err as Error)?.message ?? String(err)}). Refusing to pick a key that may ` +
          "already be taken — try again, or run Recover swaps first.",
        { cause: err },
      );
    }
  }
  return inStorageTurn(async () => {
    const counter = (await readKeyCounter()) ?? 0;
    const index = Math.max(counter, makerFloor, highestLocalIndex(await loadSwaps()) + 1);
    if (index > MAX_SWAP_KEY_INDEX) {
      throw new Error("This wallet has run out of swap keys; no new swap can be created");
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: index + 1 });
    return index;
  });
}

/** Swap keys are non-hardened BIP32 children, so an index fits in 31 bits. */
const MAX_SWAP_KEY_INDEX = 2 ** 31 - 1;

/**
 * How far past what this wallet knows the maker may move the key counter.
 * Far more swaps than one seed will make, and small enough that a maker
 * cannot burn the key space by answering with a huge index.
 */
const MAX_MAKER_KEY_INDEX_GAP = 100_000;

/**
 * Check a key index the maker reported against what this wallet knows.
 * `localFloor` is the next index the wallet would pick on its own.
 */
function assertMakerKeyIndex(index: number, localFloor: number): number {
  if (index > MAX_SWAP_KEY_INDEX || index - Math.max(localFloor, 0) > MAX_MAKER_KEY_INDEX_GAP) {
    throw new Error(
      `the maker reports swap key index ${index}, too far past this wallet's ` +
        `${Math.max(localFloor, 0)}; refusing to skip that many keys`,
    );
  }
  return index;
}

/** Highest key index any record in `swaps` uses, or -1. */
function highestLocalIndex(swaps: Record<string, MakerV2SwapRecord>): number {
  return Object.values(swaps).reduce(
    (max, record) =>
      Math.max(max, Number(record.refundKeyIndex) || 0, Number(record.claimKeyIndex) || 0),
    -1,
  );
}

/**
 * The path the maker derives `/{index}` under, relative to the xpub sent.
 * `masterXpub()` is already the swap account key and swap keys are its
 * direct children (`m/{index}`), so the relative path is `m`. Omitting it
 * makes the maker apply its own default (`m/44/0/0/0`) and find nothing.
 */
const RESTORE_DERIVATION_PATH = "m";

async function highestRestoredIndex(active: SwapClient, xpub: string): Promise<number> {
  const response = (await active.swapRestoreIndex(xpub, RESTORE_DERIVATION_PATH)) as {
    index?: unknown;
  };
  const index = Number(response?.index ?? -1);
  if (!Number.isSafeInteger(index) || index < -1) {
    throw new Error("the maker answered swap/restore/index with no usable index");
  }
  return index;
}

/**
 * Raise the stored counter past `highestSeen` and past every stored record,
 * as one storage turn; never lowers it. Reading the records inside the turn
 * means a swap created while recovery was talking to the maker still counts.
 */
async function raiseNextKeyIndexPast(highestSeen: number): Promise<number> {
  return inStorageTurn(async () => {
    const floor = Math.max(highestSeen, highestLocalIndex(await loadSwaps())) + 1;
    const next = Math.max((await readKeyCounter()) ?? 0, floor);
    await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: next });
    return next;
  });
}

// ── Reverse-swap preimages ─────────────────────────────────────────────────
//
// Whoever knows a reverse swap's preimage can settle the hold invoice the user
// paid. Two swaps sharing a preimage means the claim that reveals it for one
// hands the maker the other payment as well, before that lockup is claimed.
//
// The preimage used to be `derivePreimage(index)`: unique only while the index
// was, and the index rests on a local counter a reinstall loses plus the
// maker's answer to swap/restore/index — a maker that understates it after a
// reinstall would be handed a preimage it had already seen. New swaps instead
// draw it from fresh randomness, bound to the seed:
//
//   seedKey  = HMAC-SHA256("kaleidoswap/maker-v2/reverse-preimage/v1", bip39 seed)
//   preimage = HMAC-SHA256(seedKey, nonce),  nonce = 32 random bytes
//
// Uniqueness is the nonce's 256 bits, independent of the index, the counter
// and the maker. The nonce is persisted — in an append-only map keyed by the
// preimage hash, and later on the record — BEFORE the maker is asked to create
// the swap, so no swap ever exists whose preimage this wallet cannot
// re-derive while its storage lasts. Only the nonce is stored; without the
// seed it reveals nothing. Records without a nonce keep the index-derived
// preimage they were made with.
//
// After losing local storage, the nonce is gone and with it the preimage.
// That is safe exactly when the preimage was never revealed, and the claim
// path guarantees it is revealed only by broadcasting a claim whose bytes
// were persisted first (maker-v2-settle.ts):
//
// - lost before a claim was built: nothing revealed. The hold invoice cannot
//   settle, so the payer's HTLC is returned and the maker takes its lockup
//   back after the timeout. The swap fails; no funds are lost.
// - lost after the claim reached the network: the claim pays a wallet
//   address and confirms on its own; the funds show up on the next sync.
// - the residual window: the claim reached a mempool (so the maker can read
//   the preimage and settle) but never confirms — dropped or evicted — and
//   storage is lost before a rebroadcast lands. Then nothing can rebuild the
//   claim, and the maker takes the lockup at the timeout. A Liquid claim pays
//   the relay fee floor plus margin (Liquid's mempool is rarely under
//   pressure); an on-chain BTC claim pays Esplora's next-blocks estimate. The
//   watcher rebroadcasts either every minute until the chain shows it
//   confirmed, so the window is a dropped transaction AND a wiped profile
//   inside one swap's timeout.

const PREIMAGE_KEY_LABEL = utf8ToBytes("kaleidoswap/maker-v2/reverse-preimage/v1");

export interface ReversePreimage {
  readonly preimage: string;
  readonly sha256: string;
}

interface PreimageNonceEntry {
  readonly nonce: string;
  readonly keyIndex: number;
  readonly createdAt: number;
}

/** The seed-bound key reverse preimages are derived under. */
export async function reversePreimageKey(mnemonic: string): Promise<Uint8Array> {
  return hmac(sha256, PREIMAGE_KEY_LABEL, await mnemonicToSeed(mnemonic));
}

/** The preimage for `nonceHex` (32 bytes) under `key`. */
export function preimageFromNonce(key: Uint8Array, nonceHex: string): ReversePreimage {
  const nonce = hexToBytes(nonceHex);
  if (nonce.length !== 32) throw new Error("a reverse-swap preimage nonce must be 32 bytes");
  const preimage = hmac(sha256, key, nonce);
  return { preimage: bytesToHex(preimage), sha256: bytesToHex(sha256(preimage)) };
}

/** The preimage a stored reverse swap was created with. */
export async function reversePreimageFor(
  record: Pick<MakerV2SwapRecord, "preimageNonce" | "refundKeyIndex">,
  mnemonic: string,
  master: SwapMasterKey,
): Promise<ReversePreimage> {
  if (record.preimageNonce) {
    return preimageFromNonce(await reversePreimageKey(mnemonic), record.preimageNonce);
  }
  const legacy = master.derivePreimage(BigInt(record.refundKeyIndex));
  return { preimage: legacy.preimage, sha256: legacy.sha256 };
}

async function loadPreimageNonces(): Promise<Record<string, PreimageNonceEntry>> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.MAKER_V2_REVERSE_NONCES]);
  const value = stored[STORAGE_KEYS.MAKER_V2_REVERSE_NONCES];
  return value && typeof value === "object" ? (value as Record<string, PreimageNonceEntry>) : {};
}

/**
 * A fresh preimage for a new reverse swap, its nonce persisted before this
 * returns — i.e. before the maker hears of the hash.
 */
async function newReversePreimage(
  mnemonic: string,
  keyIndex: number,
): Promise<ReversePreimage & { readonly nonce: string }> {
  const nonce = bytesToHex(randomBytes(32));
  const derived = preimageFromNonce(await reversePreimageKey(mnemonic), nonce);
  await inStorageTurn(async () => {
    const nonces = await loadPreimageNonces();
    // 2^-256 — but the check is free, and reuse is the one outcome that costs.
    if (nonces[derived.sha256]) throw new Error("preimage collision; refusing to reuse it");
    nonces[derived.sha256] = { nonce, keyIndex, createdAt: Date.now() };
    await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_REVERSE_NONCES]: nonces });
  });
  return { ...derived, nonce };
}

export interface MakerV2RecoveryReport {
  /** The counter after recovery: the index the next swap will use. */
  readonly nextKeyIndex: number;
  /** Swaps the maker knows for this seed. */
  readonly found: number;
  /** Ids added or repaired with missing refund data. */
  readonly recovered: readonly string[];
  /** Recovered swaps with a lockup the maker failed — refundable from the list. */
  readonly refundable: readonly string[];
}

interface RestoredDetails {
  tree?: unknown;
  amount?: unknown;
  keyIndex?: unknown;
  transaction?: { id?: unknown } | null;
  lockupAddress?: unknown;
  serverPublicKey?: unknown;
  timeoutBlockHeight?: unknown;
  blindingKey?: unknown;
}

interface RestoredSwap {
  id?: unknown;
  type?: unknown;
  status?: unknown;
  createdAt?: unknown;
  from?: unknown;
  to?: unknown;
  invoice?: unknown;
  refundDetails?: RestoredDetails | null;
  claimDetails?: RestoredDetails | null;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    return numberFrom(value, "restore field");
  } catch {
    return undefined;
  }
}

/**
 * A submarine create response rebuilt from swap/restore's refund details —
 * the shape `SwapScript.fromSubmarine` parses. The SDK has no constructor
 * from restore details, so the fields are mapped by hand: the maker's
 * `serverPublicKey` is the HTLC's claim key, and `bip21`/`acceptZeroConf` are
 * required by the type but unused by script reconstruction.
 */
function submarineResponseFromRestore(
  id: string,
  details: RestoredDetails,
): Record<string, unknown> {
  return storableCreateResponse({
    id,
    address: details.lockupAddress,
    bip21: "",
    acceptZeroConf: false,
    claimPublicKey: details.serverPublicKey,
    expectedAmount: optionalNumber(details.amount) ?? 0,
    swapTree: details.tree,
    timeoutBlockHeight: optionalNumber(details.timeoutBlockHeight),
    ...(typeof details.blindingKey === "string" ? { blindingKey: details.blindingKey } : {}),
  });
}

function restoredSubmarineRecord(swap: RestoredSwap, network: Network): MakerV2SwapRecord | null {
  const details = swap.refundDetails;
  const id = typeof swap.id === "string" ? swap.id : "";
  const keyIndex = optionalNumber(details?.keyIndex);
  if (!id || !details || keyIndex === undefined) return null;
  const invoice = typeof swap.invoice === "string" ? swap.invoice : "";
  let invoiceAmount: number;
  try {
    invoiceAmount = invoice ? invoiceSats(invoice) : 0;
  } catch {
    // Display only; a restored record is never funded again.
    invoiceAmount = 0;
  }
  const createdAtSeconds = optionalNumber(swap.createdAt);
  const lockupTxid =
    typeof details.transaction?.id === "string" ? details.transaction.id : undefined;
  return {
    id,
    pairId: `${String(swap.from ?? "")}/${String(swap.to ?? "")}`,
    address: String(details.lockupAddress ?? ""),
    expectedAmount: optionalNumber(details.amount) ?? 0,
    refundKeyIndex: keyIndex,
    network,
    invoice,
    invoiceAmount,
    createdAt: createdAtSeconds ? createdAtSeconds * 1000 : Date.now(),
    // The maker saw a lockup: that is what makes the record refundable.
    fundedTxid: lockupTxid,
    status: typeof swap.status === "string" ? swap.status : undefined,
    createResponse: submarineResponseFromRestore(id, details),
    restored: true,
  };
}

/**
 * A reverse create response rebuilt from swap/restore's claim details, the
 * shape `SwapScript.fromReverse` parses. Hand-mapped for the same reason as
 * the submarine one: the maker's `serverPublicKey` is the HTLC's refund key.
 */
function reverseResponseFromRestore(
  id: string,
  invoice: string,
  details: RestoredDetails,
): Record<string, unknown> {
  return storableCreateResponse({
    id,
    ...(invoice ? { invoice } : {}),
    swapTree: details.tree,
    lockupAddress: details.lockupAddress,
    refundPublicKey: details.serverPublicKey,
    timeoutBlockHeight: optionalNumber(details.timeoutBlockHeight),
    onchainAmount: optionalNumber(details.amount) ?? 0,
    ...(typeof details.blindingKey === "string" ? { blindingKey: details.blindingKey } : {}),
  });
}

/**
 * A reverse swap is only recovered when this wallet can re-derive its
 * preimage: from a nonce still in the nonce map (swaps with random
 * preimages), or from the seed at the restored index (swaps from before
 * them). One whose preimage cannot be re-derived could not be claimed from
 * here anyway.
 */
function restoredReverseRecord(
  swap: RestoredSwap,
  network: Network,
  master: SwapMasterKey,
  nonces: Record<string, PreimageNonceEntry>,
  nonceKey: Uint8Array | null,
): MakerV2SwapRecord | null {
  const details = swap.claimDetails;
  const id = typeof swap.id === "string" ? swap.id : "";
  const keyIndex = optionalNumber(details?.keyIndex);
  if (!id || !details || keyIndex === undefined) return null;
  const rawHash = (details as { preimageHash?: unknown }).preimageHash;
  if (typeof rawHash !== "string") return null;
  const preimageHash = rawHash.toLowerCase();
  const entry = nonces[preimageHash];
  let preimageNonce: string | undefined;
  if (entry && nonceKey && preimageFromNonce(nonceKey, entry.nonce).sha256 === preimageHash) {
    preimageNonce = entry.nonce;
  } else if (master.derivePreimage(BigInt(keyIndex)).sha256 !== preimageHash) {
    return null;
  }
  const invoice = typeof swap.invoice === "string" ? swap.invoice : "";
  const createdAtSeconds = optionalNumber(swap.createdAt);
  return {
    kind: "reverse",
    id,
    pairId: `${String(swap.from ?? "")}/${String(swap.to ?? "")}`,
    address: String(details.lockupAddress ?? ""),
    expectedAmount: optionalNumber(details.amount) ?? 0,
    refundKeyIndex: keyIndex,
    preimageHash,
    ...(preimageNonce ? { preimageNonce } : {}),
    network,
    invoice,
    invoiceAmount: 0,
    createdAt: createdAtSeconds ? createdAtSeconds * 1000 : Date.now(),
    status: typeof swap.status === "string" ? swap.status : undefined,
    createResponse: reverseResponseFromRestore(id, invoice, details),
    restored: true,
  };
}

/** A chain swap's side from swap/restore details, the shape `SwapScript.fromChain` parses. */
function chainSideFromRestore(details: RestoredDetails): Record<string, unknown> {
  return {
    swapTree: details.tree,
    lockupAddress: details.lockupAddress,
    serverPublicKey: details.serverPublicKey,
    timeoutBlockHeight: optionalNumber(details.timeoutBlockHeight),
    amount: optionalNumber(details.amount) ?? 0,
    ...(typeof details.blindingKey === "string" ? { blindingKey: details.blindingKey } : {}),
  };
}

/**
 * A restored chain swap is a refund record: the Bitcoin lockup it names can be
 * taken back from the list, but its claim stays off — the terms the maker
 * advertised were never checked by this wallet.
 */
function restoredChainRecord(swap: RestoredSwap, network: Network): MakerV2SwapRecord | null {
  const refund = swap.refundDetails;
  const claim = swap.claimDetails;
  const id = typeof swap.id === "string" ? swap.id : "";
  const refundIndex = optionalNumber(refund?.keyIndex);
  const claimIndex = optionalNumber(claim?.keyIndex);
  if (!id || !refund || !claim || refundIndex === undefined || claimIndex === undefined)
    return null;
  const createdAtSeconds = optionalNumber(swap.createdAt);
  const hash = (claim as { preimageHash?: unknown }).preimageHash;
  return {
    kind: "chain",
    id,
    pairId: `${String(swap.from ?? "")}/${String(swap.to ?? "")}`,
    address: String(refund.lockupAddress ?? ""),
    expectedAmount: optionalNumber(refund.amount) ?? 0,
    receiveAmount: optionalNumber(claim.amount),
    ...(swap.from === "L-USDT" && L_USDT_ASSETS[network]
      ? { assetId: L_USDT_ASSETS[network] }
      : {}),
    refundKeyIndex: refundIndex,
    claimKeyIndex: claimIndex,
    ...(typeof hash === "string" ? { preimageHash: hash.toLowerCase() } : {}),
    network,
    invoice: "",
    invoiceAmount: optionalNumber(refund.amount) ?? 0,
    createdAt: createdAtSeconds ? createdAtSeconds * 1000 : Date.now(),
    fundedTxid: typeof refund.transaction?.id === "string" ? refund.transaction.id : undefined,
    status: typeof swap.status === "string" ? swap.status : undefined,
    createResponse: storableCreateResponse({
      id,
      lockupDetails: chainSideFromRestore(refund),
      claimDetails: chainSideFromRestore(claim),
    }),
    restored: true,
  };
}

/**
 * Rebuild local state from the maker after a reinstall.
 *
 * Asks the maker for every swap it has matched to this seed's swap xpub
 * (`swap/restore`) and the highest key index it has seen
 * (`swap/restore/index`), then:
 *
 * - raises `makerV2NextKeyIndex` past both and past every local record, so no
 *   key or preimage index is ever handed out twice;
 * - adds a record for each submarine swap with no local copy, carrying a
 *   script rebuilt from the restore details, so a lockup the maker failed can
 *   be refunded from the swap list like any other;
 * - does the same for each reverse swap whose preimage this wallet can
 *   re-derive, so a lockup the maker made is still claimed.
 *
 * The maker is asked first, outside any storage turn; its answers are merged
 * in one turn against the map as it is then, so a record created or patched
 * while recovery waited on the network is never replaced by recovery's view.
 * The counter is raised in its own turn and only ever goes up, so a stale or
 * understated answer cannot lower it — and could not cause preimage reuse if
 * it did, since preimages no longer come from the index.
 *
 * Existing records keep their local fields. Legacy submarine records missing
 * a create response receive only that response, after matching their stored
 * network, key index, address, pair and amount to the restore details. Restore
 * authenticates with the xpub alone, which exposes this seed's swap public keys to the maker — the same maker that already holds
 * each of them from create.
 */
export async function recoverMakerV2Swaps(mnemonic: string): Promise<MakerV2RecoveryReport> {
  const active = await getMakerV2Client(mnemonic);
  const network = await resolveMakerV2Network();
  // A restored on-chain BTC swap belongs to the Bitcoin account's network. An
  // account on a network no maker serves has no swaps of its own to recover;
  // falling back to the Liquid network keeps the record (and its refund) rather
  // than dropping it.
  const bitcoinNetwork = await resolveMakerV2Network("bitcoin").catch(() => network);
  const networkFor = (swap: RestoredSwap): Network => {
    const settles = swap.type === "reverse" ? swap.to : swap.from;
    return chainOfAsset(String(settles ?? "")) === "bitcoin" ? bitcoinNetwork : network;
  };
  const master = SwapMasterKey.fromWalletMnemonic(mnemonic, network);
  const xpub = master.masterXpub();
  const [highest, restoredRaw] = await Promise.all([
    highestRestoredIndex(active, xpub),
    active.swapRestore(xpub, RESTORE_DERIVATION_PATH) as Promise<unknown>,
  ]);
  const restored = Array.isArray(restoredRaw) ? (restoredRaw as RestoredSwap[]) : [];

  const nonces = await loadPreimageNonces();
  const nonceKey =
    Object.keys(nonces).length > 0 && restored.some((swap) => swap.type === "reverse")
      ? await reversePreimageKey(mnemonic)
      : null;
  const candidates = new Map<string, MakerV2SwapRecord>();
  let highestSeen = highest;
  for (const swap of restored) {
    for (const details of [swap.refundDetails, swap.claimDetails]) {
      const index = optionalNumber(details?.keyIndex);
      if (index !== undefined) highestSeen = Math.max(highestSeen, index);
    }
    const record =
      swap.type === "submarine"
        ? restoredSubmarineRecord(swap, networkFor(swap))
        : swap.type === "reverse"
          ? restoredReverseRecord(swap, networkFor(swap), master, nonces, nonceKey)
          : swap.type === "chain"
            ? restoredChainRecord(swap, networkFor(swap))
            : null;
    if (record && !candidates.has(record.id)) candidates.set(record.id, record);
  }
  // Checked before anything is merged: a restored record's index feeds the
  // counter as surely as the maker's own answer does.
  assertMakerKeyIndex(
    highestSeen + 1,
    Math.max((await readKeyCounter()) ?? 0, highestLocalIndex(await loadSwaps()) + 1),
  );
  const recovered = await mutateSwaps((swaps) => {
    const added: string[] = [];
    for (const record of candidates.values()) {
      const local = swaps[record.id];
      if (local) {
        // Upgrade legacy submarine records without replacing credentials,
        // funding/settlement state, or terms already accepted by this wallet.
        if (
          local.createResponse ||
          isReverse(local) ||
          isReverse(record) ||
          isChain(local) ||
          isChain(record) ||
          recordNetwork(local) !== recordNetwork(record) ||
          local.refundKeyIndex !== record.refundKeyIndex ||
          local.address !== record.address ||
          local.pairId !== record.pairId ||
          local.expectedAmount !== record.expectedAmount
        )
          continue;
        swaps[record.id] = { ...local, createResponse: record.createResponse };
      } else {
        swaps[record.id] = record;
      }
      added.push(record.id);
    }
    return added;
  });
  const nextKeyIndex = await raiseNextKeyIndexPast(highestSeen);
  const merged = await loadSwaps();
  const refundable = recovered.filter((id) => {
    const record = merged[id];
    return record !== undefined && isSubmarineRefundable(record);
  });
  makerV2Log.info("swap recovery", {
    found: restored.length,
    recovered: recovered.length,
    refundable: refundable.length,
    nextKeyIndex,
  });
  return { nextKeyIndex, found: restored.length, recovered, refundable };
}

function numberFrom(value: unknown, field: string): number {
  // The wasm boundary hands back i64/u64 as BigInt so amounts keep their
  // precision, and anything that has been through a JSON round trip arrives as
  // a decimal string (plain JSON.stringify throws on BigInt). Every satoshi
  // value in play is far inside Number's safe range, so narrow once, here,
  // rather than at each use.
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  throw new Error(`the maker's create response has no usable ${field}`);
}

/**
 * The submarine routes this wallet funds and refunds itself: on-chain BTC or
 * L-BTC in, Lightning out. Both lockups pay their own refund fee. Anything
 * else (an L-USDT lockup, say) is refused before the maker is asked.
 */
const SUBMARINE_ROUTES: ReadonlySet<string> = new Set([
  "BTC/BTC",
  "L-BTC/BTC",
  // Asset lockups: USDT on RGB (refunded through the RGB-L1 wallet's HTLC
  // spend) and L-USDT (refunded through a wallet-funded PSET). Both gated on
  // the wallet engine at the route layer before the maker is asked.
  "USDT-RGB/BTC",
  "L-USDT/BTC",
]);

/**
 * Create a submarine swap: this wallet locks `pairId`'s from-asset, the maker
 * pays `invoice`.
 *
 * Returns what the popup may see. The lockup address and the swap credential
 * stay here — a popup that could name the address could redirect the funds,
 * which is the same reason the Arkade corridor funds by quote id.
 */
export async function createMakerV2SubmarineSwap(
  mnemonic: string,
  request: { from: string; to: string; invoice: string; destinationAccount?: string },
): Promise<MakerV2SwapQuote> {
  if (!SUBMARINE_ROUTES.has(`${request.from}/${request.to}`)) {
    throw new Error(`${request.from} → ${request.to} is not a submarine route this wallet funds`);
  }
  const invoice = request.invoice.trim();
  if (!invoice) throw new Error("A BOLT11 invoice is required");
  // Decoded before the maker is asked for anything: an invoice this wallet
  // cannot read is one whose lockup it could not bound afterwards.
  const invoiceAmount = invoiceSats(invoice);

  const active = await getMakerV2Client(mnemonic);
  const network = await resolveMakerV2Network(chainOfAsset(request.from) ?? "liquid");
  assertReverseInvoiceNetwork(invoice, network);
  const asset = isAssetSubmarineFrom(request.from) ? request.from : null;
  // An asset lockup is priced from the live pair, checked here before a key
  // index is spent: the pair hash goes back on create, so the maker refuses
  // if its rate card moved between this read and the create.
  const assetPair = asset ? await assetSubmarinePair(active, asset) : null;
  const partnerFeeBps = assetPair
    ? (assetPair.partnerFeeBps ?? 0)
    : await declaredPartnerFeeBps(() => active.submarinePairs(), request.from, request.to);
  const rgbContract = asset === "USDT-RGB" ? USDT_RGB_CONTRACTS[network] : undefined;
  if (asset === "USDT-RGB" && !rgbContract) {
    throw new Error(`USDT-RGB → Lightning is not offered on ${network} yet`);
  }
  if (asset === "L-USDT" && !L_USDT_ASSETS[network]) {
    throw new Error(`L-USDT → Lightning is not offered on ${network} yet`);
  }
  if (assetPair) {
    const units = expectedAssetLockupUnits(invoiceAmount, assetPair);
    if (units < assetPair.minimal || units > assetPair.maximal) {
      throw new Error(
        `${request.from} → Lightning takes ${assetPair.minimal}–${assetPair.maximal} units; ` +
          `this invoice needs about ${units}.`,
      );
    }
  }
  if (asset === "USDT-RGB") await assertMakerTakesRgbLockHandOver();
  const master = SwapMasterKey.fromWalletMnemonic(mnemonic, network);
  const index = await nextKeyIndex(active, master);
  const refund = master.deriveSwapKey(BigInt(index));

  // `from`/`to` rather than `pairId`: the SDK rejects a request without them
  // ("missing field `from`"), and the maker resolves the symbols through its
  // own SDK route table — `L-BTC` + `BTC` is what selects the internal
  // `L-BTC/BTC@LN` pair, `BTC` + `BTC` the on-chain `BTC/BTC` one. Passing
  // `pairId` is an operator escape hatch that never reaches the wire from here.
  const created = (await active.createSubmarineSwap(
    network,
    {
      from: request.from,
      to: request.to,
      invoice,
      refundPublicKey: refund.publicKey,
      ...(assetPair?.hash ? { pairHash: assetPair.hash } : {}),
    },
    rgbContract,
    rgbContract ? BigInt(RGB_SUBMARINE_MAX_HTLC_SAT) : undefined,
    // Off mainnet the SDK knows no canonical L-USDT; it needs the deployment's.
    asset === "L-USDT" ? L_USDT_ASSETS[network] : undefined,
  )) as Record<string, unknown>;

  const id = String(created.id ?? "");
  const address = String(created.address ?? "");
  if (!id || !address) {
    throw new Error("the maker's create response carried no swap id or lockup address");
  }
  // The maker's word on what to lock, checked against the one thing this
  // wallet knows independently: the invoice it wants paid. Before `putSwap`,
  // so a refused quote leaves nothing fundable behind.
  const expectedAmount = numberFrom(created.expectedAmount, "expectedAmount");
  let assetFields: Partial<MakerV2SwapRecord> = {};
  if (asset && assetPair) {
    assertAssetLockupWithinBound({
      expectedUnits: expectedAmount,
      invoiceSat: invoiceAmount,
      satPerUnit: assetPair.rate,
      ticker: request.from,
      partnerFeeBps,
    });
    if (asset === "USDT-RGB") {
      const lock = rgbSubmarineLockFromCreate({
        created,
        contractId: rgbContract!,
        expectedAmount,
      });
      assetFields = { rgbLock: lock, assetId: lock.assetId };
    } else {
      const { assetId, feeAssetId } = assertLiquidUsdtCreate({ created, network });
      assetFields = { assetId, feeAssetId };
    }
    assetFields = {
      ...assetFields,
      assetRate: assetPair.rate,
      makerPairId:
        assetPair.pairId ??
        (asset === "USDT-RGB"
          ? MAKER_PAIR_IDS.usdtRgbToLightning
          : MAKER_PAIR_IDS.liquidUsdtToLightning),
    };
  } else {
    assertLockupWithinBound(expectedAmount, invoiceAmount, partnerFeeBps);
  }

  const record: MakerV2SwapRecord = {
    destinationAccount: request.destinationAccount,
    createResponse: storableCreateResponse(created),
    id,
    pairId: `${request.from}/${request.to}`,
    address,
    expectedAmount,
    invoiceAmount,
    assetId: typeof created.assetId === "string" ? created.assetId : undefined,
    ...assetFields,
    ...(partnerFeeBps > 0 ? { partnerFeeBps } : {}),
    swapAuth: typeof created.swapAuth === "string" ? created.swapAuth : undefined,
    refundKeyIndex: index,
    network,
    invoice,
    createdAt: Date.now(),
  };
  await putSwap(record);
  makerV2Log.info("submarine swap created", {
    id: record.id,
    pairId: record.pairId,
    network,
    expectedAmount: record.expectedAmount,
    // The identifier, never the key.
    apiKeyId: active.apiKeyId,
  });
  return toQuote(record);
}

// ── Reverse swaps (Lightning in, on-chain BTC or L-BTC out) ────────────────

/** What the popup sees of a reverse swap: the invoice to pay and the terms. */
export interface MakerV2ReverseQuote {
  readonly id: string;
  readonly invoice: string;
  /** Sats the invoice charges. */
  readonly invoiceAmount: number;
  /** Sats the maker locks on chain; the claim receives this less its fee. */
  readonly onchainAmount: number;
  /** The chain the claim pays on. */
  readonly chain: SwapChain;
  /** What the claim pays: `onchainAmount` is in this asset's smallest unit. */
  readonly asset: ReverseSwapTarget;
}

/** What a reverse swap can pay out as: on-chain BTC, L-BTC, USDT on RGB or L-USDT. */
export type ReverseSwapTarget = "BTC" | "L-BTC" | "USDT-RGB" | "L-USDT";

/**
 * The USDT contract this wallet accepts on each network. Pinned here, never
 * taken from the maker: the SDK refuses a lock of any other contract.
 */
export const USDT_RGB_CONTRACTS: Readonly<Partial<Record<Network, string>>> = {
  signet: MAKER_RGB_USDT_CONTRACT_ID,
};

/** The schema a USDT-RGB lock of `assetId` is checked against; older swaps locked a NIA USDT. */
export function rgbLockSchema(assetId: string): MakerRgbUsdtSchema {
  return assetId === MAKER_RGB_USDT_CONTRACT_ID ? MAKER_RGB_USDT_SCHEMA : "Nia";
}

export function isRgbReverse(record: Pick<MakerV2SwapRecord, "kind" | "pairId">): boolean {
  return record.kind === "reverse" && record.pairId.split("/")[1] === "USDT-RGB";
}

/**
 * Check the RGB lock of a USDT-RGB reverse create response and narrow it.
 *
 * The amount is in contract units, so the sat bounds of {@link assertReverseTerms}
 * do not apply; it is held against the rate and fees the maker advertises for
 * the pair instead, with the same headroom.
 */
export function rgbLockFromCreate(args: {
  created: Record<string, unknown>;
  contractId: string;
  amountSats: number;
  pair: { rate: number; percentageFee: number; lockupFee: number; partnerFeeBps?: number };
}): MakerV2RgbLock {
  const { created, contractId, amountSats, pair } = args;
  const rgb = created.rgb as Record<string, unknown> | undefined;
  if (!rgb || typeof rgb !== "object")
    throw new Error("the maker's create response has no RGB lock");
  const lock: MakerV2RgbLock = {
    assetId: String(rgb.assetId ?? ""),
    amount: numberFrom(rgb.amount, "rgb.amount"),
    recipientId: String(rgb.recipientId ?? ""),
    blinding: String(rgb.blinding ?? ""),
    htlcSat: numberFrom(rgb.htlcSat, "rgb.htlcSat"),
    claimFeeRate:
      rgb.claimFeeRate == null ? undefined : numberFrom(rgb.claimFeeRate, "rgb.claimFeeRate"),
    minConfirmations: numberFrom(rgb.minConfirmations, "rgb.minConfirmations"),
  };
  if (lock.assetId !== contractId) {
    throw new Error(
      `the maker would lock ${lock.assetId || "an unnamed asset"}, not USDT. Refusing.`,
    );
  }
  if (!lock.recipientId || !/^\d+$/.test(lock.blinding)) {
    throw new Error("the maker's RGB lock is missing its recipient or blinding");
  }
  const onchainAmount = numberFrom(created.onchainAmount, "onchainAmount");
  if (lock.amount !== onchainAmount || !Number.isSafeInteger(lock.amount) || lock.amount <= 0) {
    throw new Error(
      `the maker's RGB lock (${lock.amount}) does not match its quote (${onchainAmount})`,
    );
  }
  if (!Number.isFinite(pair.rate) || pair.rate <= 0)
    throw new Error("the maker advertises no USDT rate");
  if (!Number.isFinite(pair.lockupFee) || pair.lockupFee < 0)
    throw new Error("the maker advertises an invalid RGB lockup fee");
  const gross = amountSats * pair.rate;
  const floor = Math.floor(gross * (1 - maxFeeBps(pair.partnerFeeBps) / 10_000)) - pair.lockupFee;
  if (lock.amount < floor || lock.amount > Math.ceil(gross)) {
    throw new Error(
      `the maker would lock ${lock.amount} USDT units for ${amountSats} sat, outside the ` +
        `${floor}–${Math.ceil(gross)} its own rate allows. Refusing.`,
    );
  }
  return lock;
}

/** The live submarine pair for an asset lockup, or a refusal. */
async function assetSubmarinePair(
  active: SwapClient,
  from: AssetSubmarineFrom,
): Promise<AssetPairTerms> {
  const pair = readAssetSubmarinePair(toMessageSafe(await active.submarinePairs()), from);
  if (!pair) throw new Error(`the maker offers no ${from} → Lightning route`);
  return pair;
}

/**
 * The partner fee the maker declares on `from → to`, for the fee bound of a
 * sat-priced swap. 0 when the pairs cannot be read: the stricter bound.
 */
async function declaredPartnerFeeBps(
  readPairs: () => Promise<unknown>,
  from: string,
  to: string,
): Promise<number> {
  try {
    const pairs = toMessageSafe(await readPairs()) as
      Record<string, Record<string, unknown> | undefined> | undefined;
    return pairPartnerFeeBps(pairs?.[from]?.[to]);
  } catch (err) {
    makerV2Log.warn("partner fee unavailable; using the maker's bound alone", err);
    return 0;
  }
}

/** The advertised BTC → USDT-RGB reverse pair, as the terms check needs it. */
async function usdtRgbReversePair(
  active: SwapClient,
): Promise<{ rate: number; percentageFee: number; lockupFee: number; partnerFeeBps: number }> {
  const pairs = toMessageSafe(await active.reversePairs()) as Record<
    string,
    Record<
      string,
      { rate?: unknown; fees?: { percentage?: unknown; minerFees?: { lockup?: unknown } } }
    >
  >;
  const pair = pairs?.BTC?.["USDT-RGB"];
  if (!pair) throw new Error("the maker offers no Lightning → USDT-RGB route");
  return {
    rate: Number(pair.rate),
    percentageFee: Number(pair.fees?.percentage ?? 0),
    lockupFee: Number(pair.fees?.minerFees?.lockup ?? 0),
    partnerFeeBps: pairPartnerFeeBps(pair),
  };
}

/**
 * The least a reverse lockup may carry for an invoice of `invoiceAmount`:
 * the mirror of {@link maxLockupFor}, same headroom for the maker's fees.
 */
export function minReverseLockupFor(invoiceAmount: number, partnerFeeBps = 0): number {
  return Math.max(
    0,
    Math.ceil(invoiceAmount * (1 - maxFeeBps(partnerFeeBps) / 10_000)) - MAX_LOCKUP_FLAT_SAT,
  );
}

/**
 * Check a reverse create response against what this wallet asked for.
 *
 * The invoice is what the user pays, so it is the part that must not be the
 * maker's to choose: its amount must be the requested amount and its payment
 * hash must be this wallet's preimage hash — otherwise paying it settles a
 * payment the claim cannot unlock. The lockup must sit inside the fee bound.
 */
export function assertReverseInvoiceNetwork(invoice: string, network: Network): void {
  const hrp = /^ln(bcrt|tbs|bc|tb|sb)(?=\d|1)/i.exec(invoice)?.[1]?.toLowerCase();
  const expected = network === "mainnet" ? "bc" : "tbs";
  if (hrp !== expected)
    throw new Error(
      `The maker's invoice targets the wrong Lightning network (expected ${expected})`,
    );
}

export function assertReverseInvoice(args: {
  amountSats: number;
  preimageHash: string;
  invoice: { satoshi: number; paymentHash: string };
}): void {
  const { amountSats, preimageHash, invoice } = args;
  if (invoice.satoshi !== amountSats) {
    throw new Error(
      `the maker's invoice is for ${invoice.satoshi} sat, not the ${amountSats} sat requested. Refusing.`,
    );
  }
  if (invoice.paymentHash.toLowerCase() !== preimageHash.toLowerCase()) {
    throw new Error("the maker's invoice is not locked to this wallet's preimage. Refusing.");
  }
}

export function assertReverseTerms(args: {
  amountSats: number;
  preimageHash: string;
  invoice: { satoshi: number; paymentHash: string };
  onchainAmount: number;
  partnerFeeBps?: number;
}): void {
  const { amountSats, onchainAmount } = args;
  assertReverseInvoice(args);
  if (!Number.isSafeInteger(onchainAmount) || onchainAmount <= 0 || onchainAmount > amountSats) {
    throw new Error(`the maker quoted an unusable lockup of ${onchainAmount} sat`);
  }
  const floor = minReverseLockupFor(amountSats, args.partnerFeeBps);
  if (onchainAmount < floor) {
    throw new Error(
      `the maker would lock ${onchainAmount} sat for a ${amountSats} sat payment, below the ` +
        `${floor} sat this wallet accepts. Refusing.`,
    );
  }
}

/**
 * Create a reverse swap: the user pays the maker's hold invoice, the maker
 * locks `to` (on-chain BTC or L-BTC), and the watcher claims it to
 * `claimAddress` once this wallet's own Esplora shows the lockup confirmed.
 *
 * The claim key comes from the seed at a fresh index (`deriveSwapKey(i)`).
 * The preimage comes from the seed and a fresh random nonce, persisted before
 * the maker is asked for anything (see "Reverse-swap preimages"), so it is
 * unique whatever the index allocation or the maker says.
 */
export async function createMakerV2ReverseSwap(
  mnemonic: string,
  request: {
    amountSats: number;
    dapp?: { origin: string; makerUrl: string };
    claimAddress?: string;
    to?: ReverseSwapTarget;
    /** The least the review promised, in the payout asset's smallest unit. */
    minReceive?: number;
  },
): Promise<MakerV2ReverseQuote> {
  const to = request.to ?? "L-BTC";
  if (to !== "BTC" && to !== "L-BTC" && to !== "USDT-RGB" && to !== "L-USDT") {
    throw new Error(`Lightning → ${String(to)} is not a reverse route this wallet claims`);
  }
  const rgb = to === "USDT-RGB";
  const lusdt = to === "L-USDT";
  const chain: SwapChain = to === "L-BTC" || lusdt ? "liquid" : "bitcoin";
  const amountSats = request.amountSats;
  if (!Number.isSafeInteger(amountSats) || amountSats <= 0) {
    throw new Error("A whole, positive amount in sats is required");
  }
  if (amountSats > MAX_LOCKUP_SAT) {
    throw new Error(`Reverse swaps are capped at ${MAX_LOCKUP_SAT} sat for now`);
  }
  // An RGB payout goes to a witness receive made when the claim is built.
  const claimAddress = request.claimAddress?.trim() ?? "";
  if (!rgb && !claimAddress) throw new Error("A claim address is required");

  const active = await getMakerV2Client(mnemonic, request.dapp?.makerUrl);
  const network = await resolveMakerV2Network(chain);
  const contractId = rgb ? USDT_RGB_CONTRACTS[network] : undefined;
  if (rgb && !contractId) throw new Error(`Lightning → USDT-RGB is not offered on ${network} yet`);
  const rgbPair = rgb ? await usdtRgbReversePair(active) : undefined;
  const lusdtAsset = lusdt ? L_USDT_ASSETS[network] : undefined;
  if (lusdt && !lusdtAsset) throw new Error(`Lightning → L-USDT is not offered on ${network} yet`);
  const lusdtPair = lusdt
    ? readLiquidUsdtReversePair(toMessageSafe(await active.reversePairs()))
    : null;
  if (lusdt && !lusdtPair) throw new Error("the maker offers no Lightning → L-USDT route");
  if (lusdtPair && (amountSats < lusdtPair.minimal || amountSats > lusdtPair.maximal)) {
    throw new Error(
      `Lightning → L-USDT takes ${lusdtPair.minimal}–${lusdtPair.maximal} sat; ${amountSats} is outside it.`,
    );
  }
  if (rgb) await assertMakerTakesRgbLockHandOver(request.dapp?.makerUrl);
  const partnerFeeBps =
    rgb || lusdt ? 0 : await declaredPartnerFeeBps(() => active.reversePairs(), "BTC", to);
  const master = SwapMasterKey.fromWalletMnemonic(mnemonic, network);
  const index = await nextKeyIndex(active, master);
  const claimKey = master.deriveSwapKey(BigInt(index));
  const preimage = await newReversePreimage(mnemonic, index);

  const created = (await active.createReverseSwap(
    network,
    {
      from: "BTC",
      to,
      preimageHash: preimage.sha256,
      claimPublicKey: claimKey.publicKey,
      invoiceAmount: BigInt(amountSats),
      ...(lusdtPair?.hash ? { pairHash: lusdtPair.hash } : {}),
      // Ask the lockup to carry its own claim fee in L-BTC; an SDK or maker
      // without it ignores the field.
      ...(lusdt ? CLAIM_FEE_OUTPUT_ASK : {}),
    },
    contractId,
    lusdtAsset,
  )) as Record<string, unknown>;

  const id = String(created.id ?? "");
  const invoice = String(created.invoice ?? "");
  const lockupAddress = String(created.lockupAddress ?? "");
  if (!id || !invoice || !lockupAddress) {
    throw new Error("the maker's create response carried no swap id, invoice or lockup address");
  }
  const onchainAmount = numberFrom(created.onchainAmount, "onchainAmount");
  let decoded: ReturnType<typeof decodeInvoice> | null;
  try {
    decoded = decodeInvoice(invoice);
  } catch {
    decoded = null;
  }
  if (!decoded) throw new Error("the maker's invoice could not be decoded");
  assertReverseInvoiceNetwork(invoice, network);
  const decodedInvoice = {
    satoshi: Number(decoded.satoshi ?? 0),
    paymentHash: decoded.paymentHash ?? "",
  };
  let rgbLock: MakerV2RgbLock | undefined;
  let liquidAsset: Partial<MakerV2SwapRecord> = {};
  if (rgb) {
    assertReverseInvoice({ amountSats, preimageHash: preimage.sha256, invoice: decodedInvoice });
    rgbLock = rgbLockFromCreate({ created, contractId: contractId!, amountSats, pair: rgbPair! });
    // Before the record exists: a refused lock leaves nothing to pay.
    assertApprovedReceive(rgbLock.amount, request.minReceive, "USDT units");
  } else if (lusdt) {
    assertReverseInvoice({ amountSats, preimageHash: preimage.sha256, invoice: decodedInvoice });
    const { assetId, feeAssetId } = assertLiquidUsdtCreate({ created, network });
    if (assetId !== lusdtAsset) throw new Error("the maker's swap is not for L-USDT. Refusing.");
    assertLiquidUsdtReverseLock({
      onchainAmount,
      amountSats,
      unitsPerSat: lusdtPair!.rate,
      minReceive: request.minReceive,
      partnerFeeBps: lusdtPair!.partnerFeeBps,
    });
    liquidAsset = {
      assetId,
      feeAssetId,
      assetRate: lusdtPair!.rate,
      makerPairId: lusdtPair!.pairId ?? MAKER_PAIR_IDS.lightningToLiquidUsdt,
      ...(request.minReceive !== undefined ? { approvedMinReceive: request.minReceive } : {}),
    };
  } else {
    assertReverseTerms({
      amountSats,
      preimageHash: preimage.sha256,
      invoice: decodedInvoice,
      onchainAmount,
      partnerFeeBps,
    });
    // Before the record exists: a refused lock leaves nothing to pay.
    assertApprovedReceive(onchainAmount, request.minReceive, "sat");
  }

  const record: MakerV2SwapRecord = {
    kind: "reverse",
    ...(request.dapp
      ? { dappOrigin: request.dapp.origin, dappMakerUrl: request.dapp.makerUrl }
      : {}),
    id,
    pairId: `BTC/${to}`,
    address: lockupAddress,
    expectedAmount: onchainAmount,
    swapAuth: typeof created.swapAuth === "string" ? created.swapAuth : undefined,
    refundKeyIndex: index,
    preimageHash: preimage.sha256,
    preimageNonce: preimage.nonce,
    ...(claimAddress ? { claimAddress } : {}),
    ...(rgbLock ? { rgbLock, assetId: rgbLock.assetId } : {}),
    ...liquidAsset,
    network,
    invoice,
    invoiceAmount: amountSats,
    createdAt: Date.now(),
    createResponse: storableCreateResponse(created),
  };
  await putSwap(record);
  makerV2Log.info("reverse swap created", {
    id,
    pairId: record.pairId,
    network,
    invoiceAmount: amountSats,
    onchainAmount,
    apiKeyId: active.apiKeyId,
  });
  return { id, invoice, invoiceAmount: amountSats, onchainAmount, chain, asset: to };
}

// ── Chain swaps (lock on one chain, claim on the other) ───────────────────

/** What the popup sees of a chain swap: the terms, never an address. */
export interface MakerV2ChainQuote {
  readonly id: string;
  /** What this wallet locks, in the from-asset's smallest unit (sats, or L-USDT units). */
  readonly lockAmount: number;
  /** What the maker locks for the claim, in the to-asset's smallest unit. */
  readonly receiveAmount: number;
  /**
   * The hash of the claim preimage this wallet generated for the swap. A
   * chain swap pays no invoice, so this is what the funding caller pins the
   * lockup to (see {@link assertMakerV2SwapPaysInvoice}).
   */
  readonly claimHash: string;
}

export interface MakerV2ChainRequest {
  readonly from: string;
  readonly to: string;
  /** What to lock, in the from-asset's smallest unit. */
  readonly amount: number;
  /** Wallet-owned address on the claim chain. */
  readonly claimAddress: string;
  /** The least the review promised, in the to-asset's smallest unit. */
  readonly minReceive?: number;
}

/**
 * Create a chain swap: this wallet locks `amount` of the from-asset on its
 * chain, the maker locks the to-asset on the other, and the watcher claims it
 * to `claimAddress` once this wallet's own Esplora shows the maker's lockup
 * confirmed. The directions are {@link CHAIN_SWAP_ROUTES}.
 *
 * Two swap keys are taken: one refunds this wallet's lockup, one claims the
 * maker's. The preimage is wallet-made like a reverse swap's, nonce persisted
 * before the maker hears of the hash.
 */
export async function createMakerV2ChainSwap(
  mnemonic: string,
  request: MakerV2ChainRequest,
): Promise<MakerV2ChainQuote> {
  const { from, to, amount } = request;
  if (!isChainSwapRoute(from, to)) throw new Error(`${from} → ${to} is not a chain swap route`);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("A whole, positive amount is required");
  }
  const claimAddress = request.claimAddress.trim();
  if (!claimAddress) throw new Error("A claim address is required");
  const lockChain = chainOfAsset(from)!;
  const claimChain = chainOfAsset(to)!;

  const active = await getMakerV2Client(mnemonic);
  const network = await resolveMakerV2Network(lockChain);
  const claimNetwork = await resolveMakerV2Network(claimChain);
  if (claimNetwork !== network) {
    throw new Error(
      `The ${chainAccountLabel(lockChain)} is on ${network} but the ${chainAccountLabel(claimChain)} ` +
        `is on ${claimNetwork}; a chain swap needs both on the same network.`,
    );
  }
  const lusdtAsset = L_USDT_ASSETS[network];
  const usesUsdt = from === "L-USDT" || to === "L-USDT";
  if (usesUsdt && !lusdtAsset) throw new Error(`${from} → ${to} is not offered on ${network} yet`);
  const pair = readChainPair(toMessageSafe(await active.chainPairs()), from, to);
  if (!pair) throw new Error(`the maker offers no ${from} → ${to} chain route`);
  if (amount < pair.minimal || amount > pair.maximal) {
    throw new Error(
      `${from} → ${to} takes ${pair.minimal}–${pair.maximal}; ${amount} is outside it.`,
    );
  }
  // The per-swap ceiling is in sats: a BTC lock is already, an L-USDT lock is
  // converted at the rate the create is priced at.
  const lockSats = from === "BTC" ? amount : Math.ceil(amount * pair.rate);
  if (lockSats > MAX_LOCKUP_SAT) {
    throw new Error(`Chain swaps are capped at ${MAX_LOCKUP_SAT} sat for now`);
  }
  const master = SwapMasterKey.fromWalletMnemonic(mnemonic, network);
  const refundIndex = await nextKeyIndex(active, master);
  const refundKey = master.deriveSwapKey(BigInt(refundIndex));
  const claimIndex = await nextKeyIndex(active, master);
  const claimKey = master.deriveSwapKey(BigInt(claimIndex));
  const preimage = await newReversePreimage(mnemonic, claimIndex);

  const created = (await active.createChainSwap(
    network,
    {
      from,
      to,
      preimageHash: preimage.sha256,
      claimPublicKey: claimKey.publicKey,
      refundPublicKey: refundKey.publicKey,
      userLockAmount: BigInt(amount),
      ...(pair.hash ? { pairHash: pair.hash } : {}),
      ...(to === "L-USDT" ? CLAIM_FEE_OUTPUT_ASK : {}),
    },
    usesUsdt ? lusdtAsset : undefined,
  )) as Record<string, unknown>;

  const id = String(created.id ?? "");
  const lockup = created.lockupDetails as Record<string, unknown> | undefined;
  const claim = created.claimDetails as Record<string, unknown> | undefined;
  const address = String(lockup?.lockupAddress ?? "");
  if (!id || !lockup || !claim || !address || !claim.lockupAddress) {
    throw new Error("the maker's create response carried no swap id or lockup details");
  }
  const lockAmount = numberFrom(lockup.amount, "lockupDetails.amount");
  const receiveAmount = numberFrom(claim.amount, "claimDetails.amount");
  // The one Liquid side names its asset: Tether's L-USDT, or the L-BTC policy asset.
  const liquidSide = from === "L-USDT" || from === "L-BTC" ? lockup : claim;
  let assetId: string;
  let feeAssetId: string | undefined;
  if (usesUsdt) {
    const checked = assertLiquidUsdtCreate({
      created: { assetId: liquidSide.assetId, feeAssetId: liquidSide.feeAssetId },
      network,
    });
    if (checked.assetId !== lusdtAsset)
      throw new Error("the maker's swap is not for L-USDT. Refusing.");
    assetId = checked.assetId;
    feeAssetId = checked.feeAssetId;
  } else {
    assetId = lbtcAssetIdFor(network);
    const named = liquidSide.assetId;
    if (named !== undefined && named !== assetId) {
      throw new Error("the maker's swap is not for L-BTC. Refusing.");
    }
  }
  assertChainLockupAmount({
    from,
    to,
    lockAmount,
    amountSats: amount,
    receiveAmount,
    unitsPerSat: pair.rate,
    minReceive: request.minReceive,
    partnerFeeBps: pair.partnerFeeBps,
  });

  // The sat value the swap settles for: the BTC side, or the claim for an L-USDT lock.
  const settledSats =
    from === "BTC" ? lockAmount : to === "BTC" || to === "L-BTC" ? receiveAmount : lockSats;
  const record: MakerV2SwapRecord = {
    kind: "chain",
    id,
    pairId: `${from}/${to}`,
    address,
    expectedAmount: lockAmount,
    receiveAmount,
    assetId,
    ...(feeAssetId ? { feeAssetId } : {}),
    assetRate: pair.rate,
    makerPairId: pair.pairId ?? chainMakerPairId(from, to),
    ...(request.minReceive !== undefined ? { approvedMinReceive: request.minReceive } : {}),
    swapAuth: typeof created.swapAuth === "string" ? created.swapAuth : undefined,
    refundKeyIndex: refundIndex,
    claimKeyIndex: claimIndex,
    preimageHash: preimage.sha256,
    preimageNonce: preimage.nonce,
    claimAddress,
    network,
    invoice: "",
    invoiceAmount: settledSats,
    createdAt: Date.now(),
    createResponse: storableCreateResponse(created),
  };
  await putSwap(record);
  makerV2Log.info("chain swap created", {
    id,
    pair: record.pairId,
    network,
    lockAmount,
    receiveAmount,
    apiKeyId: active.apiKeyId,
  });
  return { id, lockAmount, receiveAmount, claimHash: preimage.sha256 };
}

/**
 * Re-check, right before the send, that an L-USDT chain lock is still what the
 * create accepted: the maker's own lockup amount, and a sat value under the
 * per-swap ceiling at the rate the create was priced at.
 */
export function assertChainAssetLockBound(
  record: Pick<MakerV2SwapRecord, "id" | "expectedAmount" | "assetRate" | "createResponse">,
): void {
  const lockup = record.createResponse?.lockupDetails as { amount?: unknown } | undefined;
  if (Number(lockup?.amount) !== record.expectedAmount) {
    throw new Error(
      `Swap ${record.id}'s lock no longer matches the maker's terms. Not funding it.`,
    );
  }
  const rate = record.assetRate ?? 0;
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(`Swap ${record.id} has no usable rate to bound its lock`);
  }
  if (Math.ceil(record.expectedAmount * rate) > MAX_LOCKUP_SAT) {
    throw new Error(`Chain swaps are capped at ${MAX_LOCKUP_SAT} sat for now`);
  }
}

/** Atomically reserve before sending; an ambiguous outcome must never be retried. */
export async function reserveMakerV2Funding(id: string): Promise<void> {
  await mutateSwaps((swaps) => {
    const record = swaps[id];
    if (!record || record.fundedTxid || record.fundingStartedAt) {
      throw new Error("Funding has already started. Check activity; do not pay this swap twice.");
    }
    if (isReverse(record)) throw new Error(`Swap ${id} is a reverse swap and cannot be funded`);
    if (!isChain(record)) {
      const paymentHash = lightningPaymentHash(record);
      if (!paymentHash) throw new Error("Funding requires an invoice with a payment hash.");
      if (
        Object.values(swaps).some(
          (other) =>
            other.id !== id &&
            Boolean(other.fundedTxid || other.fundingStartedAt) &&
            !isChain(other) &&
            !isReverse(other) &&
            lightningPaymentHash(other) === paymentHash,
        )
      ) {
        throw new Error(
          "This invoice already has a funding attempt. Request a new Lightning invoice.",
        );
      }
    }
    swaps[id] = {
      ...record,
      fundingStartedAt: Date.now(),
      lastError: "Funding submitted. Do not retry until its transaction is reconciled.",
    };
  });
}

/**
 * Reserve a reverse swap's invoice for one payment from `protocol`, atomically.
 * `previousStartedAt` is the earlier attempt the caller saw fail; any other
 * attempt in the record means a payment may be in flight, and paying the hold
 * invoice twice would hand the maker both.
 */
export async function reserveMakerV2ReversePayment(
  id: string,
  protocol: ReversePaymentProtocol,
  previousStartedAt?: number,
): Promise<MakerV2SwapRecord> {
  return mutateSwaps((swaps) => {
    const record = swaps[id];
    if (!record || !isReverse(record)) throw new Error(`Unknown reverse swap ${id}`);
    if (record.paymentStartedAt !== previousStartedAt) {
      throw new Error("A payment for this swap is already in flight. Do not pay it twice.");
    }
    const next = {
      ...record,
      paymentProtocol: protocol,
      paymentStartedAt: Date.now(),
      paymentSettledAt: undefined,
      lastError: undefined,
    };
    swaps[id] = next;
    return next;
  });
}

/** Record the lockup transaction against a swap, once it is broadcast. */
/** The first maker-rs release that takes USDT-RGB lock consignments over its API. */
const RGB_LOCK_HANDOVER_MIN_MAKER: readonly number[] = [0, 12, 4];

/**
 * An older maker relays USDT-RGB locks through a proxy that kaleidoswap 0.18 no
 * longer reports, so a swap with it would be funded and never settle. Checked
 * before a USDT-RGB create, so nothing is spent on such a maker.
 */
export async function assertMakerTakesRgbLockHandOver(approvedMakerUrl?: string): Promise<void> {
  const makerUrl = approvedMakerUrl ?? (await resolveMakerV2Url());
  let version = "";
  try {
    const res = await fetch(`${makerUrl}/version`, { signal: AbortSignal.timeout(10_000) });
    if (res.ok) version = String(((await res.json()) as { version?: unknown }).version ?? "");
  } catch {
    // unknown version: refused below
  }
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  const older =
    !parts ||
    RGB_LOCK_HANDOVER_MIN_MAKER.reduce<number>(
      (cmp, min, i) => (cmp !== 0 ? cmp : Math.sign(parts[i]! - min)),
      0,
    ) < 0;
  if (older) {
    throw new Error(
      `This maker (${version || "unknown version"}) predates USDT-RGB lock hand-over; it needs maker 0.12.4 or later.`,
    );
  }
}

/**
 * The maker's self-reported version only filters out old makers before a
 * create. Before funding, this asks the maker itself: an empty consignment
 * posted with the swap's credential is refused as `invalid_rgb_lock` (nothing
 * is stored) by a maker that takes lock hand-overs for this swap, and is
 * unknown to one that does not.
 */
export async function assertMakerTakesSwapRgbLock(
  record: Pick<MakerV2SwapRecord, "id" | "swapAuth">,
): Promise<void> {
  const refused = new Error(
    `The maker does not take USDT-RGB lock hand-overs for swap ${record.id}; not funding it.`,
  );
  if (!record.swapAuth) throw refused;
  const makerUrl = await resolveMakerV2Url();
  let res: Response;
  try {
    res = await fetch(`${makerUrl}/swap/submarine/${encodeURIComponent(record.id)}/rgb-lock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Swap-Auth": record.swapAuth },
      body: JSON.stringify({ consignment: "", txid: "", vout: 0 }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error(`The maker could not be reached to check swap ${record.id}; not funding it.`);
  }
  // A rate limit in front of the maker proves nothing about the route.
  if (res.status === 429) {
    throw new Error(`The maker is busy; try funding swap ${record.id} again in a minute.`);
  }
  if (res.status === 400) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    if (body?.error === "invalid_rgb_lock") return;
  }
  throw refused;
}

/** Failed hand-overs after which the swap says the maker has not taken its lock yet. */
export const RGB_LOCK_POST_WARN_ATTEMPTS = 8;
const RGB_LOCK_POST_BASE_DELAY_MS = 30_000;
const RGB_LOCK_POST_MAX_DELAY_MS = 30 * 60_000;
const RGB_LOCK_POST_WAITING =
  "the maker has not taken the RGB lock yet; the wallet keeps offering it, and the refund opens at the swap's timeout block if it never does";
const RGB_LOCK_POST_GAVE_UP =
  "the maker did not take the RGB lock; the refund opens at the swap's timeout block";

/**
 * Hand this wallet's USDT-RGB lock consignment to the maker. The maker takes a
 * re-post until its pay deadline, so a failed hand-over is retried with backoff
 * for as long as the swap is open: until the maker takes it, fails or settles
 * the swap, or a refund starts.
 */
export async function postMakerV2RgbLock(
  id: string,
  client: SwapClient,
  now: number = Date.now(),
): Promise<void> {
  const record = await getMakerV2SwapRecord(id);
  if (!record?.rgbLockConsignment || record.rgbLockPostedAt || record.rgbLockPostAbandoned) return;
  if (record.refundTxid || record.refundConfirmedAt || record.lockupClaimedAt) return;
  if (
    record.status &&
    (SUBMARINE_REFUNDABLE_STATUSES.has(record.status) ||
      SUBMARINE_SETTLED_STATUSES.has(record.status))
  ) {
    return;
  }
  if (record.rgbLockNextPostAt && record.rgbLockNextPostAt > now) return;
  if (!record.swapAuth) {
    await updateMakerV2Swap(id, { rgbLockPostAbandoned: true, lastError: RGB_LOCK_POST_GAVE_UP });
    throw new Error(`swap ${id}: its RGB lock cannot be handed to the maker`);
  }
  // The outpoint arrives with the lockup txid; until then there is nothing to hand over.
  if (!record.fundedTxid || record.rgbLockVout === undefined) return;
  const attempts = record.rgbLockPostAttempts ?? 0;
  try {
    await client.postSubmarineRgbLock(
      id,
      { consignment: record.rgbLockConsignment, txid: record.fundedTxid, vout: record.rgbLockVout },
      record.swapAuth,
    );
  } catch (err) {
    const next = attempts + 1;
    await updateMakerV2Swap(id, {
      rgbLockPostAttempts: next,
      rgbLockNextPostAt:
        now + Math.min(RGB_LOCK_POST_BASE_DELAY_MS * 2 ** attempts, RGB_LOCK_POST_MAX_DELAY_MS),
      ...(next >= RGB_LOCK_POST_WARN_ATTEMPTS ? { lastError: RGB_LOCK_POST_WAITING } : {}),
    });
    throw err;
  }
  await updateMakerV2Swap(id, {
    rgbLockPostedAt: now,
    rgbLockNextPostAt: undefined,
    ...(attempts >= RGB_LOCK_POST_WARN_ATTEMPTS ? { lastError: undefined } : {}),
  });
}

export async function markMakerV2SwapFunded(
  id: string,
  txid: string,
  rgbLock?: { consignment: string; vout: number },
): Promise<void> {
  // The lock consignment lands with the txid: a refund needs both.
  await updateMakerV2Swap(id, {
    fundedTxid: txid,
    lastError: undefined,
    ...(rgbLock ? { rgbLockConsignment: rgbLock.consignment, rgbLockVout: rgbLock.vout } : {}),
  });
  // The send guards must never take a lockup for the send they are judging.
  await rememberOwnSpend(txid);
}

/**
 * Every swap this wallet has created, newest first, without the secrets.
 *
 * `tips` are the current tips of the chains swaps lock on; with the matching
 * one a swap past its timeout block is reported refundable even while the
 * maker still calls it live.
 */
export async function listMakerV2Swaps(
  tips?: MakerV2ChainTip | readonly MakerV2ChainTip[] | null,
): Promise<MakerV2SwapSummary[]> {
  const known: readonly MakerV2ChainTip[] = !tips ? [] : Array.isArray(tips) ? tips : [tips];
  const swaps = await loadSwaps();
  return Object.values(swaps)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((record) => {
      const tip = known.find((candidate) => tipMatches(record, candidate)) ?? null;
      return { record, tip };
    })
    .map(({ record, tip }) => ({
      ...toQuote(record),
      kind: record.kind ?? "submarine",
      paymentProtocol: record.paymentStartedAt ? record.paymentProtocol : undefined,
      paying: Boolean(record.paymentStartedAt),
      claimed: Boolean(record.claimBroadcastAt),
      claimTxid: record.claimBroadcastAt ? record.claimTxid : undefined,
      claimConfirmed: Boolean(record.claimConfirmedAt),
      lockupTxid:
        isReverse(record) || isChain(record)
          ? (record.lockupTxid ?? record.lockupProgress?.txid)
          : undefined,
      lockupConfirmations: record.lockupProgress?.confirmations,
      lockupConfirmationsNeeded: record.lockupProgress?.needed,
      network: recordNetwork(record),
      destinationAccount: record.destinationAccount,
      corridorSwapId: record.corridorSwapId,
      corridorFundSat: record.corridorFundSat,
      paidAt: record.paymentStartedAt,
      lockupSeenAt: record.lockupProgress?.seenAt,
      claimedAt: record.claimBroadcastAt,
      claimConfirmedAt: record.claimConfirmedAt,
      refundedAt: record.refundBroadcastAt,
      lockupLost: Boolean(record.lockupLostAt),
      invoice: isReverse(record) ? record.invoice : undefined,
      createdAt: record.createdAt,
      fundedTxid: record.fundedTxid,
      status: record.status,
      // Nothing seen on chain is nothing a refund could spend; the watcher
      // still refunds on its own if a lockup turns up.
      refundable: isSubmarineRefundable(record, tip) && !isFundingNotSeen(record),
      refundAwaitingUser: isChain(record) ? isChainRefundAwaitingUser(record) : undefined,
      ownLockupSpent: isChain(record) ? Boolean(record.ownLockupSpender) : undefined,
      timedOut: isSubmarineTimedOut(record, tip),
      timeoutBlockHeight: isReverse(record) ? undefined : submarineTimeoutHeight(record),
      refundTxid: record.refundBroadcastAt ? record.refundTxid : undefined,
      refunded: Boolean(record.refundConfirmedAt),
      refundableAtHeight: record.refundableAtHeight,
      lastError: record.lastError,
      makerPairId: record.makerPairId,
      lockupClaimed: isAssetSubmarine(record) ? Boolean(record.lockupClaimedAt) : undefined,
    }));
}

/**
 * A create response in a form chrome.storage can hold and the SDK can parse
 * back.
 *
 * The wasm boundary hands 64-bit integers over as `bigint`, which
 * chrome.storage cannot serialize, and serde will not read a decimal string
 * back as a `u64` (`invalid type: string "50000", expected u64` — the webapp
 * hit exactly this on its refund path). Every integer in a create response is
 * an amount or a block height far inside Number's safe range, so narrowing to
 * `number` is lossless; anything that is not is refused rather than rounded.
 */
export function storableCreateResponse(created: Record<string, unknown>): Record<string, unknown> {
  const { swapAuth: _swapAuth, ...rest } = created;
  return toStorable(rest) as Record<string, unknown>;
}

/**
 * A value `chrome.runtime` messaging can carry back to the popup.
 *
 * The swap SDK hands every 64-bit integer over the wasm boundary as `bigint`
 * — a swap's `events[].ts`, every pair's `limits` and `fees.minerFees` —
 * and Chrome refuses the whole response with "Could not serialize message"
 * rather than dropping the field. This is for display, unlike
 * {@link storableCreateResponse}, so nothing is refused: a bigint in
 * Number's safe range becomes a number, anything larger its decimal string.
 * A `Map` becomes a plain object and a `Set` an array, in case a future SDK
 * hands those over too; a function or symbol is dropped.
 */
export function toMessageSafe(value: unknown): unknown {
  if (typeof value === "bigint") {
    const narrowed = Number(value);
    return Number.isSafeInteger(narrowed) ? narrowed : value.toString();
  }
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (Array.isArray(value)) return value.map((item) => toMessageSafe(item) ?? null);
  if (value instanceof Map) {
    return Object.fromEntries([...value.entries()].map(([k, v]) => [String(k), toMessageSafe(v)]));
  }
  if (value instanceof Set) return [...value].map((item) => toMessageSafe(item) ?? null);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toMessageSafe(v)]));
  }
  return value;
}

function toStorable(value: unknown): unknown {
  if (typeof value === "bigint") {
    const narrowed = Number(value);
    if (!Number.isSafeInteger(narrowed)) {
      throw new Error(`the maker's create response carries an out-of-range integer ${value}`);
    }
    return narrowed;
  }
  if (Array.isArray(value)) return value.map(toStorable);
  if (value instanceof Map) {
    return Object.fromEntries([...value.entries()].map(([k, v]) => [String(k), toStorable(v)]));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toStorable(v)]));
  }
  return value;
}
