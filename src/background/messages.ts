import {
  createTrackedRgbInvoice,
  findRgbRequestByInvoice,
  listRgbRequests,
  updateRgbRequest,
} from "./rgb-requests";
import {
  BURN_RECIPIENT_NAMESPACES,
  BurnDestinationError,
  burnChainName,
  burnRoutesFor,
  checkBurnDestination,
  formatBaseUnits,
} from "@/protocols/rgb-l1/burn-destination";
import type { RgbBurnWallet } from "@/protocols/rgb-l1/burn-wallet";
import { bytesToBase64 } from "@/protocols/rgb-l1/collectibles";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { allowRgbBurnProof, findRgbBurn, saveRgbBurn } from "./rgb-burns";
import {
  toWebRgbReceivedMint,
  type RgbMintReceiptWallet,
  type RgbReceivedMintReceipt,
} from "@/protocols/rgb-l1/received-mint";
import { assertInvoiceMatchesSend } from "@/lib/transfers/rgb-invoice-binding";
import { enqueueRgbLifecycleOperation } from "./rgb-lifecycle-queue";
import {
  assertSitePayableInvoice,
  handleWeblnMessage,
  siteInvoicePaymentAmounts,
  UNHANDLED_WEBLN_MESSAGE,
} from "./webln-messages";
import {
  handleBitcoinMessage,
  resolveWebbtcPaymentRequest,
  UNHANDLED_BITCOIN_MESSAGE,
} from "./bitcoin-messages";
import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";
import { getLightningSpendableBalanceSat } from "@/lib/wallet/node-info";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ConnectProvider } from "@/confirmation-popup/protocol";
import { scheduleRgbL1VssBackup } from "@/background/vss";
import {
  assertBitcoinOnlyInvoice,
  executeSiteLightningPayment,
  lightningFeeCapSats,
  reserveLightningSpend,
} from "@/background/site-lightning-payment";
import { withExclusiveSend } from "@/background/send-exclusivity";
import { attachTransferVerdict, assertNoUnresolvedOutcome } from "@/background/transfer-verdict";
import { findRecentZapRequest } from "@/protocols/nostr/zap-context";
import type { NodeInfo, ProtocolType } from "@/protocols/types/base";
import {
  resolveLnurlPayParams,
  requestLnurlPayInvoice,
  resolveLnurlAuth,
  performLnurlAuth,
  resolveLnurlWithdraw,
  requestLnurlWithdraw,
  resolveLnurlChannel,
  requestLnurlChannel,
  assertPublicLnurlHost,
  decodeLnurlBech32,
  normalizeLnurlInput,
} from "@/lib/transfers/lnurl";
import { decodeInvoiceWithFallback } from "@/lib/transfers/invoice-decode";
import { deriveLnurlAuthKey } from "@/lib/wallet/lnurl-auth-key";
import { deriveOnchainAccounts } from "@/lib/wallet/bip322";
import { assertSafeToSign, signRgbMessage } from "@/lib/wallet/ln-message-sign";
import { sanitizeAccountNetwork, type WalletAccountProtocol } from "@/lib/wallet/networks";
import {
  requireRgbInvoiceAmount,
  resolveRgbInvoiceAmount,
} from "@/lib/transfers/rgb-invoice-amount";
import {
  rgbTransportEndpointHost,
  rgbTransportHttpUrls,
  validateDappRgbTransportEndpoints,
  canonicalizeRgbTransportEndpoints,
} from "@/lib/transfers/rgb-connection";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { decodePsbtMeta } from "@/lib/wallet/psbt-signer";
import {
  assessRgbPsbtInputs,
  findNonStandardRgbPsbtSighashes,
  newlySignedInputs,
  psbtBase64ToBytes,
  psbtInputOutpoints,
} from "@/lib/wallet/rgb-psbt-guard";
import {
  handleInstantOfferRequest,
  INSTANT_OFFER_METHODS,
  INSTANT_OFFER_REQUEST_TYPES,
  type InstantOfferAdapter,
  type InstantOfferRequestType,
} from "@/background/rgb-instant-offers";
import {
  DAPP_SWAP_REQUEST_TYPES,
  handleDappSwapRequest,
  type DappSwapRequestType,
} from "@/background/rgb-dapp-swaps";
import { createWalletReverseSwap } from "@/background/maker-v2-reverse-create";
import { getMakerV2SwapRecord, resolveMakerV2Url } from "@/background/maker-v2";
import { supportsRgbHtlcWallet } from "@/background/maker-v2-settle";
import { assertMakerAccountEnvironment } from "./swap-environments";
import type { RgbL1DappExtensions } from "@/protocols/rgb-l1/dapp-extensions";
import {
  collectibleIssueSchemas,
  decodeCollectibleMedia,
  issueRgbCollectible,
  type RgbCollectibleIssueParams,
  type RgbMediaPayload,
} from "@/protocols/rgb-l1/collectibles";
import {
  approvePhoneOrigin,
  getPairedPhone,
  getPhoneGrant,
  payPhoneInvoice,
} from "@/lib/runtime/phone-companion";
import { validateWebappRequestParams } from "./webapp-validators";
import { connectedSiteWalletAdapter } from "./site-wallet-restore";
import {
  ProviderRequestError,
  isUnknownAssetError,
  withNoAvailableUtxosCode,
} from "./provider-errors";
import { RGB_RECEIVE_MIN_CONFIRMATIONS } from "@/lib/config";
import {
  isApprovedWebAppOrigin,
  isWalletConnectedOrigin,
  approveWebAppOrigin,
  GRANTABLE_CAPABILITIES,
  NOSTR_ONLY_CAPABILITIES,
  isBlockedWebAppOrigin,
  recordBlockedWebAppAttempt,
  isMethodAllowed,
  setNostrConsentPreset,
  hasNostrPosture,
  hasDappAuthority,
  reserveSpend,
  releaseSpend,
  BTC_ALLOWANCE_ASSET,
} from "./permission-store";
import type { NostrConsentPreset, SpendReservation } from "./permission-store";
import {
  clearConnectRejection,
  coalesceConnectPrompt,
  getConnectBackoff,
  recordConnectClosed,
  recordConnectRejection,
  recordConnectTimeout,
  type ConnectScope,
} from "./connect-rejections";
import { translateNotificationText } from "./notification-i18n";
import {
  subscribeRgbDappEvents,
  unsubscribeRgbDappEvents,
  normalizeRgbTransfer,
  rgbTransfersFrom,
} from "./rgb-dapp-events";
import {
  // dApp-facing: a window closed without an answer throws POPUP_CLOSED instead
  // of reading as a denial. The re-export below keeps the boolean form.
  showDappConfirmation,
  showDappConfirmationDetailed,
  type ConfirmationRequest,
  ensureConfirmationLifecycleRegistered,
  handleConfirmationResponse,
  setConnectSlowPathApprover,
} from "./confirmations";
import { connectBackoffError, popupClosedError } from "./provider-errors";
import { getSiteAccountOnchainAddress, getSiteOnchainAddress } from "./site-wallet";
import type { DappQueueLocation } from "@/lib/runtime/dapp-request-queue";
import { toCloneSafe } from "@/lib/runtime/integer-wire";
import { mapRgbLibTransfers } from "@/lib/transfers/rgb-lib-transfers";
import {
  getRgbBalanceBreakdown,
  pendingIncomingAmount,
  type RgbBalanceLike,
} from "@/lib/assets/rgb-balance";
import { activeNostrPubkey, handleNostrRequest, nostrAccountRemovedError } from "./nostr-messages";
import { isNostrIdentityRemoved } from "@/protocols/nostr/identity-store";
import {
  assertDappAuthorityCurrent,
  type DappAuthority,
  DappAuthorityChangedError,
  getDappOriginAuthority,
  getDappWalletAuthority,
} from "./dapp-authority";

// Preserve the public imports used by the service worker and protocol integrations.
export {
  showUserConfirmation,
  showUserConfirmationDetailed,
  centeredPopupBounds,
  hasPendingConfirmations,
  setConfirmationSlowPathCompleter,
} from "./confirmations";

/**
 * Pull a per-method allowlist out of the connect popup's response. Returns
 * undefined for full access (the popup omits `methods`, or sends a
 * non-array / "full" sentinel).
 */
function extractGrantedMethods(data?: Record<string, unknown>): string[] | undefined {
  const methods = data?.methods;
  if (!Array.isArray(methods)) return undefined;
  return methods.filter((m): m is string => typeof m === "string");
}

/**
 * The capability list a wallet connect answer grants. Full access is spelled
 * out so it also replaces the list of an origin connected only for Nostr.
 */
function walletConnectMethods(data?: Record<string, unknown>): readonly string[] {
  return extractGrantedMethods(data) ?? GRANTABLE_CAPABILITIES;
}

// A connect prompt approved after the worker restarted: the page's request is
// gone, so record the grant and let the page's retry go straight through.
setConnectSlowPathApprover((origin, data) =>
  approveWebAppOrigin(origin, walletConnectMethods(data)),
);

/**
 * Wallet reads that need the `readWallet` capability: balances and payment
 * history. Other read-only requests (node info, addresses) need only a wallet
 * connection.
 */
function requiredReadCapability(type: string, params?: Record<string, unknown>): string | null {
  switch (type) {
    case "GET_BALANCE":
    case "GET_BTC_BALANCE":
    case "GET_ASSET_BALANCE":
    case "WEBLN_GET_BALANCE":
    case "RGB_GET_ASSET_BALANCE":
    case "RGB_GET_BTC_BALANCE":
    case "LIST_ASSETS":
    case "RGB_LIST_ASSETS":
    case "LIST_PAYMENTS":
    case "LIST_TRANSFERS":
    case "RGB_LIST_TRANSFERS":
    case "RGB_GET_TRANSFER_STATUS":
    case "RGB_SUBSCRIBE_EVENTS":
    case "LIST_CHANNELS":
      return "readWallet";
    case "WEBLN_REQUEST":
      return params?.method === "listPayments" ? "readWallet" : null;
    default:
      return null;
  }
}

/** Map a request type to the capability key gated by the per-origin method
 * allowlist. Returns null for read-only requests (see requiredReadCapability). */
function requiredCapability(type: string): string | null {
  switch (type) {
    case "REQUEST_PAYMENT":
    case "WEBLN_SEND_PAYMENT":
    case "WEBLN_LNURL_PAY":
    case "WEBLN_LNURL":
    case "LNURL_PAY":
    case "WEBLN_KEYSEND":
    case "REQUEST_ASSET_SEND":
    case "SEND_ASSET":
    case "PAY_RGB_INVOICE":
    case "RGB_LN_PAY_INVOICE":
    case "RGB_BURN_ASSET":
    case "RGB_GET_CONSIGNMENT":
      return "sendPayment";
    case "LNURL_WITHDRAW": // receives funds
    case "LNURL_CHANNEL": // receives inbound liquidity
    case "WEBLN_MAKE_INVOICE":
    case "REQUEST_INVOICE":
    case "CREATE_INVOICE":
    case "CREATE_RGB_INVOICE":
    case "RGB_LN_MAKE_INVOICE":
    case "RGB_CANCEL_RECEIVE":
      return "makeInvoice";
    case "RGB_ISSUE_ASSET":
      return "issueAsset";
    case "RGB_CREATE_INSTANT_OFFER":
    case "RGB_SIGN_INSTANT_OFFER":
    case "RGB_CANCEL_INSTANT_OFFER":
    case "RGB_BUY_INSTANT_OFFER":
    case "RGB_CREATE_REVERSE_SWAP":
      return "trade";
    case "SIGN_MESSAGE":
    case "WEBLN_SIGN_MESSAGE":
    case "WEBBTC_SIGN_MESSAGE":
    case "BITCOINWALLET_SIGN_MESSAGE":
    case "LNURL_AUTH": // signs a service challenge with a wallet-derived key
      return "signMessage";
    case "WEBBTC_SIGN_PSBT":
    case "WEBBTC_FINALIZE_PSBT":
    case "BITCOINWALLET_SIGN_PSBT":
    case "RGB_SIGN_PSBT":
      return "signPsbt";
    case "RGB_SIGN_MESSAGE":
      return "signMessage";
    case "WEBBTC_SEND_TRANSACTION":
    case "WEBBTC_BROADCAST_TX":
    case "BITCOINWALLET_SEND_BITCOIN":
    case "BITCOINWALLET_PUSH_PSBT":
    case "RGB_CREATE_UTXOS":
      return "sendBitcoin";
    case "NOSTR_GET_PUBLIC_KEY":
    case "NOSTR_GET_RELAYS":
    case "NOSTR_SIGN_EVENT":
    case "NOSTR_SIGN_SCHNORR":
    case "NOSTR_NIP04_ENCRYPT":
    case "NOSTR_NIP04_DECRYPT":
    case "NOSTR_NIP44_ENCRYPT":
    case "NOSTR_NIP44_DECRYPT":
      return "nostr";
    default:
      return null;
  }
}

/**
 * RLN refuses RGB HTLCs carrying less than this; the wallet-engine adapter
 * raises `amt_msat` to the floor when it builds the invoice, so the
 * confirmation must show the figure that will actually be encoded.
 */
const RGB_LN_MIN_HTLC_SATS = 3000;

/** window.rgb createUtxos() defaults — the wallet's own Create UTXOs dialog. */
const RGB_DAPP_UTXO_DEFAULT_NUM = 3;
const RGB_DAPP_UTXO_DEFAULT_SIZE = 3000;
/** Above this fee rate an allowance no longer skips the RGB send prompt. */
const MAX_AUTO_APPROVED_RGB_FEE_RATE = 100;

/** Re-check exact relay authority after approval and before rgb-lib can connect. */
async function assertRgbTransportHostPermissions(endpoints: string[]): Promise<void> {
  const missing: string[] = [];
  for (const url of rgbTransportHttpUrls(endpoints)) {
    if (!(await hasOriginPermission(url))) missing.push(new URL(url).origin);
  }
  if (missing.length > 0) {
    throw new Error("Missing host permission for " + [...new Set(missing)].join(", "));
  }
  // Resolve only after consent and immediately before forwarding to the adapter.
  await validateDappRgbTransportEndpoints(endpoints);
}

function isInsufficientBitcoinError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /insufficient (bitcoin )?funds|InsufficientBitcoin|not enough (bitcoin|btc|funds)/i.test(
    message,
  );
}

/** window.rgb Lightning methods need the RLN runtime — RGB-L1 has no node. */
function requireRgbLightning(protocol: ProtocolType): void {
  if (protocol !== "RGB_LN") {
    throw new Error(
      "RGB over Lightning is not supported by the connected RGB wallet (no Lightning node)",
    );
  }
}

/**
 * Each provider's enable() sends its own request type so the connect prompt
 * can name the provider; past the allowlist they are all one ENABLE request.
 * A bare ENABLE names none.
 */
const ENABLE_PROVIDERS: ReadonlyMap<string, ConnectProvider> = new Map([
  ["WEBLN_ENABLE", "webln"],
  ["WEBBTC_ENABLE", "webbtc"],
  ["RGB_ENABLE", "webrgb"],
]);

/**
 * Every request type a web page may send. Exported only so a unit test can pin
 * what it must never contain: no maker or swap route (see
 * tests/unit/webapp-allowlist.test.ts).
 */
export const VALID_WEBAPP_REQUEST_TYPES: ReadonlySet<string> = new Set([
  "ENABLE",
  "WEBLN_ENABLE",
  "WEBBTC_ENABLE",
  "RGB_ENABLE",
  "GET_NODE_INFO",
  "GET_INFO",
  "GET_ADDRESS",
  "GET_SUPPORTED_PROTOCOLS",
  "GET_ACTIVE_PROTOCOL",
  "GET_WALLET_STATE",
  "GET_BALANCE",
  "GET_BTC_BALANCE",
  "LIST_ASSETS",
  "GET_ASSET_BALANCE",
  "CREATE_INVOICE",
  "DECODE_INVOICE",
  "LIST_TRANSFERS",
  "REQUEST_PAYMENT",
  "REQUEST_INVOICE",
  "REQUEST_ASSET_SEND",
  "SEND_ASSET",
  "LIST_CHANNELS",
  "LIST_PAYMENTS",
  "NOSTR_GET_PUBLIC_KEY",
  "NOSTR_SIGN_EVENT",
  "NOSTR_SIGN_SCHNORR",
  "NOSTR_GET_RELAYS",
  "NOSTR_NIP04_ENCRYPT",
  "NOSTR_NIP04_DECRYPT",
  "NOSTR_NIP44_ENCRYPT",
  "NOSTR_NIP44_DECRYPT",
  "SIGN_MESSAGE",
  "WEBLN_GET_INFO",
  "WEBLN_GET_BALANCE",
  "WEBLN_REQUEST",
  "WEBLN_KEYSEND",
  "WEBLN_SEND_PAYMENT",
  "WEBLN_MAKE_INVOICE",
  "WEBLN_SIGN_MESSAGE",
  "WEBLN_VERIFY_MESSAGE",
  "WEBLN_LNURL",
  "WEBLN_LNURL_PAY",
  "VERIFY_MESSAGE",
  "WEBBTC_GET_INFO",
  "WEBBTC_GET_ADDRESS",
  "WEBBTC_SIGN_PSBT",
  "WEBBTC_SIGN_MESSAGE",
  "WEBBTC_FINALIZE_PSBT",
  "WEBBTC_BROADCAST_TX",
  "WEBBTC_SEND_TRANSACTION",
  "WEBBTC_SEND_PAYMENT",
  "BITCOINWALLET_CONNECT",
  "BITCOINWALLET_GET_ACCOUNTS",
  "BITCOINWALLET_GET_PUBLIC_KEY",
  "BITCOINWALLET_SIGN_MESSAGE",
  "BITCOINWALLET_SIGN_PSBT",
  "BITCOINWALLET_PUSH_PSBT",
  "BITCOINWALLET_SEND_BITCOIN",
  "LNURL_PAY",
  "LNURL_AUTH",
  "LNURL_WITHDRAW",
  "LNURL_CHANNEL",
  "RGB_GET_INFO",
  "RGB_GET_ADDRESS",
  "RGB_ISSUE_ASSET",
  "RGB_LIST_ASSETS",
  "RGB_GET_ASSET_BALANCE",
  "RGB_LIST_TRANSFERS",
  "RGB_GET_TRANSFER_STATUS",
  "RGB_DECODE_INVOICE",
  "RGB_GET_RECEIVED_MINT",
  "RGB_IS_ENABLED",
  "RGB_BURN_ASSET",
  "RGB_GET_CONSIGNMENT",
  "RGB_SUBSCRIBE_EVENTS",
  "RGB_UNSUBSCRIBE_EVENTS",
  "CREATE_RGB_INVOICE",
  "RGB_CREATE_UTXOS",
  "RGB_GET_BTC_BALANCE",
  "RGB_REFRESH",
  "RGB_CANCEL_RECEIVE",
  "RGB_GET_ASSET_METADATA",
  "RGB_SIGN_PSBT",
  "RGB_SIGN_MESSAGE",
  "PAY_RGB_INVOICE",
  "RGB_LN_MAKE_INVOICE",
  "RGB_LN_PAY_INVOICE",
  ...INSTANT_OFFER_REQUEST_TYPES,
  ...DAPP_SWAP_REQUEST_TYPES,
]);

/**
 * Validate the calling frame's origin. Mirrors Alby's posture: HTTPS by
 * default, `http://` only for `localhost` / `127.0.0.1` / `.onion`. A page
 * served from a public HTTP host has no transport authentication and must
 * never reach the dApp surface — origin spoofing or LAN MITM would
 * otherwise be enough to authorise wallet operations.
 *
 * The security origin is taken from `sender.origin` — the *real* origin of the
 * frame that sent the message (Chrome MV3) — never from `sender.tab.url`, which
 * always reflects the top-level tab. Using the tab URL would let a cross-origin
 * `<iframe>` embedded in an approved page inherit that page's standing approval,
 * spend allowance, and Nostr consent. Sub-frames are rejected outright since
 * origin is the entire trust anchor of the permission model.
 */
export function getWebAppSenderContext(sender?: chrome.runtime.MessageSender): {
  origin: string;
  domain: string;
} {
  // Reject sub-frames: only the top-level document may drive the dApp surface.
  if (sender?.frameId !== undefined && sender.frameId !== 0) {
    throw new Error("Sub-frame requests are not allowed");
  }

  // Prefer the frame's real security origin; fall back to the tab URL only when
  // `sender.origin` is unavailable (older Chrome) — safe here because the
  // frameId guard above has already excluded every non-top frame.
  const url = sender?.origin ?? sender?.tab?.url;
  if (!url) {
    throw new Error("Missing sender origin");
  }

  const parsed = new URL(url);
  if (parsed.protocol === "https:") {
    return { origin: parsed.origin, domain: parsed.host };
  }
  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".onion")) {
      return { origin: parsed.origin, domain: parsed.host };
    }
    throw new Error(`Insecure origin rejected: ${parsed.origin}`);
  }
  throw new Error(`Unsupported sender origin: ${parsed.protocol}`);
}

export function createBackgroundMessageHandlers(params: {
  protocolManager: ProtocolManager;
  saveActiveProtocol: (protocol: ProtocolType) => Promise<void>;
  isWalletLocked: () => Promise<boolean>;
  getWalletMnemonic: () => string | null;
  ensureAdapterConnected: (protocol: ProtocolType | null | undefined) => Promise<void>;
}): {
  handleWebAppRequest: (
    requestData: Record<string, unknown> & {
      domain?: string;
      origin?: string;
      requestedOrigin?: string;
      dappQueue?: DappQueueLocation;
    },
  ) => Promise<unknown>;
  handleConfirmationResponse: (data: {
    approved: boolean;
    requestId: string;
    responseData?: Record<string, unknown>;
  }) => Promise<{ success: boolean; error?: string }>;
} {
  const { protocolManager, isWalletLocked, getWalletMnemonic, ensureAdapterConnected } = params;
  ensureConfirmationLifecycleRegistered();

  /**
   * Best-effort lookup of the wallet's active Bitcoin network for on-chain
   * address derivation (window.bitcoin / BIP-322): live adapters first, then
   * the persisted per-protocol config. Only returns undefined (treated as
   * mainnet downstream) when nothing is connected AND nothing is stored —
   * a signet wallet whose adapters are disconnected must not silently hand
   * mainnet-derived accounts to a dApp.
   */
  async function getActiveBitcoinNetwork(): Promise<string | undefined> {
    try {
      const active = protocolManager.getActiveAdapter();
      const info = await active.getConnectionInfo();
      if (info?.network) return info.network;
    } catch {
      /* fall through */
    }
    for (const p of protocolManager.getSupportedProtocols()) {
      try {
        const a = protocolManager.getAdapter(p);
        if (!a.isConnected()) continue;
        const info = await a.getConnectionInfo();
        if (info?.network) return info.network;
      } catch {
        /* try next */
      }
    }
    return await getStoredBitcoinNetwork();
  }

  /** Persisted-config fallback: the network the user configured, active protocol first. */
  async function getStoredBitcoinNetwork(): Promise<string | undefined> {
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      const protocols = stored?.[STORAGE_KEYS.PROTOCOLS] as
        Record<string, { network?: unknown } | undefined> | undefined;
      if (!protocols) return undefined;

      const entries: Array<{ key: string; protocol: WalletAccountProtocol }> = [
        { key: "spark", protocol: "SPARK" },
        { key: "arkade", protocol: "ARKADE" },
        { key: "liquid", protocol: "LIQUID" },
        { key: "rgbL1", protocol: "RGB_L1" },
        { key: "rgb", protocol: "RGB" },
      ];
      const active = protocolManager.getActiveProtocol();
      const activeKey =
        active === "RGB_LN" ? "rgb" : active === "RGB_L1" ? "rgbL1" : active?.toLowerCase();
      const ordered = activeKey
        ? [
            ...entries.filter((e) => e.key === activeKey),
            ...entries.filter((e) => e.key !== activeKey),
          ]
        : entries;

      for (const { key, protocol } of ordered) {
        const network = protocols[key]?.network;
        // Only honor an explicitly stored network — never fabricate a
        // per-protocol default here, that would reintroduce the mainnet bias.
        if (typeof network === "string" && network) {
          return sanitizeAccountNetwork(protocol, network);
        }
      }
    } catch {
      /* fall through */
    }
    return undefined;
  }

  /**
   * Resolve the RGB-capable adapter for the window.rgb dApp surface. RGB_L1
   * (node-less wasm) and RGB_LN (RLN node) are mutually exclusive runtimes:
   * prefer whichever is already connected, then try connecting either. The
   * generic active-adapter fallback is wrong here — window.rgb must never
   * land on SPARK/ARKADE.
   */
  async function getRgbDappAdapter(): Promise<{
    adapter: ReturnType<ProtocolManager["getAdapter"]>;
    protocol: ProtocolType;
  }> {
    const candidates = ["RGB_L1", "RGB_LN"] as ProtocolType[];
    for (const connectFirst of [false, true]) {
      for (const protocol of candidates) {
        try {
          if (connectFirst) await ensureAdapterConnected(protocol);
          const adapter = protocolManager.getAdapter(protocol);
          if (adapter.isConnected()) return { adapter, protocol };
        } catch {
          /* not registered / connect failed — try the next candidate */
        }
      }
    }
    throw new Error("No RGB wallet is connected");
  }

  async function rgbReverseMaker(
    rgb: Awaited<ReturnType<typeof getRgbDappAdapter>>,
  ): Promise<string> {
    if (rgb.protocol !== "RGB_L1" || !(await supportsRgbHtlcWallet(rgb.adapter))) {
      throw new ProviderRequestError(
        "The connected wallet cannot claim an RGB swap",
        "METHOD_NOT_SUPPORTED",
      );
    }
    const makerUrl = await resolveMakerV2Url();
    try {
      await assertMakerAccountEnvironment(makerUrl, "RGB_L1");
    } catch {
      throw new ProviderRequestError(
        "The swap maker and RGB account need a matching network",
        "METHOD_NOT_SUPPORTED",
      );
    }
    return makerUrl;
  }

  /**
   * Adapter that owns `assetId` on the generic dApp surface. An RGB asset id
   * belongs to whichever RGB runtime is connected — RGB_L1 (node-less wasm) or
   * RGB_LN (RLN node) — never to the active SPARK/ARKADE adapter, which would
   * fail the lookup with "Asset not found".
   */
  function adapterForAssetId(
    assetId: string | undefined,
    fallback: ReturnType<ProtocolManager["getAdapter"]>,
  ): ReturnType<ProtocolManager["getAdapter"]> {
    if (typeof assetId !== "string" || !assetId.startsWith("rgb:")) return fallback;
    for (const protocol of ["RGB_L1", "RGB_LN"] as ProtocolType[]) {
      try {
        const candidate = protocolManager.getAdapter(protocol);
        if (candidate.isConnected()) return candidate;
      } catch {
        /* not registered — try the other RGB runtime */
      }
    }
    throw new Error("No RGB wallet is connected");
  }

  async function ensureWalletUnlockedForDapp(
    origin: string,
    domain: string | undefined,
    reason?: string,
  ): Promise<{ mnemonic: string; walletAuthority: AbortSignal }> {
    const existingAuthority = getDappWalletAuthority();
    let mnemonic = getWalletMnemonic();
    // The background deadline is authoritative. A stale in-memory mnemonic must
    // never turn an expired session into an implicit unlock.
    if (mnemonic && !(await isWalletLocked())) {
      existingAuthority.throwIfAborted();
      return { mnemonic, walletAuthority: existingAuthority };
    }

    const approved = await showDappConfirmation(
      {
        type: "UNLOCK_WALLET",
        domain: domain || "Unknown Origin",
        params: reason ? { reason } : {},
      },
      origin,
    );

    if (!approved) {
      throw new Error("Wallet unlock cancelled or denied.");
    }

    await chrome.storage.local.set({
      [STORAGE_KEYS.LAST_ACTIVITY_TIME]: Date.now(),
    });

    mnemonic = getWalletMnemonic();
    if (!mnemonic) throw new Error("Wallet is locked");
    return { mnemonic, walletAuthority: getDappWalletAuthority() };
  }

  /**
   * A connect call during a back-off is refused with CONNECT_BACKOFF and no
   * prompt, whatever triggered it on the page. Only expiry or the user
   * clearing it from Settings → Connected sites lets the prompt open again.
   */
  async function assertConnectBackoffAllowsRetry(scope: ConnectScope): Promise<void> {
    const reason = await getConnectBackoff(scope);
    if (reason) throw connectBackoffError(reason);
  }

  /** Every provider records an unapproved connect prompt the same way. */
  async function rejectUnansweredConnect(
    scope: ConnectScope,
    outcome: { closed?: boolean; timedOut?: boolean },
  ): Promise<never> {
    if (outcome.closed) {
      // Not a denial, but a page calling in a loop must not reopen the window
      // each time it is closed.
      await recordConnectClosed(scope);
      throw popupClosedError();
    }
    if (outcome.timedOut) {
      await recordConnectTimeout(scope);
      throw new ProviderRequestError(
        "Website connection request timed out",
        "CONNECTION_TIMED_OUT",
      );
    }
    await recordConnectRejection(scope);
    throw new Error("Website connection cancelled by user");
  }

  /**
   * The Nostr connect prompt (with the Reasonable / Ask-every-time presets).
   * For a new origin an approval also connects it; for an origin already
   * connected through WebLN/WebBTC it only records the chosen Nostr preset and
   * leaves the existing method allowlist alone. Any answer other than approval
   * is remembered for a while and concurrent calls share one prompt, so a
   * client that retries on failure cannot loop it.
   */
  async function promptNostrConnect(
    origin: string,
    domain: string | undefined,
    alreadyConnected: boolean,
    dappQueue?: DappQueueLocation,
  ): Promise<void> {
    const scope: ConnectScope = { provider: "nostr", origin };
    await assertConnectBackoffAllowsRetry(scope);
    return coalesceConnectPrompt(origin, async () => {
      const unlockRequired = await isWalletLocked();
      const outcome = await showDappConfirmationDetailed(
        {
          type: "CONNECT_WEBAPP",
          domain: domain || "Unknown Origin",
          params: {
            origin,
            nostr: true,
            // A Nostr connect grants Nostr only: no wallet access to choose.
            nostrOnly: true,
            unlockRequired,
            provider: "nostr",
            dappQueue,
          },
        },
        origin,
      );
      const { approved, data } = outcome;
      if (!approved || outcome.closed) await rejectUnansweredConnect(scope, outcome);
      await clearConnectRejection(scope);
      // Wallet access needs the wallet connect (webln/webbtc enable()).
      if (!alreadyConnected) await approveWebAppOrigin(origin, NOSTR_ONLY_CAPABILITIES);
      // Without an explicit "reasonable" choice every Nostr request asks.
      const preset: NostrConsentPreset =
        data?.nostrPreset === "reasonable" ? "reasonable" : "paranoid";
      await setNostrConsentPreset(origin, preset, activeNostrPubkey(getWalletMnemonic()));
    });
  }

  /**
   * The WebLN/WebBTC/window.bitcoin connect prompt. One prompt per origin at a
   * time, and a denial, a timed-out or a closed prompt holds back the next one
   * (as for Nostr), so a page calling enable() in a loop cannot stack windows.
   */
  async function promptWebAppConnect(
    origin: string,
    domain: string | undefined,
    provider: ConnectProvider | undefined,
    dappQueue?: DappQueueLocation,
  ): Promise<void> {
    const scope: ConnectScope = { provider: "webapp", origin };
    await assertConnectBackoffAllowsRetry(scope);
    let prompted = false;
    const prompt = () =>
      coalesceConnectPrompt(origin, async () => {
        prompted = true;
        await promptWebAppConnectOnce();
      });
    await prompt();
    // Joined a Nostr connect prompt for this origin, which grants no wallet access.
    if (!prompted && !(await isWalletConnectedOrigin(origin))) await prompt();

    async function promptWebAppConnectOnce(): Promise<void> {
      if (await isWalletConnectedOrigin(origin)) return;
      const unlockRequired = await isWalletLocked();
      const outcome = await showDappConfirmationDetailed(
        {
          type: "CONNECT_WEBAPP",
          domain: domain || "Unknown Origin",
          params: { origin, unlockRequired, provider, dappQueue },
        },
        origin,
      );
      const { approved, data } = outcome;
      if (!approved || outcome.closed) await rejectUnansweredConnect(scope, outcome);
      await clearConnectRejection(scope);
      // `methods` is present only when the user picked Custom access on the
      // connect screen; undefined means full access (backwards compatible).
      // An origin connected only for Nostr gets the chosen wallet access too.
      await approveWebAppOrigin(origin, walletConnectMethods(data));
    }
  }

  async function handleWebAppRequest(
    requestData: Record<string, unknown> & {
      domain?: string;
      origin?: string;
      requestedOrigin?: string;
      dappQueue?: DappQueueLocation;
    },
  ): Promise<unknown> {
    const requestType = requestData.type as string;
    const enableProvider = ENABLE_PROVIDERS.get(requestType);
    const type = enableProvider ? "ENABLE" : requestType;
    const params = requestData.params as Record<string, unknown>;
    const { domain, origin, requestedOrigin, dappQueue } = requestData;

    if (!origin) {
      throw new Error("Unable to determine request origin");
    }

    // Dev-only request trace (console stripped in prod). Makes a failing
    // webln/LNURL path show which request + origin hit the background.
    log.info(`[WebApp] ${type} from ${origin}`);

    // Block-list — a user-blocked origin is rejected outright, before any
    // validation, consent prompt, or wallet access.
    if (await isBlockedWebAppOrigin(origin)) {
      const { shouldNotify } = await recordBlockedWebAppAttempt(origin, type);
      if (shouldNotify && chrome.notifications?.create) {
        chrome.notifications.create({
          type: "basic",
          iconUrl: chrome.runtime.getURL("icons/icon128.png"),
          title: await translateNotificationText("Blocked site tried to connect"),
          message: await translateNotificationText(
            "{{domain}} requested wallet access. Unblock it in Settings > Connected Apps if this was expected.",
            { domain: domain || origin },
          ),
        });
      }
      throw new Error("This site has been blocked from connecting to the wallet.");
    }

    if (!VALID_WEBAPP_REQUEST_TYPES.has(requestType)) {
      throw new Error(`Unknown request type: ${type}`);
    }

    // Per-type parameter shape + safety validation. Throws ValidationError
    // (TypeError subclass) on bad input — runs BEFORE any consent prompt
    // or downstream call so a malformed payload can't surface a confusing
    // confirmation popup or hit funds-handling code with garbage.
    validateWebappRequestParams(type, params);

    // Companion permissions belong to this pairing. No local signer or adapter
    // may service a request from an origin attached to a remote-only account.
    const phone = await getPairedPhone();
    if (phone) {
      const grant = await getPhoneGrant(phone.client, origin);
      if (type === "ENABLE") {
        if (requestedOrigin && requestedOrigin !== origin) throw new Error("Origin mismatch");
        if (!grant) {
          const scope: ConnectScope = { provider: "phone", client: phone.client, origin };
          await assertConnectBackoffAllowsRetry(scope);
          await coalesceConnectPrompt(`phone:${phone.client}:${origin}`, async () => {
            if (await getPhoneGrant(phone.client, origin)) return;
            const confirmation = await showDappConfirmationDetailed(
              {
                type: "CONNECT_WEBAPP",
                domain: domain || origin,
                params: { origin, phoneClient: phone.client, provider: enableProvider, dappQueue },
              },
              origin,
            );
            if (confirmation.closed || confirmation.timedOut) {
              await rejectUnansweredConnect(scope, confirmation);
            }
            if (!confirmation.approved) {
              await recordConnectRejection(scope);
              throw new ProviderRequestError(
                "Website connection cancelled by user",
                "USER_REJECTED",
              );
            }
            const methods = extractGrantedMethods(confirmation.data);
            await approvePhoneOrigin(
              phone.client,
              origin,
              !methods || methods.includes("sendPayment"),
            );
            await clearConnectRejection(scope);
          });
        }
        return { enabled: true, origin, protocols: { RGB_L1: true }, activeProtocol: "RGB_L1" };
      }
      if (!grant) throw new Error("Website is not connected. Call rgb.enable() first.");
      if (type === "RGB_GET_INFO")
        return {
          ready: true,
          network: phone.network,
          protocol: "RGB_L1",
          methods: grant.send ? ["enable", "getInfo", "sendAsset"] : ["enable", "getInfo"],
        };
      if (type === "PAY_RGB_INVOICE" && grant.send) {
        if (params.feeRate != null || params.fee_rate != null) {
          throw new ProviderRequestError(
            "Rate sets and displays the fee rate on the phone.",
            "INVALID_PARAMS",
          );
        }
        const payment = await payPhoneInvoice(String(params.invoice), origin, phone.client);
        if (payment.status === "succeeded") return { txid: payment.txid };
        if (payment.status === "pending")
          throw new Error("Payment outcome pending. Check Rate before retrying.");
        throw new Error(payment.message || "Rate did not authorize the payment.");
      }
      throw new ProviderRequestError(
        "This operation is unavailable with the paired phone.",
        "METHOD_NOT_SUPPORTED",
      );
    }

    // Inspecting which protocols a user has installed/connected is a
    // privileged read — only pages the user has explicitly approved via
    // `enable()` can do this. Changing the active protocol is not exposed to
    // websites at all; only the wallet UI may do that.
    // Without this gate, any page could fingerprint the user's wallet
    // configuration silently. The node-info and address reads belong here
    // too: they answer before the general approval gate below, and
    // getAddress's `protocol` selector would otherwise enumerate accounts.
    if (
      type === "GET_SUPPORTED_PROTOCOLS" ||
      type === "GET_ACTIVE_PROTOCOL" ||
      type === "GET_WALLET_STATE" ||
      type === "GET_NODE_INFO" ||
      type === "GET_INFO" ||
      type === "GET_ADDRESS" ||
      type === "WEBLN_GET_INFO" ||
      type === "WEBBTC_GET_INFO" ||
      type === "WEBBTC_GET_ADDRESS"
    ) {
      if (!(await isWalletConnectedOrigin(origin))) {
        throw new Error("Website is not connected. Call webln.enable() or webbtc.enable() first.");
      }
    }

    if (type === "GET_SUPPORTED_PROTOCOLS") {
      return protocolManager.getSupportedProtocols();
    }

    const explicitConnect = type === "ENABLE" || type === "BITCOINWALLET_CONNECT";
    if ((explicitConnect || type.startsWith("NOSTR_")) && !getWalletMnemonic()) {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.FIRST_TIME_SETUP);
      if (stored[STORAGE_KEYS.FIRST_TIME_SETUP] !== true) {
        throw new ProviderRequestError("Set up a wallet before connecting this site.", "NO_WALLET");
      }
    }
    // No Nostr account: refuse before any connect prompt or signing.
    if (type.startsWith("NOSTR_") && (await isNostrIdentityRemoved())) {
      throw nostrAccountRemovedError();
    }
    if (type === "GET_ACTIVE_PROTOCOL") {
      return protocolManager.getActiveProtocol();
    }

    if (type === "GET_WALLET_STATE") {
      const protocols: Record<string, boolean> = {};
      for (const p of protocolManager.getSupportedProtocols()) {
        try {
          protocols[p] = protocolManager.getAdapter(p).isConnected();
        } catch {
          protocols[p] = false;
        }
      }
      return { protocols, activeProtocol: protocolManager.getActiveProtocol() };
    }

    if (
      type === "ENABLE" ||
      type === "GET_NODE_INFO" ||
      type === "GET_INFO" ||
      type === "GET_ADDRESS" ||
      type === "WEBLN_GET_INFO" ||
      type === "WEBBTC_GET_INFO" ||
      type === "WEBBTC_GET_ADDRESS"
    ) {
      if (type === "ENABLE") {
        if (requestedOrigin && requestedOrigin !== origin) {
          throw new Error("Origin mismatch for website connection request");
        }

        if (!(await isWalletConnectedOrigin(origin))) {
          await promptWebAppConnect(origin, domain, enableProvider, dappQueue);
        }

        const locked = await isWalletLocked();
        if (locked) {
          const approved = await showDappConfirmation(
            { type: "UNLOCK_WALLET", domain: domain || "Unknown Origin", params: {} },
            origin,
          );

          if (!approved) {
            throw new Error("Wallet unlock cancelled or denied.");
          }

          await chrome.storage.local.set({
            [STORAGE_KEYS.LAST_ACTIVITY_TIME]: Date.now(),
          });
        }

        // Return which protocols are connected so the webapp can adapt
        const protocols: Record<string, boolean> = {};
        for (const p of protocolManager.getSupportedProtocols()) {
          try {
            protocols[p] = protocolManager.getAdapter(p).isConnected();
          } catch {
            protocols[p] = false;
          }
        }

        return {
          enabled: true,
          origin,
          protocols,
          activeProtocol: protocolManager.getActiveProtocol(),
        };
      }

      // Answer from the wallet used by sites only, never from another account.
      const adapter = await connectedSiteWalletAdapter(
        protocolManager,
        ensureAdapterConnected,
        (err) => log.warn("[WebApp] Site wallet connect:", (err as Error)?.message ?? err),
      );

      if (type === "GET_NODE_INFO" || type === "GET_INFO") {
        return await adapter.getNodeInfo();
      }

      if (type === "WEBLN_GET_INFO") {
        const nodeInfo = await adapter.getNodeInfo();
        const methods = [
          "enable",
          "getInfo",
          "sendPayment",
          "makeInvoice",
          "signMessage",
          "verifyMessage",
          "lnurl",
          "request",
          "getBalance",
        ];
        if (typeof adapter.payKeysend === "function") {
          methods.push("keysend");
        }
        return {
          node: {
            alias: (nodeInfo.alias as string) || "KaleidoSwap Extension Node",
            pubkey: ((nodeInfo.pubkey || nodeInfo.node_pubkey) as string) || "",
            color: (nodeInfo.color as string) || "black",
          },
          methods,
        };
      }

      if (type === "GET_ADDRESS" || type === "WEBBTC_GET_ADDRESS") {
        // Optional `protocol`: address for a specific account (a swap dApp
        // paying out to Liquid needs a Liquid address even when Spark is the
        // active network). Never switches the active protocol.
        const requested = params?.protocol;
        if (requested !== undefined) {
          if (typeof requested !== "string") throw new Error("protocol must be a string");
          const supported = protocolManager.getSupportedProtocols();
          if (!supported.includes(requested as ProtocolType)) {
            throw new Error(`${requested} is not enabled in this wallet`);
          }
          await ensureAdapterConnected(requested as ProtocolType).catch((err) =>
            log.warn("[WebApp] Requested-protocol connect:", err?.message ?? err),
          );
          const target = protocolManager.getAdapter(requested as ProtocolType);
          if (!target.isConnected()) throw new Error(`${requested} account is not connected`);
          if (type === "WEBBTC_GET_ADDRESS") {
            return await getSiteAccountOnchainAddress(protocolManager, requested as ProtocolType);
          }
          return await target.getReceiveAddress();
        }
        if (type === "WEBBTC_GET_ADDRESS") {
          return await getSiteOnchainAddress(protocolManager, ensureAdapterConnected);
        }
        return await adapter.getReceiveAddress();
      }

      if (type === "WEBBTC_GET_INFO") {
        const nodeInfo = await adapter.getNodeInfo();
        const connectionInfo = await adapter.getConnectionInfo();
        return {
          node: {
            alias: (nodeInfo.alias as string) || "KaleidoSwap Extension Node",
            pubkey: ((nodeInfo.pubkey || nodeInfo.node_pubkey) as string) || "",
          },
          network: connectionInfo.network || "mainnet",
          methods: [
            "enable",
            "getInfo",
            "getAddress",
            "sendPayment",
            "signMessage",
            "finalizePsbt",
            "broadcastTransaction",
            ...(typeof (adapter as unknown as { signPsbt?: unknown }).signPsbt === "function"
              ? ["signPsbt"]
              : []),
            ...(typeof adapter.sendBtcOnchain === "function" ? ["sendTransaction"] : []),
          ],
        };
      }
    }

    // window.bitcoin (Bitcoin Wallet Standard) connect — like ENABLE, but
    // returns the wallet's on-chain accounts. Handled before the approval gate
    // because it is itself the approval step.
    if (type === "BITCOINWALLET_CONNECT") {
      if (requestedOrigin && requestedOrigin !== origin) {
        throw new Error("Origin mismatch for website connection request");
      }
      if (!(await isWalletConnectedOrigin(origin))) {
        await promptWebAppConnect(origin, domain, "webbtc", dappQueue);
      }
      if (await isWalletLocked()) {
        const approved = await showDappConfirmation(
          { type: "UNLOCK_WALLET", domain: domain || "Unknown Origin", params: {} },
          origin,
        );
        if (!approved) throw new Error("Wallet unlock cancelled or denied.");
        await chrome.storage.local.set({ [STORAGE_KEYS.LAST_ACTIVITY_TIME]: Date.now() });
      }
      const mnemonic = getWalletMnemonic();
      if (!mnemonic) throw new Error("Wallet is locked");
      const network = await getActiveBitcoinNetwork();
      const accounts = deriveOnchainAccounts(mnemonic, network);
      return {
        accounts: [accounts.p2wpkh.address, accounts.p2tr.address],
        address: accounts.p2wpkh.address,
        publicKey: accounts.p2wpkh.publicKey,
        network: network || "mainnet",
      };
    }

    // Whether this page may use window.rgb without enable(), e.g. after a
    // reload. Answers only for the asking origin and never prompts.
    if (type === "RGB_IS_ENABLED") {
      return { enabled: await isWalletConnectedOrigin(origin) };
    }

    if (!(await isApprovedWebAppOrigin(origin))) {
      // NIP-07 has no enable() step — nostr clients (Snort, Iris, Coracle, …)
      // call window.nostr.* directly. Match Alby: the first nostr call triggers
      // the connect-consent prompt itself instead of rejecting with
      // "call enable() first". The user still explicitly approves (no silent
      // pubkey disclosure) and the origin is remembered. WebLN/WebBTC keep the
      // explicit enable() gate their specs require.
      if (type.startsWith("NOSTR_")) {
        // A denial is remembered for a while and concurrent calls share one
        // prompt, so a client that retries on failure cannot loop it.
        await promptNostrConnect(origin, domain, false, dappQueue);
      } else {
        throw new Error("Website is not connected. Call webln.enable() or webbtc.enable() first.");
      }
    }
    // An origin connected only for Nostr has no wallet access.
    if (!type.startsWith("NOSTR_") && !(await isWalletConnectedOrigin(origin))) {
      throw new Error("Website is not connected. Call webln.enable() or webbtc.enable() first.");
    }
    const readCap = requiredReadCapability(type, params);
    if (readCap && !(await isMethodAllowed(origin, readCap))) {
      throw new Error(`This site is not permitted to use "${readCap}".`);
    }

    // Per-method permission gate: a request mapped to a capability outside the
    // origin's granted list is rejected before any prompt or adapter call.
    const webbtcPayment =
      type === "WEBBTC_SEND_PAYMENT"
        ? resolveWebbtcPaymentRequest(params.paymentRequest as string)
        : undefined;
    const requiredCap = webbtcPayment
      ? webbtcPayment.kind === "lightning"
        ? "sendPayment"
        : "sendBitcoin"
      : requiredCapability(type);
    let originAuthority = requiredCap ? getDappOriginAuthority(origin) : undefined;
    if (requiredCap && !(await isMethodAllowed(origin, requiredCap))) {
      throw new Error(`This site is not permitted to use "${requiredCap}".`);
    }
    // An origin approved through WebLN/WebBTC (or before presets existed) has
    // never been asked about Nostr. Its first NOSTR_* call gets the Nostr
    // connect prompt; consent is only ever written from that explicit answer.
    if (type.startsWith("NOSTR_") && !(await hasNostrPosture(origin))) {
      await promptNostrConnect(origin, domain, true, dappQueue);
      // The connect response may have installed this request's first preset.
      if (requiredCap) originAuthority = getDappOriginAuthority(origin);
    }
    // Lock state is checked after origin/capability authorization but before any
    // confirmation, allowance reservation, signing, or adapter call. Spending
    // allowances may skip the transaction prompt; they must never skip unlock.
    const unlocked = requiredCap
      ? await ensureWalletUnlockedForDapp(
          origin,
          domain,
          type.startsWith("NOSTR_") ? "nostr" : undefined,
        )
      : undefined;
    const authority: DappAuthority | undefined =
      originAuthority && unlocked ? [originAuthority, unlocked.walletAuthority] : undefined;

    async function runWithAuthority<T>(operation: () => T): Promise<Awaited<T>> {
      assertDappAuthorityCurrent(authority);
      if (!requiredCap || !(await hasDappAuthority(origin!, requiredCap))) {
        throw new DappAuthorityChangedError("Website permissions changed. Retry the request.");
      }
      if ((await isWalletLocked()) || !unlocked || getWalletMnemonic() !== unlocked.mnemonic) {
        throw new DappAuthorityChangedError("The wallet session changed. Retry the request.");
      }
      // Mutations invalidate the signal synchronously. Invoke the sink in this
      // continuation so no lock or grant change can interleave after the check.
      assertDappAuthorityCurrent(authority);
      return await operation();
    }

    const showUserConfirmation = (data: ConfirmationRequest) =>
      runWithAuthority(() =>
        showDappConfirmation({ ...data, params: { ...data.params, dappQueue } }, origin, authority),
      );

    if (type.startsWith("NOSTR_")) {
      if (!unlocked || !authority) throw new Error("Wallet is locked");
      return handleNostrRequest({
        type,
        params,
        origin,
        domain,
        getWalletMnemonic,
        authority,
        runWithAuthority,
        dappQueue: requestData.dappQueue,
      });
    }

    // LNURL-auth derives its linking key purely from the wallet mnemonic and the
    // webln.lnurl dispatcher only decodes+routes — none of these need a connected
    // protocol adapter. Handle them before the active-adapter gate below, or they
    // fail with "No active protocol set" on a wallet with no protocol connected.
    // (Pay/withdraw sub-paths still go through protocolManager, which enforces a
    // connected adapter where it's actually required.)
    if (type === "WEBLN_LNURL" || type === "LNURL_PAY" || type === "LNURL_AUTH") {
      return await handleLnurlRequest();
    }

    async function handleLnurlRequest(): Promise<unknown> {
      switch (type) {
        case "LNURL_PAY":
        case "WEBLN_LNURL": {
          // Dispatcher for the spec-mandated `webln.lnurl(string)` call.
          // We don't know up-front whether the LNURL is a pay/withdraw/
          // auth/channel request — resolve it once and route by tag.
          const safeOrigin: string = origin!; // checked at function entry
          const input = params.lnurl as string;
          const normalized = normalizeLnurlInput(input);
          // Lightning addresses are always payRequest.
          if (normalized.kind === "lightning-address") {
            return await dispatchLnurlPay(input);
          }
          // For raw bech32 LNURLs, peek the tag.
          const decoded = decodeLnurlBech32(input);
          const peekUrl = new URL(decoded);
          // login URLs encode the tag in their query string.
          if (peekUrl.searchParams.get("tag") === "login") {
            return await handleWebAppRequest({
              type: "LNURL_AUTH",
              params: { lnurl: input },
              domain,
              origin,
            });
          }
          await assertPublicLnurlHost(decoded);
          const peek = await fetch(decoded, { redirect: "error", credentials: "omit" });
          const peekData = await peek.json().catch(() => ({}));
          switch (peekData.tag) {
            case "payRequest":
              return await dispatchLnurlPay(input);
            case "withdrawRequest":
              return await handleWebAppRequest({
                type: "LNURL_WITHDRAW",
                params: { lnurl: input, amount: params.amount },
                domain,
                origin,
              });
            case "login":
              return await handleWebAppRequest({
                type: "LNURL_AUTH",
                params: { lnurl: input },
                domain,
                origin,
              });
            case "channelRequest":
              return await handleWebAppRequest({
                type: "LNURL_CHANNEL",
                params: { lnurl: input, private: params.private },
                domain,
                origin,
              });
            default:
              // The response came from a page-chosen URL: don't echo any of it.
              throw new Error("Unsupported LNURL tag: unknown");
          }

          async function dispatchLnurlPay(lnurlOrAddress: string) {
            const resolved = await resolveLnurlPayParams(lnurlOrAddress);
            const amountSats = params.amount
              ? Number(params.amount)
              : Math.floor(resolved.params.min / 1000);
            const result = await requestLnurlPayInvoice(
              resolved,
              amountSats,
              params.comment as string | undefined,
            );
            await assertSitePayableInvoice(protocolManager, result.paymentRequest);
            const invoiceDetails = await decodeInvoiceWithFallback(
              protocolManager,
              result.paymentRequest,
            );
            assertBitcoinOnlyInvoice(invoiceDetails);
            // Pay the verified invoice — descriptionHash & amount have
            // already been checked inside requestLnurlPayInvoice.
            const allowanceSats = Math.ceil(result.amountMsat / 1000);
            const reservation = await reserveLightningSpend(
              safeOrigin,
              allowanceSats,
              lightningFeeCapSats({
                protocol: protocolManager.getActiveProtocol(),
                invoice: result.paymentRequest,
              }),
            );
            if (!reservation.reserved) {
              const confirmed = await showUserConfirmation({
                type: "WEBLN_SEND_PAYMENT",
                domain: domain || "Unknown Origin",
                params: {
                  invoice: result.paymentRequest,
                  amount: result.amountMsat,
                  amountMsat: result.amountMsat,
                  amountSats: allowanceSats,
                  description: resolved.params.description || "No description",
                  destination: resolved.params.domain || "Unknown",
                  layer: protocolManager.getActiveProtocol() ?? undefined,
                  allowance: reservation.hasAllowance
                    ? { assetId: BTC_ALLOWANCE_ASSET, remaining: reservation.remaining }
                    : undefined,
                },
              });
              if (!confirmed) throw new Error("Payment cancelled by user");
            }
            const { feeCapSats } = reservation;
            const payment = await executeSiteLightningPayment({
              manager: protocolManager,
              scope: safeOrigin,
              reservation,
              amountSats: allowanceSats,
              invoice: result.paymentRequest,
              invoicePaymentHash: invoiceDetails.paymentHash || invoiceDetails.payment_hash,
              send: () =>
                runWithAuthority(() =>
                  protocolManager.sendPayment({
                    invoice: result.paymentRequest,
                    ...(feeCapSats === undefined ? {} : { maxFeeSats: feeCapSats }),
                  }),
                ),
            });
            return {
              preimage: payment.preimage,
              paymentRequest: result.paymentRequest,
              successAction: result.successAction,
            };
          }
        }

        case "LNURL_AUTH": {
          const resolved = await resolveLnurlAuth(params.lnurl as string);
          // The header names the requesting site; params.domain is the
          // service the login is for (and the host the popup grants).
          const confirmed = await showUserConfirmation({
            type: "LNURL_AUTH",
            domain: domain || "Unknown Origin",
            params: { domain: resolved.host, k1: resolved.k1 },
          });
          if (!confirmed) throw new Error("LNURL-auth cancelled by user");
          const mnemonic = getWalletMnemonic();
          if (!mnemonic) throw new Error("Wallet is locked");
          // Per LUD-04: derive a per-domain linking key so the wallet's
          // identity is unlinkable across services. NEVER reuse the
          // wallet's Nostr/identity key for LNURL-auth.
          return await runWithAuthority(async () => {
            const linking = deriveLnurlAuthKey(mnemonic, resolved.host);
            await performLnurlAuth(resolved, hexToBytes(linking.privateKey));
            return { success: true, key: linking.publicKey };
          });
        }
      }
    }

    // window.rgb read surface + event subscriptions. Handled before the
    // generic active-adapter resolution: getInfo() must answer `ready: false`
    // (not throw) when no RGB wallet is connected, and none of these may fall
    // back to a non-RGB adapter.
    if (type === "RGB_GET_INFO") {
      let ready = false;
      let protocol: ProtocolType | null = null;
      let network: string | undefined;
      let issueSchemas: string[] = [];
      let supportsDecode = false;
      let supportsCreateUtxos = false;
      let supportsBtcBalance = false;
      let ext: Partial<RgbL1DappExtensions> & { failRgbTransfers?: unknown } = {};
      let supportsInstantOffers = false;
      let supportsReverseSwaps = false;
      let supportsMintReceipts = false;
      let supportsBurns = false;
      try {
        const rgb = await getRgbDappAdapter();
        ready = true;
        protocol = rgb.protocol;
        const supportsNia =
          typeof (rgb.adapter as { issueAssetNia?: unknown }).issueAssetNia === "function";
        issueSchemas = [
          ...(supportsNia ? ["nia"] : []),
          ...(rgb.protocol === "RGB_L1" ? await collectibleIssueSchemas(rgb.adapter) : []),
        ];
        supportsDecode = typeof rgb.adapter.decodeRgbInvoice === "function";
        supportsCreateUtxos = typeof rgb.adapter.createRgbUtxos === "function";
        supportsBtcBalance = typeof rgb.adapter.getRgbDetailedBalance === "function";
        ext = rgb.adapter as typeof ext;
        const offers = rgb.adapter as { supportsInstantOffers?: () => Promise<boolean> };
        supportsInstantOffers =
          rgb.protocol === "RGB_L1" &&
          typeof offers.supportsInstantOffers === "function" &&
          (await offers.supportsInstantOffers().catch(() => false));
        supportsReverseSwaps = Boolean(await rgbReverseMaker(rgb).catch(() => null));
        const mints = rgb.adapter as RgbMintReceiptWallet;
        supportsMintReceipts =
          rgb.protocol === "RGB_L1" &&
          (typeof mints.supportsMintReceipts === "function"
            ? await mints.supportsMintReceipts().catch(() => false)
            : typeof mints.getReceivedMintForInvoice === "function");
        const burnWallet = rgb.adapter as RgbBurnWallet;
        supportsBurns =
          rgb.protocol === "RGB_L1" &&
          (typeof burnWallet.supportsBurns === "function"
            ? await burnWallet.supportsBurns().catch(() => false)
            : typeof burnWallet.burnRgbAsset === "function");
        const info = await rgb.adapter.getConnectionInfo().catch(() => null);
        network = info?.network;
      } catch {
        /* no RGB wallet connected — report ready: false */
      }
      const infoNetwork = network || (await getActiveBitcoinNetwork()) || "mainnet";
      const servesBurns = supportsBurns && burnRoutesFor(infoNetwork).length > 0;
      return {
        ready,
        protocol,
        network: infoNetwork,
        issueSchemas,
        ...(servesBurns ? { burnRecipientNamespaces: [...BURN_RECIPIENT_NAMESPACES] } : {}),
        methods: [
          "enable",
          "getInfo",
          "getAddress",
          "blindReceive",
          "witnessReceive",
          "listAssets",
          "getAssetBalance",
          "sendAsset",
          "listTransfers",
          "getTransferStatus",
          "on",
          "off",
          "isEnabled",
          ...(supportsDecode ? ["decodeRgbInvoice"] : []),
          ...(supportsMintReceipts ? ["getReceivedMint"] : []),
          // Burns pay out only where the bridge has routes for this network.
          ...(servesBurns ? ["burnAsset", "getConsignment"] : []),
          ...(issueSchemas.length > 0 ? ["issueAsset"] : []),
          ...(supportsCreateUtxos ? ["createUtxos"] : []),
          ...(supportsBtcBalance ? ["getBtcBalance"] : []),
          ...(ready ? ["refresh"] : []),
          ...(typeof ext.getRgbAssetMetadataRaw === "function" ? ["getAssetMetadata"] : []),
          ...(typeof ext.failRgbTransfers === "function" ? ["cancelReceive"] : []),
          ...(typeof ext.signRgbPsbt === "function" ? ["signPsbt"] : []),
          ...(ready ? ["signMessage"] : []),
          ...(protocol === "RGB_LN" ? ["makeLnInvoice", "payLnInvoice"] : []),
          ...(supportsInstantOffers ? INSTANT_OFFER_METHODS : []),
          "getReverseSwap", // already-created swaps remain readable if the configured maker changes
          ...(supportsReverseSwaps ? ["createReverseSwap"] : []),
        ],
      };
    }

    if (type === "RGB_GET_ADDRESS") {
      const { adapter: rgbAdapter } = await getRgbDappAdapter();
      return await rgbAdapter.getReceiveAddress();
    }

    if (type === "RGB_LIST_ASSETS") {
      const { adapter: rgbAdapter } = await getRgbDappAdapter();
      return await rgbAdapter.listAssets();
    }

    if (type === "RGB_GET_ASSET_BALANCE") {
      const { adapter: rgbAdapter, protocol } = await getRgbDappAdapter();
      const assetId = (params.assetId ?? params.asset_id) as string;
      const unknownAsset = () =>
        new ProviderRequestError(`The wallet does not know asset ${assetId}`, "ASSET_NOT_FOUND");
      let balance: Awaited<ReturnType<typeof rgbAdapter.getAssetBalance>>;
      try {
        balance = await rgbAdapter.getAssetBalance(assetId);
      } catch (err) {
        if (isUnknownAssetError(err)) throw unknownAsset();
        throw err;
      }
      if (typeof balance === "number") return { asset_id: assetId, balance, raw: balance };
      // The same split the wallet shows: receives still in flight are pending,
      // not spendable, even when rgb-lib's `spendable` already counts them.
      const transfers = await rgbAdapter
        .listTransfers({ asset_id: assetId })
        .then(mapRgbLibTransfers)
        .catch(() => []);
      const { onchain, offchain, incoming } = getRgbBalanceBreakdown(
        toCloneSafe(balance) as RgbBalanceLike,
        pendingIncomingAmount(transfers),
      );
      // The RGB-L1 adapter reports an unknown asset as an empty balance; only the
      // metadata lookup tells it apart from a known asset with nothing held.
      const ext = rgbAdapter as Partial<RgbL1DappExtensions>;
      if (
        protocol === "RGB_L1" &&
        assetId !== "BTC" &&
        onchain + offchain + incoming === 0 &&
        typeof ext.getRgbAssetMetadataRaw === "function"
      ) {
        await ext.getRgbAssetMetadataRaw(assetId).catch((err) => {
          if (isUnknownAssetError(err)) throw unknownAsset();
        });
      }
      return {
        asset_id: assetId,
        balance: onchain + offchain,
        pending: incoming,
        raw: toCloneSafe(balance),
      };
    }

    if (type === "RGB_LIST_TRANSFERS") {
      const { adapter: rgbAdapter } = await getRgbDappAdapter();
      // rgb-lib amounts are bigints, which runtime messaging cannot carry.
      return toCloneSafe(
        await rgbAdapter.listTransfers({
          asset_id: (params?.assetId ?? params?.asset_id) as string,
        }),
      );
    }

    if (type === "RGB_GET_TRANSFER_STATUS") {
      const { adapter: rgbAdapter } = await getRgbDappAdapter();
      const transferId = String(params.transferId);
      const assetFilter = (params.assetId ?? params.asset_id) as string | undefined;
      const assetIds = assetFilter
        ? [assetFilter]
        : (await rgbAdapter.listAssets().catch(() => []))
            .map((a) => (a as { id?: string }).id)
            .filter((id): id is string => typeof id === "string");
      for (const assetId of assetIds) {
        const listed = await rgbAdapter.listTransfers({ asset_id: assetId }).catch(() => null);
        const transfers = rgbTransfersFrom(listed).map((raw) => normalizeRgbTransfer(raw, assetId));
        const match = transfers.find(
          (t) =>
            String(t.transferId) === transferId ||
            t.recipientId === transferId ||
            t.txid === transferId,
        );
        if (match) return { found: true, transfer: match, status: match.status };
      }
      return { found: false, transfer: null, status: null };
    }

    // Read-only: decode an invoice so a page can show what it is about to pay
    // before it calls sendAsset(). No confirmation, nothing leaves the wallet.
    if (type === "RGB_DECODE_INVOICE") {
      const { adapter: rgbAdapter } = await getRgbDappAdapter();
      if (!rgbAdapter.decodeRgbInvoice) {
        throw new ProviderRequestError(
          "RGB invoice decoding is not supported by this wallet",
          "METHOD_NOT_SUPPORTED",
        );
      }
      let decoded: Record<string, unknown>;
      try {
        decoded = (await rgbAdapter.decodeRgbInvoice({
          invoice: params.invoice as string,
        })) as Record<string, unknown>;
      } catch (error) {
        throw new Error("Invalid RGB invoice format", { cause: error });
      }
      return {
        assetId: (decoded.asset_id ?? decoded.assetId) as string | undefined,
        // The same derivation the confirmation uses, so a page cannot show one
        // figure and the wallet another. `null` means an any-amount invoice.
        amount: resolveRgbInvoiceAmount({
          amount: decoded.amount,
          assignment: decoded.assignment as never,
        }),
        recipientId: (decoded.recipient_id ?? decoded.recipientId) as string | undefined,
        expirationTimestamp: (decoded.expiration_timestamp ?? decoded.expirationTimestamp) as
          number | undefined,
        network: decoded.network as string | undefined,
        transportEndpoints: (decoded.transport_endpoints ?? decoded.transportEndpoints) as
          string[] | undefined,
        raw: decoded,
      };
    }

    if (type === "RGB_GET_BTC_BALANCE") {
      const { adapter: rgbAdapter } = await getRgbDappAdapter();
      if (!rgbAdapter.getRgbDetailedBalance) {
        throw new ProviderRequestError(
          "BTC balance is not supported by the connected RGB wallet",
          "METHOD_NOT_SUPPORTED",
        );
      }
      const balance = await rgbAdapter.getRgbDetailedBalance();
      const side = (s: { settled?: number; future?: number; spendable?: number } | undefined) => ({
        settled: Number(s?.settled ?? 0),
        future: Number(s?.future ?? 0),
        spendable: Number(s?.spendable ?? 0),
      });
      // Only RGB-L1 reports the blinded-receive reservations this count needs.
      let freeColorableUtxos: number | null = null;
      const ext = rgbAdapter as Partial<RgbL1DappExtensions>;
      if (typeof ext.listRgbWalletUtxos === "function") {
        const utxos = await ext.listRgbWalletUtxos().catch(() => null);
        freeColorableUtxos = utxos
          ? utxos.colored.filter((u) => u.colorable && !u.rgbAllocations && !u.pendingBlinded)
              .length
          : null;
      }
      return { vanilla: side(balance.vanilla), colored: side(balance.colored), freeColorableUtxos };
    }

    if (type === "RGB_REFRESH") {
      const { adapter: rgbAdapter } = await getRgbDappAdapter();
      const assetId = (params.assetId as string | undefined) || undefined;
      const ext = rgbAdapter as Partial<RgbL1DappExtensions>;
      if (typeof ext.refreshRgbTransfers === "function") {
        const result = await ext.refreshRgbTransfers(assetId);
        if (result.refreshed) scheduleRgbL1VssBackup(protocolManager);
        // A failure in scope rejects even though some transfers may have advanced.
        if (result.failures?.length) {
          throw new Error(`Refresh failed: ${result.failures.join(". ")}`);
        }
        return { refreshed: result.refreshed };
      }
      // RGB_LN: the node refreshes every transfer and reports no changes.
      await rgbAdapter.refreshBalances();
      return { refreshed: false };
    }

    // Read-only, no prompt after enable(): the checked BFA mint for an invoice
    // this wallet issued to this same site, with the asset taken from the
    // validated consignment.
    if (type === "RGB_GET_RECEIVED_MINT") {
      const invoice = params.invoice as string;
      const { adapter: rgbAdapter, protocol } = await getRgbDappAdapter();
      const mints = rgbAdapter as RgbMintReceiptWallet;
      const supported =
        protocol === "RGB_L1" &&
        typeof mints.getReceivedMintForInvoice === "function" &&
        (typeof mints.supportsMintReceipts !== "function" || (await mints.supportsMintReceipts()));
      if (!supported) {
        throw new ProviderRequestError(
          "The connected RGB wallet cannot check a prepared mint",
          "METHOD_NOT_SUPPORTED",
        );
      }
      return await enqueueRgbLifecycleOperation(async () => {
        const request = await findRgbRequestByInvoice(rgbAdapter, invoice);
        if (!request || request.origin !== origin) {
          throw new ProviderRequestError(
            "This wallet did not issue the invoice to this site",
            "INVALID_PARAMS",
          );
        }
        let receipt: RgbReceivedMintReceipt | null;
        try {
          receipt = await mints.getReceivedMintForInvoice!(invoice);
        } catch (err) {
          const code = (err as { code?: unknown })?.code;
          const message = err instanceof Error ? err.message : String(err);
          if (code === "INVALID_REQUEST") throw new ProviderRequestError(message, "INVALID_PARAMS");
          if (code === "NOT_SUPPORTED")
            throw new ProviderRequestError(message, "METHOD_NOT_SUPPORTED");
          throw new Error(message, { cause: err });
        }
        if (!receipt) return null;
        const info = await rgbAdapter.getConnectionInfo().catch(() => null);
        const network = info?.network || (await getActiveBitcoinNetwork()) || "mainnet";
        return toWebRgbReceivedMint(receipt, invoice, network);
      });
    }

    if (type === "RGB_GET_ASSET_METADATA") {
      const { adapter: rgbAdapter } = await getRgbDappAdapter();
      const ext = rgbAdapter as Partial<RgbL1DappExtensions>;
      if (typeof ext.getRgbAssetMetadataRaw !== "function") {
        throw new ProviderRequestError(
          "Asset metadata is not supported by the connected RGB wallet",
          "METHOD_NOT_SUPPORTED",
        );
      }
      const assetId = params.assetId as string;
      let m: Record<string, unknown>;
      try {
        m = await ext.getRgbAssetMetadataRaw(assetId);
      } catch (err) {
        if (isUnknownAssetError(err)) {
          throw new ProviderRequestError(
            `The wallet does not know asset ${assetId}`,
            "ASSET_NOT_FOUND",
          );
        }
        throw err;
      }
      const media = (m.media ?? null) as Record<string, unknown> | null;
      const optionalString = (v: unknown) => (typeof v === "string" && v ? v : null);
      return {
        assetId,
        schema: String(m.assetSchema ?? m.asset_schema ?? m.schema ?? "").toLowerCase(),
        ticker: optionalString(m.ticker),
        name: String(m.name ?? ""),
        details: optionalString(m.details),
        precision: Number(m.precision ?? 0),
        // A u64 does not fit a number, so the page gets a decimal string.
        issuedSupply: String(m.issuedSupply ?? m.issued_supply ?? m.initialSupply ?? 0),
        timestamp: Number(m.timestamp ?? 0),
        media:
          media && typeof media.mime === "string"
            ? { mime: media.mime, digest: String(media.digest ?? "") }
            : null,
      };
    }

    // RGB over Lightning. Only the RLN runtime can carry assets in HTLCs; the
    // node-less RGB-L1 wallet rejects with a "not supported" error (surfaced
    // to the page as METHOD_NOT_SUPPORTED) instead of falling through to a
    // BTC-only adapter.
    if (type === "RGB_LN_MAKE_INVOICE") {
      const rgb = await getRgbDappAdapter();
      requireRgbLightning(rgb.protocol);
      const assetId = (params.assetId ?? params.asset_id) as string;
      const assetAmount = params.assetAmount !== undefined ? Number(params.assetAmount) : undefined;
      const requestedSats = params.amountSats !== undefined ? Number(params.amountSats) : 0;
      const amountSats = Math.max(requestedSats, RGB_LN_MIN_HTLC_SATS);
      const description = (params.description as string | undefined) || undefined;
      const expirySeconds = Number(params.expirySeconds) || 3600;

      const confirmed = await showUserConfirmation({
        type: "RGB_LN_MAKE_INVOICE",
        domain: domain || "Unknown Origin",
        params: {
          assetId,
          ...(assetAmount !== undefined ? { assetAmount } : {}),
          amountSats,
          description,
          expirySeconds,
          layer: rgb.protocol,
        },
      });
      if (!confirmed) throw new Error("RGB Lightning invoice creation cancelled by user");

      const result = await runWithAuthority(() =>
        rgb.adapter.createInvoice({
          asset: assetId,
          assetAmount,
          amount: amountSats,
          description,
          expirySeconds,
        }),
      );
      return {
        invoice: result.invoice,
        paymentHash: result.paymentHash,
        expiresAt: result.expiresAt,
        assetId,
        assetAmount,
      };
    }

    if (type === "RGB_LN_PAY_INVOICE") {
      const rgb = await getRgbDappAdapter();
      requireRgbLightning(rgb.protocol);
      const invoice = params.invoice as string;
      let decoded: Awaited<ReturnType<typeof rgb.adapter.decodeInvoice>>;
      try {
        decoded = await rgb.adapter.decodeInvoice(invoice);
      } catch (error) {
        throw new Error("Invalid Lightning invoice", { cause: error });
      }
      const assetId = decoded.asset_id ?? decoded.asset;
      if (!assetId) {
        throw new Error(
          "Invoice does not carry an RGB asset — use webln.sendPayment() for Bitcoin invoices",
        );
      }
      // Fail closed like REQUEST_PAYMENT: on an any-amount asset invoice the
      // node would pick the figure after the user approved "?".
      const assetAmount = Number(decoded.asset_amount);
      if (!Number.isFinite(assetAmount) || assetAmount <= 0) {
        throw new Error(
          "Zero-amount RGB Lightning invoices are not supported for site-initiated payments — provide an invoice with an explicit asset amount",
        );
      }
      const amountSats = decoded.amountMsat
        ? Math.floor(decoded.amountMsat / 1000)
        : decoded.amount || 0;

      const confirmed = await showUserConfirmation({
        type: "RGB_LN_PAY_INVOICE",
        domain: domain || "Unknown Origin",
        params: {
          invoice,
          assetId,
          assetAmount,
          amountSats,
          description: decoded.description || "No description",
          destination: decoded.destination || "Unknown",
          expiryTime: decoded.expiresAt || 3600,
          layer: rgb.protocol,
        },
      });
      if (!confirmed) throw new Error("RGB Lightning payment cancelled by user");

      const result = await runWithAuthority(() => rgb.adapter.sendPayment({ invoice }));
      return {
        paymentHash: result.paymentHash,
        preimage: result.preimage,
        status: result.status,
        amountSats: result.amount,
        assetId,
        assetAmount,
      };
    }

    if (type === "RGB_SUBSCRIBE_EVENTS") {
      await subscribeRgbDappEvents(origin);
      return { subscribed: true };
    }

    if (type === "RGB_UNSUBSCRIBE_EVENTS") {
      await unsubscribeRgbDappEvents(origin);
      return { subscribed: false };
    }

    if ((DAPP_SWAP_REQUEST_TYPES as readonly string[]).includes(type)) {
      return await handleDappSwapRequest(
        type as DappSwapRequestType,
        params,
        { origin, domain: domain || "Unknown Origin" },
        {
          makerUrl: async () => rgbReverseMaker(await getRgbDappAdapter()),
          createReverse: async ({ amountSats, to, minReceive, dapp }) => {
            const quote = await runWithAuthority(() =>
              createWalletReverseSwap(
                { protocolManager, ensureAdapterConnected },
                { amountSats, to, minReceive, dapp },
              ),
            );
            const record = await getMakerV2SwapRecord(quote.id);
            if (
              !record?.rgbLock ||
              record.dappOrigin !== origin ||
              record.dappMakerUrl !== dapp.makerUrl
            ) {
              throw new Error(
                "The wallet could not recover the approved swap terms. Retry the request.",
              );
            }
            return {
              id: quote.id,
              invoice: quote.invoice,
              invoiceAmount: quote.invoiceAmount,
              receiveAmount: record.rgbLock.amount,
              assetId: record.rgbLock.assetId,
            };
          },
          getRecord: (id) => getMakerV2SwapRecord(id),
          confirm: (request) =>
            showUserConfirmation({ ...request, params: { ...request.params, layer: "RGB_L1" } }),
        },
      );
    }

    if ((INSTANT_OFFER_REQUEST_TYPES as readonly string[]).includes(type)) {
      return await handleInstantOfferRequest(
        type as InstantOfferRequestType,
        params,
        { origin, domain: domain || "Unknown Origin" },
        {
          getAdapter: async () => {
            const rgb = await getRgbDappAdapter();
            if (rgb.protocol !== "RGB_L1") {
              throw new ProviderRequestError(
                "Instant offers need the on-chain RGB wallet",
                "METHOD_NOT_SUPPORTED",
              );
            }
            return rgb.adapter as unknown as InstantOfferAdapter;
          },
          confirm: (request) =>
            showUserConfirmation({ ...request, params: { ...request.params, layer: "RGB_L1" } }),
          runWithAuthority,
          stateChanged: () => scheduleRgbL1VssBackup(protocolManager),
        },
      );
    }

    // Every WebLN, WebBTC and LNURL request below is served by the wallet used
    // by sites, once an unlock has restored it, and fails if it is offline.
    const adapter = await connectedSiteWalletAdapter(
      protocolManager,
      ensureAdapterConnected,
      (err) => log.warn("[WebApp] Site wallet connect:", (err as Error)?.message ?? err),
    );

    const handlerContext = {
      type,
      params,
      origin,
      domain,
      protocolManager,
      adapter,
      getWalletMnemonic,
      getActiveBitcoinNetwork,
      handleWebAppRequest,
      showUserConfirmation,
      runWithAuthority,
    };
    const weblnResult = await handleWeblnMessage(handlerContext);
    if (weblnResult !== UNHANDLED_WEBLN_MESSAGE) return weblnResult;
    const bitcoinResult = await handleBitcoinMessage(handlerContext, webbtcPayment);
    if (bitcoinResult !== UNHANDLED_BITCOIN_MESSAGE) return bitcoinResult;

    switch (type) {
      case "GET_BALANCE": {
        const assetId = (params?.assetId || params?.asset_id) as string | undefined;

        if (assetId) {
          // RGB asset IDs always belong to the RGB adapter — use it explicitly
          // so the call doesn't fail with "Asset not found" when the active
          // adapter is SPARK/ARKADE.
          const assetAdapter = adapterForAssetId(assetId, adapter);
          const assetBalance = await assetAdapter.getAssetBalance(assetId);
          const normalizedBalance =
            typeof assetBalance === "number"
              ? assetBalance
              : (assetBalance.available ?? assetBalance.total ?? 0);

          return { asset_id: assetId, balance: normalizedBalance, raw: assetBalance };
        }

        const [nodeInfo, btcBalance] = await Promise.all([
          adapter.getNodeInfo().catch((): NodeInfo => ({})),
          adapter.getBtcBalance().catch(() => null),
        ]);

        const spendableLightningSat = getLightningSpendableBalanceSat(nodeInfo);
        const confirmed = btcBalance?.confirmed ?? spendableLightningSat;
        const unconfirmed = btcBalance?.unconfirmed ?? 0;

        return {
          confirmed,
          unconfirmed,
          total: btcBalance?.total ?? confirmed + unconfirmed,
          confirmed_sats: confirmed,
          unconfirmed_sats: unconfirmed,
          local_balance_sat: spendableLightningSat || confirmed,
          outbound_balance_msat: nodeInfo.outbound_balance_msat,
          num_channels: Number(nodeInfo.num_channels || 0),
        };
      }

      case "LIST_ASSETS":
        return await adapter.listAssets();

      case "GET_ASSET_BALANCE": {
        const assetId = (params?.assetId || params?.asset_id) as string | undefined;
        if (!assetId) throw new Error("assetId is required");

        // RGB asset IDs always belong to an RGB adapter — see GET_BALANCE.
        const assetAdapter = adapterForAssetId(assetId, adapter);
        const assetBalance = await assetAdapter.getAssetBalance(assetId);
        const normalizedBalance =
          typeof assetBalance === "number"
            ? assetBalance
            : (assetBalance.available ?? assetBalance.total ?? 0);

        return { asset_id: assetId, balance: normalizedBalance, raw: assetBalance };
      }

      case "LIST_TRANSFERS":
        return await adapter.listTransfers({
          asset_id: (params?.assetId || params?.asset_id) as string,
        });

      case "DECODE_INVOICE":
        return await decodeInvoiceWithFallback(protocolManager, params.invoice as string);

      case "REQUEST_PAYMENT": {
        const invoice = params.invoice as string;
        const bolt11 = await assertSitePayableInvoice(protocolManager, invoice);
        const invoiceDetails = await decodeInvoiceWithFallback(protocolManager, invoice);
        assertBitcoinOnlyInvoice(invoiceDetails);
        const { amountMsat, amountSats, allowanceSats } = siteInvoicePaymentAmounts(
          invoiceDetails,
          bolt11,
        );

        // A spending allowance lets a trusted origin pay up to a daily cap
        // without a prompt. The principal and the routing-fee cap are checked
        // and deducted atomically — no allowance (the default), over budget,
        // or an account that cannot cap its fee means the payment still
        // confirms. A zero-amount invoice is never reserved.
        const reservation = await reserveLightningSpend(
          origin,
          allowanceSats,
          lightningFeeCapSats({ protocol: protocolManager.getActiveProtocol(), invoice }),
        );
        const zapRequest = await findRecentZapRequest(origin, invoice);

        if (!reservation.reserved) {
          const confirmed = await showUserConfirmation({
            type: "REQUEST_PAYMENT",
            domain: domain || "Unknown Origin",
            params: {
              layer: protocolManager.getActiveProtocol() ?? undefined,
              invoice,
              amount: amountMsat ?? amountSats,
              amountSats: allowanceSats,
              amountMsat,
              description: invoiceDetails.description || "No description",
              destination: invoiceDetails.destination || "Unknown",
              expiryTime: invoiceDetails.expiresAt || 3600,
              ...(zapRequest
                ? {
                    zapRequest: {
                      id: zapRequest.id,
                      pubkey: zapRequest.pubkey,
                      recipient: zapRequest.recipient,
                      amountSats: zapRequest.amountSats,
                      relays: zapRequest.relays,
                      lnurl: zapRequest.lnurl,
                      eventId: zapRequest.eventId,
                      addressableCoordinate: zapRequest.addressableCoordinate,
                      targetKind: zapRequest.targetKind,
                      contentPreview: zapRequest.contentPreview,
                    },
                  }
                : {}),
              allowance: reservation.hasAllowance
                ? { assetId: BTC_ALLOWANCE_ASSET, remaining: reservation.remaining }
                : undefined,
            },
          });
          if (!confirmed) throw new Error("Payment cancelled by user");
        }

        const { feeCapSats } = reservation;
        return await executeSiteLightningPayment({
          manager: protocolManager,
          scope: origin,
          reservation,
          amountSats: allowanceSats,
          invoice,
          invoicePaymentHash: invoiceDetails.paymentHash || invoiceDetails.payment_hash,
          send: () =>
            runWithAuthority(() =>
              protocolManager.sendPayment({
                invoice,
                ...(feeCapSats === undefined ? {} : { maxFeeSats: feeCapSats }),
              }),
            ),
        });
      }

      case "REQUEST_INVOICE": {
        const invoiceAmount = params.amtMsat
          ? Math.floor((params.amtMsat as number) / 1000)
          : undefined;
        const memo = (params.description as string | undefined) || undefined;
        const confirmed = await showUserConfirmation({
          type: "WEBLN_MAKE_INVOICE",
          domain: domain || "Unknown Origin",
          params: {
            amountSats: invoiceAmount,
            memo: memo || "No description",
            layer: protocolManager.getActiveProtocol() ?? undefined,
          },
        });
        if (!confirmed) throw new Error("Invoice creation cancelled by user");
        return await runWithAuthority(() =>
          protocolManager.createInvoice({
            amount: invoiceAmount,
            asset: params.assetId as string | undefined,
            expirySeconds: (params.expirySec as number) || 3600,
            assetAmount: params.assetAmount as number | undefined,
            description: memo,
          }),
        );
      }

      case "RGB_ISSUE_ASSET": {
        const schema = String(params.schema).toLowerCase();
        const { adapter: rgbAdapter } = await getRgbDappAdapter();
        // Call through `rgbAdapterWithIssuance` (not a detached method
        // reference) — `issueAssetNia` reads `this.getAdapter()` internally,
        // and extracting it into a bare function loses that `this` binding,
        // throwing "Cannot read properties of undefined (reading 'getAdapter')".
        const rgbAdapterWithIssuance = rgbAdapter as unknown as {
          issueAssetNia?: (p: {
            ticker: string;
            name: string;
            precision: number;
            amounts: number[];
          }) => Promise<Record<string, unknown>>;
        };
        if (schema === "uda" || schema === "cfa") {
          const supported = await collectibleIssueSchemas(rgbAdapter);
          if (!supported.includes(schema)) {
            throw new Error(
              `Asset schema "${schema}" issuance is not supported by the connected RGB wallet`,
            );
          }
          const issue: RgbCollectibleIssueParams = {
            schema,
            ticker: schema === "uda" ? (params.ticker as string) : undefined,
            name: params.name as string,
            details: (params.details as string | null | undefined) ?? null,
            precision: schema === "uda" ? 0 : Number(params.precision ?? 0),
            amounts: schema === "uda" ? [1] : (params.amounts as unknown[]).map(Number),
            media: (params.media as RgbMediaPayload | null | undefined) ?? null,
            attachments: (params.attachments as RgbMediaPayload[] | undefined) ?? [],
          };
          const { media, attachments } = decodeCollectibleMedia(issue);
          const confirmed = await showUserConfirmation({
            type: "RGB_ISSUE_ASSET",
            domain: domain || "Unknown Origin",
            params: {
              schema,
              ticker: issue.ticker,
              name: issue.name,
              details: issue.details,
              precision: issue.precision,
              amounts: issue.amounts,
              totalSupply: (issue.amounts ?? []).reduce((a, b) => a + b, 0),
              layer: rgbAdapter.protocolName,
              media: media ? { mime: media.mime, size: media.bytes.length } : null,
              attachmentCount: attachments.length,
            },
          });
          if (!confirmed) throw new Error("Asset issuance cancelled by user");
          const result = await runWithAuthority(() => issueRgbCollectible(rgbAdapter, issue));
          scheduleRgbL1VssBackup(protocolManager);
          return result;
        }
        if (schema !== "nia") {
          throw new Error(`Asset schema "${schema}" issuance is not supported`);
        }
        if (typeof rgbAdapterWithIssuance.issueAssetNia !== "function") {
          throw new ProviderRequestError(
            "Asset issuance is not supported by the connected RGB wallet",
            "METHOD_NOT_SUPPORTED",
          );
        }

        const ticker = params.ticker as string;
        const assetName = params.name as string;
        const precision = Number(params.precision ?? 0);
        const amounts = (params.amounts as unknown[]).map(Number);

        const confirmed = await showUserConfirmation({
          type: "RGB_ISSUE_ASSET",
          domain: domain || "Unknown Origin",
          params: {
            schema,
            ticker,
            name: assetName,
            precision,
            amounts,
            totalSupply: amounts.reduce((a, b) => a + b, 0),
            layer: rgbAdapter.protocolName,
          },
        });
        if (!confirmed) throw new Error("Asset issuance cancelled by user");

        const result = await runWithAuthority(() =>
          rgbAdapterWithIssuance.issueAssetNia!({
            ticker,
            name: assetName,
            precision,
            amounts,
          }),
        );
        // Issuance is RGB state that cannot be rebuilt from the seed — back it up.
        scheduleRgbL1VssBackup(protocolManager);
        return result;
      }

      case "SEND_ASSET":
      case "REQUEST_ASSET_SEND": {
        // Route to the RGB adapter explicitly — the active protocol may be
        // SPARK/ARKADE while an RGB wallet is still connected and able to send.
        const { adapter: rgbSendAdapter } = await getRgbDappAdapter();
        if (!rgbSendAdapter.sendAsset) {
          throw new Error("Asset send not supported by the RGB wallet");
        }

        const paramsAssignment = params?.assignment as { type: string; value: number } | undefined;
        const assetId = (params?.assetId || params?.asset_id) as string | undefined;
        const namedRecipient = (params?.recipientId ||
          params?.recipient_id ||
          params?.recipient) as string | undefined;

        if (!assetId) throw new Error("assetId is required");
        if (!namedRecipient) throw new Error("recipientId is required");

        // Derive a single canonical send amount. The validator already rejected
        // any case where amount and assignment.value are both present but differ,
        // so either source is authoritative here. We rebuild assignment from this
        // value to guarantee the adapter sees a consistent amount regardless of
        // what the dApp originally supplied.
        const sendAmount = Number(params?.amount ?? paramsAssignment?.value ?? 0);
        if (!sendAmount) throw new Error("amount or assignment is required");

        const assignment = {
          type: paramsAssignment?.type ?? "Fungible",
          value: sendAmount,
        };

        // A recipient given as an invoice is that invoice: the user approves the
        // recipient it decodes to, never the raw string.
        const invoice =
          typeof params?.invoice === "string"
            ? params.invoice
            : /^rgb:/i.test(namedRecipient)
              ? namedRecipient
              : undefined;
        const invoiceBinding = invoice
          ? await assertInvoiceMatchesSend(rgbSendAdapter, invoice, {
              recipientId: namedRecipient,
              assetId,
              amount: sendAmount,
            })
          : undefined;
        const recipientId = invoiceBinding?.recipientId ?? namedRecipient;
        const transportEndpoints = canonicalizeRgbTransportEndpoints(
          invoiceBinding?.transportEndpoints,
        );
        const transportEndpointHosts = transportEndpoints.map(rgbTransportEndpointHost);

        // Same evidence gate as SEND_ASSET; checked before reserving so a
        // refusal doesn't consume allowance.
        await assertNoUnresolvedOutcome(rgbSendAdapter, assetId);

        const feeRate = (params?.feeRate || params?.fee_rate) as number | undefined;
        const witnessData = params?.witness_data as
          { amount_sat: number; blinding?: number } | undefined;

        // An allowance is denominated in the asset; it cannot approve the BTC
        // a witness send pays out, a high fee rate, or invoice-selected network
        // authority. Those sends always ask and leave the allowance untouched.
        const allowanceCovers =
          transportEndpoints.length === 0 &&
          !witnessData &&
          (feeRate === undefined || feeRate <= MAX_AUTO_APPROVED_RGB_FEE_RATE);
        const reservation = allowanceCovers
          ? await reserveSpend(origin, assetId, sendAmount)
          : ({ reserved: false, hasAllowance: false, remaining: 0 } satisfies SpendReservation);

        if (!reservation.reserved) {
          const confirmed = await showUserConfirmation({
            type: "ASSET_SEND_REQUEST",
            domain: domain || "Unknown Origin",
            params: {
              layer: rgbSendAdapter.protocolName,
              assetId,
              amount: sendAmount,
              assignment,
              recipientId,
              invoice,
              feeRate,
              witnessAmountSats: witnessData?.amount_sat,
              transportEndpoints,
              transportEndpointHosts,
              allowance: reservation.hasAllowance
                ? { assetId, remaining: reservation.remaining }
                : undefined,
            },
          });
          if (!confirmed) throw new Error("RGB asset send cancelled by user");
        }

        await assertRgbTransportHostPermissions(transportEndpoints);

        let dispatched = false;
        try {
          return await withExclusiveSend(rgbSendAdapter.protocolName, async () => {
            // Again: another send may have ended while the user was deciding.
            await assertNoUnresolvedOutcome(rgbSendAdapter, assetId);
            dispatched = true;
            try {
              const sent = await runWithAuthority(() =>
                rgbSendAdapter.sendAsset!({
                  assetId,
                  amount: sendAmount,
                  assignment,
                  recipientId,
                  invoice,
                  donation: params?.donation as boolean | undefined,
                  feeRate,
                  transportEndpoints,
                  witness_data: witnessData,
                }),
              );
              scheduleRgbL1VssBackup(protocolManager);
              return sent;
            } catch (err) {
              if (err instanceof DappAuthorityChangedError) {
                if (reservation.reserved)
                  await releaseSpend(origin, assetId, sendAmount, reservation);
                throw err;
              }
              const verdict = await attachTransferVerdict(rgbSendAdapter, err, assetId);
              // Refund the allowance only when evidence says nothing can be on the
              // wire — an ambiguous failure must not re-fund a retrying dApp.
              if (reservation.reserved && verdict.decision.allowsResend) {
                await releaseSpend(origin, assetId, sendAmount, reservation);
              }
              throw withNoAvailableUtxosCode(err);
            }
          });
        } catch (err) {
          if (!dispatched && reservation.reserved) {
            await releaseSpend(origin, assetId, sendAmount, reservation);
          }
          throw err;
        }
      }

      case "CREATE_RGB_INVOICE": {
        const { adapter: rgbReceiveAdapter } = await getRgbDappAdapter();
        if (!rgbReceiveAdapter.createRgbInvoice) {
          throw new Error("RGB invoices not supported by the RGB wallet");
        }
        // No asset id = an invoice that accepts any asset, the same as leaving the
        // asset empty on the receive screen — the only way to receive an asset the
        // wallet has never held.
        const assetId = ((params.assetId ?? params.asset_id) as string | undefined) || undefined;
        const amount = params.amount !== undefined ? Number(params.amount) : undefined;
        const durationSeconds = (params.durationSeconds as number) || 3600;
        // Raised, never lowered, to the receive screen's floor: fewer confirmations
        // accept a transfer that can still be reorged out. The prompt and the result
        // carry the value actually used.
        const minConfirmations = Math.max(
          (params.minConfirmations as number) || 0,
          RGB_RECEIVE_MIN_CONFIRMATIONS,
        );
        // Witness: the sender pays to a new output of ours, so no colorable UTXO
        // is needed. Blinded (default) consumes one of ours.
        const witness = params.witness === true;

        const confirmed = await showUserConfirmation({
          type: "CREATE_RGB_INVOICE",
          domain: domain || "Unknown Origin",
          params: {
            ...(assetId ? { assetId } : { anyAsset: true }),
            ...(amount !== undefined ? { amount } : {}),
            durationSeconds,
            minConfirmations,
            witness,
            layer: rgbReceiveAdapter.protocolName,
          },
        });
        if (!confirmed) throw new Error("RGB invoice creation cancelled by user");

        let result: Record<string, unknown>;
        try {
          result = (await enqueueRgbLifecycleOperation(() =>
            runWithAuthority(() =>
              createTrackedRgbInvoice(
                rgbReceiveAdapter,
                {
                  assetId,
                  amount,
                  // Adapters that predate `amount` read only `assignment`.
                  ...(amount !== undefined
                    ? { assignment: { type: "Fungible", value: amount } }
                    : {}),
                  durationSeconds,
                  minConfirmations,
                  witness,
                },
                { origin },
              ),
            ),
          )) as Record<string, unknown>;
        } catch (err) {
          if (assetId && isUnknownAssetError(err)) {
            throw new ProviderRequestError(
              `The wallet does not know asset ${assetId}; omit assetId for an invoice that accepts any asset`,
              "ASSET_NOT_FOUND",
            );
          }
          throw withNoAvailableUtxosCode(err);
        }
        // A blinded receive reserves a colorable UTXO (RGB-L1 state change that
        // can't be rebuilt from the seed) — back it up, matching the internal
        // CREATE_RGB_INVOICE_INTERNAL route.
        scheduleRgbL1VssBackup(protocolManager);
        return {
          invoice: result.invoice || result,
          recipientId: (result.recipient_id ?? result.recipientId) as string | undefined,
          expirationTimestamp: (result.expiration_timestamp ?? result.expirationTimestamp) as
            number | undefined,
          minConfirmations,
        };
      }

      // Burns a BFA asset for a payout on another chain. The destination is
      // checked against the bridge routes and committed as the burn reason;
      // the prompt shows what the commitment pays out to.
      case "RGB_BURN_ASSET": {
        const { adapter: rgbBurnAdapter, protocol } = await getRgbDappAdapter();
        const burns = rgbBurnAdapter as RgbBurnWallet;
        const supported =
          protocol === "RGB_L1" &&
          typeof burns.burnRgbAsset === "function" &&
          (typeof burns.supportsBurns !== "function" || (await burns.supportsBurns()));
        if (!supported) {
          throw new ProviderRequestError(
            "The connected RGB wallet cannot burn assets",
            "METHOD_NOT_SUPPORTED",
          );
        }
        const info = await rgbBurnAdapter.getConnectionInfo().catch(() => null);
        const network = info?.network || (await getActiveBitcoinNetwork()) || "mainnet";
        if (params.network !== network) {
          throw new ProviderRequestError(
            `The wallet is on ${network}, not ${String(params.network)}`,
            "INVALID_PARAMS",
          );
        }
        let checked: ReturnType<typeof checkBurnDestination>;
        try {
          checked = checkBurnDestination(params.burnDestination, burnRoutesFor(network));
        } catch (err) {
          if (err instanceof BurnDestinationError)
            throw new ProviderRequestError(err.message, "INVALID_PARAMS");
          throw err;
        }
        const assetId = params.assetId as string;
        const amount = params.amount as string;
        const ext = rgbBurnAdapter as Partial<RgbL1DappExtensions>;
        if (typeof ext.getRgbAssetMetadataRaw !== "function") {
          throw new ProviderRequestError(
            "The connected RGB wallet cannot show that the asset is bridged (BFA)",
            "METHOD_NOT_SUPPORTED",
          );
        }
        let meta: Record<string, unknown>;
        try {
          meta = await ext.getRgbAssetMetadataRaw(assetId);
        } catch (err) {
          if (isUnknownAssetError(err)) {
            throw new ProviderRequestError(
              `The wallet does not know asset ${assetId}`,
              "ASSET_NOT_FOUND",
            );
          }
          throw err;
        }
        const schema = String(
          meta.assetSchema ?? meta.asset_schema ?? meta.schema ?? "",
        ).toLowerCase();
        // Only an asset the wallet knows to be bridged: a burn cannot be undone.
        if (schema !== "bfa") {
          throw new ProviderRequestError(
            `Asset ${assetId} is not a bridged (BFA) asset`,
            "INVALID_PARAMS",
          );
        }
        const minConfirmations = Math.min(
          255,
          Math.max(Number(params.minConfirmations ?? 0), RGB_RECEIVE_MIN_CONFIRMATIONS),
        );
        // rgb-lib takes whole sat/vB: round a fractional rate up, never down.
        let feeRate = params.feeRate !== undefined ? Math.ceil(Number(params.feeRate)) : undefined;
        if (feeRate === undefined && rgbBurnAdapter.estimateRgbFee) {
          const estimate = await rgbBurnAdapter.estimateRgbFee(6).catch(() => null);
          if (estimate?.fee_rate) feeRate = Math.max(1, Math.ceil(estimate.fee_rate));
        }
        feeRate ??= 1;
        const request = {
          assetId,
          amount,
          burnReason: checked.burnReason,
          feeRate,
          minConfirmations,
        };
        // Dry run first: an underfunded or unknown burn fails here, before any prompt.
        const preview = await burns.previewBurnRgbAsset!(request);
        const precision = Number(meta.precision ?? 0);
        const confirmed = await showUserConfirmation({
          type: "RGB_BURN_ASSET",
          domain: domain || "Unknown Origin",
          params: {
            assetId,
            amount,
            amountDisplay: formatBaseUnits(amount, precision),
            ...(typeof meta.ticker === "string" && meta.ticker ? { ticker: meta.ticker } : {}),
            chainName: burnChainName(checked.destination.chainId),
            address: checked.destination.address,
            dstEid: checked.destination.dstEid,
            ...(Number.isFinite(preview?.feeSat) ? { feeSats: preview.feeSat } : {}),
            feeRate,
            minConfirmations,
            layer: rgbBurnAdapter.protocolName,
          },
        });
        if (!confirmed) throw new Error("RGB burn cancelled by user");
        const result = await enqueueRgbLifecycleOperation(() =>
          runWithAuthority(() => burns.burnRgbAsset!(request)),
        );
        await saveRgbBurn(rgbBurnAdapter, {
          txid: result.txid,
          assetId,
          amount,
          destination: checked.destination,
          minConfirmations,
          origin,
        });
        scheduleRgbL1VssBackup(protocolManager);
        return {
          transferId: result.batchTransferIdx ?? result.txid,
          txid: result.txid,
          assetId,
          amount,
          burnDestination: checked.destination,
          status: "WaitingConfirmations",
          minConfirmations,
        };
      }

      // The saved proof of one of this wallet's burns. The first time an origin
      // asks for a given proof, the user approves sharing it.
      case "RGB_GET_CONSIGNMENT": {
        const { adapter: rgbProofAdapter, protocol } = await getRgbDappAdapter();
        const burns = rgbProofAdapter as RgbBurnWallet;
        if (protocol !== "RGB_L1" || typeof burns.getRgbBurnConsignment !== "function") {
          throw new ProviderRequestError(
            "The connected RGB wallet has no burn proofs",
            "METHOD_NOT_SUPPORTED",
          );
        }
        const assetId = params.assetId as string;
        const txid = (params.txid as string).toLowerCase();
        // An asset the wallet never held has no burn either: same answer as a miss.
        const bytes = await burns.getRgbBurnConsignment({ assetId, txid }).catch((err) => {
          if (isUnknownAssetError(err)) return null;
          throw err;
        });
        if (!bytes) {
          throw new ProviderRequestError(
            "This wallet has no burn of that asset in that transaction",
            "INVALID_PARAMS",
          );
        }
        const saved = await findRgbBurn(rgbProofAdapter, assetId, txid);
        if (!saved?.proofSharedWith.includes(origin)) {
          const approved = await showUserConfirmation({
            type: "RGB_SHARE_BURN_PROOF",
            domain: domain || "Unknown Origin",
            params: {
              assetId,
              txid,
              ...(saved
                ? {
                    address: saved.destination.address,
                    chainName: burnChainName(saved.destination.chainId),
                  }
                : {}),
              layer: rgbProofAdapter.protocolName,
            },
          });
          if (!approved) throw new Error("Sharing the burn proof was cancelled by user");
          await allowRgbBurnProof(rgbProofAdapter, assetId, txid, origin);
        }
        return {
          assetId,
          txid,
          encoding: "base64",
          data: bytesToBase64(bytes),
          byteLength: bytes.length,
          digest: { algorithm: "keccak256", value: `0x${bytesToHex(keccak_256(bytes))}` },
        };
      }

      case "RGB_CREATE_UTXOS": {
        const { adapter: rgbUtxoAdapter } = await getRgbDappAdapter();
        if (!rgbUtxoAdapter.createRgbUtxos) {
          throw new ProviderRequestError(
            "Creating UTXOs is not supported by the connected RGB wallet",
            "METHOD_NOT_SUPPORTED",
          );
        }
        const num = params.num !== undefined ? Number(params.num) : RGB_DAPP_UTXO_DEFAULT_NUM;
        const size = params.size !== undefined ? Number(params.size) : RGB_DAPP_UTXO_DEFAULT_SIZE;
        // rgb-lib takes whole sat/vB: round a fractional rate up, never down.
        let feeRate = params.feeRate !== undefined ? Math.ceil(Number(params.feeRate)) : undefined;
        if (feeRate === undefined && rgbUtxoAdapter.estimateRgbFee) {
          const estimate = await rgbUtxoAdapter.estimateRgbFee(6).catch(() => null);
          if (estimate?.fee_rate) feeRate = Math.max(1, Math.round(estimate.fee_rate));
        }
        // Refuse before prompting when the outputs alone exceed the spendable BTC,
        // only for a site that may read balances: otherwise prompt-or-not would
        // let it bracket the balance.
        if (rgbUtxoAdapter.getRgbDetailedBalance && (await isMethodAllowed(origin, "readWallet"))) {
          const balance = await rgbUtxoAdapter.getRgbDetailedBalance().catch(() => null);
          const spendable = Number(balance?.vanilla?.spendable);
          if (Number.isFinite(spendable) && spendable < num * size) {
            throw new Error(
              `Not enough on-chain BTC in the RGB wallet to create ${num} UTXOs of ${size} sats plus fees; fund the address from getAddress() first`,
            );
          }
        }

        const confirmed = await showUserConfirmation({
          type: "RGB_CREATE_UTXOS",
          domain: domain || "Unknown Origin",
          params: {
            num,
            size,
            totalSats: num * size,
            ...(feeRate ? { feeRate } : {}),
            layer: rgbUtxoAdapter.protocolName,
          },
        });
        if (!confirmed) throw new Error("UTXO creation cancelled by user");

        try {
          await runWithAuthority(() =>
            rgbUtxoAdapter.createRgbUtxos!({ num, size, feeRate, upTo: false }),
          );
        } catch (err) {
          if (isInsufficientBitcoinError(err)) {
            throw new Error(
              `Not enough on-chain BTC in the RGB wallet to create ${num} UTXOs of ${size} sats plus fees; fund the address from getAddress() first`,
              { cause: err },
            );
          }
          throw err;
        }
        // New colorable UTXOs are RGB-L1 wallet state — back them up, matching
        // the internal CREATE_RGB_UTXOS route.
        scheduleRgbL1VssBackup(protocolManager);
        return { created: num, size, ...(feeRate ? { feeRate } : {}) };
      }

      case "RGB_CANCEL_RECEIVE": {
        const { adapter: rgbCancelAdapter } = await getRgbDappAdapter();
        const failer = rgbCancelAdapter as {
          failRgbTransfers?: (p: {
            batchTransferIdx?: number | null;
            noAssetOnly?: boolean;
          }) => Promise<unknown>;
        };
        if (typeof failer.failRgbTransfers !== "function") {
          throw new ProviderRequestError(
            "Cancelling a receive is not supported by the connected RGB wallet",
            "METHOD_NOT_SUPPORTED",
          );
        }
        const recipientId = params.recipientId as string;
        const transfer = rgbTransfersFrom(await rgbCancelAdapter.listTransfers())
          .map((raw) => raw as Record<string, unknown>)
          .find((t) => (t.recipientId ?? t.recipient_id) === recipientId);
        const view = transfer ? normalizeRgbTransfer(transfer, null) : null;
        const batchTransferIdx = transfer
          ? (transfer.batchTransferIdx ?? transfer.batch_transfer_idx)
          : undefined;
        // Only a receive this wallet created, still waiting on the sender, can
        // be failed without touching anything already on chain.
        if (
          !view ||
          typeof batchTransferIdx !== "number" ||
          view.status !== "WaitingCounterparty" ||
          !/^Receive/.test(view.kind ?? "")
        ) {
          return { cancelled: false };
        }

        const cancelScope =
          rgbCancelAdapter.protocolName === "RGB_L1"
            ? (await enqueueRgbLifecycleOperation(() => listRgbRequests(rgbCancelAdapter))).scope
            : null;
        const confirmed = await showUserConfirmation({
          type: "RGB_CANCEL_RECEIVE",
          domain: domain || "Unknown Origin",
          params: {
            layer: rgbCancelAdapter.protocolName,
            recipientId,
            ...(view.assetId ? { assetId: view.assetId } : { anyAsset: true }),
            ...(view.amount != null ? { amount: view.amount } : {}),
            witness: view.kind === "ReceiveWitness",
          },
        });
        if (!confirmed) throw new Error("Receive cancellation cancelled by user");

        if (cancelScope) {
          await enqueueRgbLifecycleOperation(() =>
            runWithAuthority(() =>
              updateRgbRequest(rgbCancelAdapter, cancelScope, recipientId, "cancel"),
            ),
          );
          scheduleRgbL1VssBackup(protocolManager);
          return { cancelled: true };
        }
        const result = (await runWithAuthority(() =>
          failer.failRgbTransfers!({ batchTransferIdx, noAssetOnly: false }),
        )) as { changed?: boolean } | undefined;
        scheduleRgbL1VssBackup(protocolManager);
        return { cancelled: Boolean(result?.changed) };
      }

      case "RGB_SIGN_MESSAGE": {
        // The same site uses one signing identity on RGB_L1 and RGB_LN.
        await getRgbDappAdapter();
        const message = params.message as string;
        try {
          assertSafeToSign(message);
        } catch (err) {
          throw new ProviderRequestError((err as Error).message, "INVALID_PARAMS");
        }
        const confirmed = await showUserConfirmation({
          type: "RGB_SIGN_MESSAGE",
          domain: origin,
          params: { message, origin },
        });
        if (!confirmed) throw new Error("Message signing cancelled by user");
        const mnemonic = getWalletMnemonic();
        if (!mnemonic) throw new Error("Wallet is locked");
        return await runWithAuthority(() => ({
          signature: signRgbMessage(message, origin, mnemonic),
          origin,
        }));
      }

      case "RGB_SIGN_PSBT": {
        const { adapter: rgbSignAdapter } = await getRgbDappAdapter();
        const ext = rgbSignAdapter as Partial<RgbL1DappExtensions>;
        if (
          typeof ext.signRgbPsbt !== "function" ||
          typeof ext.listRgbWalletUtxos !== "function" ||
          typeof ext.finalizeRgbPsbt !== "function"
        ) {
          throw new ProviderRequestError(
            "PSBT signing is not supported by the connected RGB wallet",
            "METHOD_NOT_SUPPORTED",
          );
        }
        const psbt = params.psbt as string;
        const finalize = params.finalize === true;

        let outpoints: string[];
        try {
          outpoints = psbtInputOutpoints(psbt);
        } catch {
          throw new ProviderRequestError("Invalid PSBT: could not decode it", "INVALID_PARAMS");
        }
        const assessment = assessRgbPsbtInputs(outpoints, await ext.listRgbWalletUtxos());
        if (assessment.kind === "unsafe") {
          throw new ProviderRequestError(
            `Refusing to sign: input(s) ${assessment.inputs.join(", ")} are RGB outputs, which can carry assets that signing outside an RGB transfer would destroy`,
            "UNSAFE_PSBT",
          );
        }
        if (assessment.kind === "no-owned-inputs") {
          throw new ProviderRequestError(
            "The PSBT has no input this RGB wallet controls",
            "INVALID_PARAMS",
          );
        }
        const unsafeSighashes = findNonStandardRgbPsbtSighashes(psbt, assessment.owned);
        if (unsafeSighashes.length > 0) {
          throw new ProviderRequestError(
            `Refusing to sign input ${unsafeSighashes[0].index} with sighash ${unsafeSighashes[0].sighash}`,
            "UNSAFE_PSBT",
          );
        }

        const network =
          (await rgbSignAdapter.getConnectionInfo().catch(() => null))?.network ||
          (await getActiveBitcoinNetwork());
        const meta = decodePsbtMeta(bytesToHex(psbtBase64ToBytes(psbt)), network);
        // The wallet's own outputs (change) are marked so a payment stands out;
        // without a matching inspection nothing is marked.
        const inspected = await (
          rgbSignAdapter as {
            inspectRgbPsbt?: (p: string) => Promise<{ outputs: { isMine: boolean }[] }>;
          }
        )
          .inspectRgbPsbt?.(psbt)
          .catch(() => null);
        const reviewedOutputs =
          inspected && inspected.outputs.length === meta.outputs.length
            ? meta.outputs.map((o, i) => ({ ...o, isMine: inspected.outputs[i].isMine }))
            : meta.outputs;
        const confirmed = await showUserConfirmation({
          type: "RGB_SIGN_PSBT",
          domain: domain || "Unknown Origin",
          params: {
            inputCount: meta.inputCount,
            outputCount: meta.outputCount,
            outputs: reviewedOutputs,
            totalOutSats: meta.totalOutSats,
            feeSats: meta.feeSats,
            signInputs: assessment.owned.length,
            finalize,
            layer: rgbSignAdapter.protocolName,
          },
        });
        if (!confirmed) throw new Error("PSBT signing cancelled by user");

        // rgb-lib signs the caller's original bytes; the parse above was only
        // for inspection.
        const signed = await runWithAuthority(() => ext.signRgbPsbt!(psbt));
        const signedInputs = newlySignedInputs(psbt, signed);
        // An input outside the reviewed set means the wallet view was stale —
        // discard the signature rather than hand back something unvetted.
        if (signedInputs.some((i) => !assessment.owned.includes(i))) {
          throw new ProviderRequestError(
            "Refusing to return a PSBT signed on an input that was not reviewed",
            "UNSAFE_PSBT",
          );
        }
        if (!signedInputs.length) {
          throw new ProviderRequestError(
            "The wallet could not sign any input of this PSBT",
            "INVALID_PARAMS",
          );
        }
        const result = finalize
          ? await runWithAuthority(() => ext.finalizeRgbPsbt!(signed))
          : signed;
        return await runWithAuthority(() => ({ psbt: result, signedInputs: signedInputs.length }));
      }

      case "PAY_RGB_INVOICE": {
        const { adapter: rgbPayAdapter } = await getRgbDappAdapter();
        if (!rgbPayAdapter.decodeRgbInvoice) {
          throw new Error("RGB invoice decoding not supported by the RGB wallet");
        }

        let invoiceDetails: Record<string, unknown>;
        try {
          invoiceDetails = (await rgbPayAdapter.decodeRgbInvoice({
            invoice: params.invoice as string,
          })) as Record<string, unknown>;
        } catch (error) {
          throw new Error("Invalid RGB invoice format", { cause: error });
        }

        // One derivation for both the dialog and the send. Reading `amount`
        // alone understated any invoice that carries its value in `assignment`
        // — the user approved 0 while the adapter sent the real figure — and an
        // any-amount invoice is refused outright rather than shown as 0, the
        // same way REQUEST_PAYMENT fails closed on zero-amount Lightning ones.
        const sendAmount = requireRgbInvoiceAmount({
          amount: invoiceDetails.amount,
          assignment: invoiceDetails.assignment as never,
        });
        let feeRate = params.feeRate !== undefined ? Math.ceil(Number(params.feeRate)) : undefined;
        if (feeRate === undefined && rgbPayAdapter.estimateRgbFee) {
          const estimate = await rgbPayAdapter.estimateRgbFee(6).catch(() => null);
          if (estimate?.fee_rate) feeRate = Math.max(1, Math.ceil(estimate.fee_rate));
        }
        feeRate ??= 1;
        const transportEndpoints = canonicalizeRgbTransportEndpoints(
          invoiceDetails.transport_endpoints ?? invoiceDetails.transportEndpoints,
        );

        const confirmed = await showUserConfirmation({
          type: "ASSET_SEND_REQUEST",
          domain: domain || "Unknown Origin",
          params: {
            layer: rgbPayAdapter.protocolName,
            assetId: (invoiceDetails.asset_id as string) || "Unknown",
            amount: sendAmount,
            recipientId: (invoiceDetails.recipient_id as string) || "Unknown",
            invoice: params.invoice as string,
            feeRate,
            transportEndpoints,
            transportEndpointHosts: transportEndpoints.map(rgbTransportEndpointHost),
          },
        });
        if (!confirmed) throw new Error("RGB payment cancelled by user");

        if (!rgbPayAdapter.sendAsset) {
          throw new Error("Asset send not supported by the RGB wallet");
        }

        const invoiceAssetId = invoiceDetails.asset_id as string | undefined;
        await assertRgbTransportHostPermissions(transportEndpoints);
        return await withExclusiveSend(rgbPayAdapter.protocolName, async () => {
          await assertNoUnresolvedOutcome(rgbPayAdapter, invoiceAssetId);
          try {
            const sent = await runWithAuthority(() =>
              rgbPayAdapter.sendAsset!({
                assetId: invoiceDetails.asset_id as string,
                amount: sendAmount,
                recipientId: invoiceDetails.recipient_id as string,
                invoice: params.invoice as string,
                // Rebuilt from the approved figure so the adapter cannot re-derive a
                // different one from a raw assignment shape.
                assignment: { type: "Fungible", value: sendAmount },
                transportEndpoints,
                feeRate,
              }),
            );
            scheduleRgbL1VssBackup(protocolManager);
            return sent;
          } catch (err) {
            if (err instanceof DappAuthorityChangedError) throw err;
            // The dApp gets the same evidence-backed verdict as the popup.
            await attachTransferVerdict(rgbPayAdapter, err, invoiceAssetId);
            throw withNoAvailableUtxosCode(err);
          }
        });
      }

      case "GET_NETWORK_INFO": {
        const connectionInfo = await adapter.getConnectionInfo();
        return {
          network: connectionInfo.network || null,
          block_height: connectionInfo.blockHeight || 0,
          synced: connectionInfo.syncStatus?.synced ?? adapter.isConnected(),
        };
      }

      case "WEBLN_GET_BALANCE": {
        const btcBalance = await adapter.getBtcBalance().catch(() => null);
        const nodeInfo = await adapter.getNodeInfo().catch((): NodeInfo => ({}));
        const lightningSat = getLightningSpendableBalanceSat(nodeInfo);
        const balance = btcBalance?.total ?? lightningSat ?? 0;
        return { balance, currency: "sats" };
      }

      case "WEBLN_REQUEST": {
        // Generic WebLN request dispatch — proxy to the underlying
        // protocol-level method by re-running validation and the type
        // handler.  Restricted to a tight allowlist so a dApp can't
        // sneak in privileged actions (SET_ACTIVE_PROTOCOL, etc.).
        const method = String(params.method || "");
        const ALLOWED = new Set(["getNodeInfo", "listPayments", "decodeInvoice"]);
        if (!ALLOWED.has(method)) {
          throw new Error(`webln.request method not supported: ${method}`);
        }
        if (method === "getNodeInfo") return await adapter.getNodeInfo();
        if (method === "decodeInvoice") {
          return await decodeInvoiceWithFallback(
            protocolManager,
            (params.params as Record<string, unknown>)?.invoice as string,
          );
        }
        if (method === "listPayments") return await adapter.listPayments();
        throw new Error(`webln.request method not implemented: ${method}`);
      }

      case "LNURL_WITHDRAW": {
        const resolved = await resolveLnurlWithdraw(params.lnurl as string);
        const amountSats = params.amount
          ? Number(params.amount)
          : Math.floor(resolved.maxWithdrawable / 1000);
        const amountMsat = amountSats * 1000;
        // Range check before bothering the user. Service's range is in
        // msat; convert to sats for the popup but enforce in msat for
        // exact bound semantics.
        if (amountMsat < resolved.minWithdrawable || amountMsat > resolved.maxWithdrawable) {
          throw new Error(
            `Withdraw amount ${amountSats} sat outside service range ` +
              `[${Math.ceil(resolved.minWithdrawable / 1000)}, ` +
              `${Math.floor(resolved.maxWithdrawable / 1000)}]`,
          );
        }
        const confirmed = await showUserConfirmation({
          type: "LNURL_WITHDRAW",
          domain: domain || "Unknown Origin",
          params: {
            serviceDomain: resolved.domain,
            amountSats,
            maxWithdrawable: Math.floor(resolved.maxWithdrawable / 1000),
            minWithdrawable: Math.ceil(resolved.minWithdrawable / 1000),
            description: resolved.defaultDescription,
            layer: protocolManager.getActiveProtocol() ?? undefined,
          },
        });
        if (!confirmed) throw new Error("LNURL-withdraw cancelled by user");
        const invoiceResult = await runWithAuthority(() =>
          protocolManager.createInvoice({
            amount: amountSats,
            description: resolved.defaultDescription || undefined,
          }),
        );
        await runWithAuthority(() =>
          requestLnurlWithdraw(resolved, invoiceResult.invoice, amountMsat),
        );
        return { invoice: invoiceResult.invoice, amountSats };
      }

      case "LNURL_CHANNEL": {
        const resolved = await resolveLnurlChannel(params.lnurl as string);
        // Surface the parsed peer (pubkey/host/port) in the confirmation
        // popup — a service URI is parsed up-front so a bad URI rejects
        // before we touch funds.
        const confirmed = await showUserConfirmation({
          type: "LNURL_CHANNEL",
          domain: domain || "Unknown Origin",
          params: {
            serviceDomain: resolved.domain,
            nodeUri: resolved.uri,
            peerPubkey: resolved.peer.pubkey,
            peerHost: resolved.peer.host,
            peerPort: resolved.peer.port,
            private: !!params.private,
            layer: adapter.protocolName,
          },
        });
        if (!confirmed) throw new Error("LNURL-channel cancelled by user");

        const nodeInfo = await adapter.getNodeInfo();
        const localPubkey = (nodeInfo.pubkey || nodeInfo.node_pubkey) as string;
        if (!localPubkey) {
          throw new Error(
            "LNURL-channel requires a Lightning node — active protocol does not expose one",
          );
        }

        // Connect to the channel-opener peer first if the active adapter
        // supports it. Most LNURL-channel services require the wallet to
        // initiate the LN peer connection before calling the callback.
        const adapterAny = adapter as unknown as {
          connectPeer?: (peer: { pubkey: string; host: string; port: number }) => Promise<unknown>;
        };
        if (typeof adapterAny.connectPeer === "function") {
          try {
            await runWithAuthority(() => adapterAny.connectPeer!(resolved.peer));
          } catch (err) {
            if (err instanceof DappAuthorityChangedError) throw err;
            log.warn("[LNURL-channel] connectPeer failed (continuing):", err);
          }
        }

        await runWithAuthority(() =>
          requestLnurlChannel(resolved, localPubkey, {
            private: !!params.private,
          }),
        );
        return { success: true };
      }

      default:
        throw new Error(`Unknown web app request type: ${type}`);
    }
  }

  return { handleWebAppRequest, handleConfirmationResponse };
}
