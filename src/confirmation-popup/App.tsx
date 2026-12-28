import { rgbTransportHttpUrls } from "@/lib/transfers/rgb-connection";
import { useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { Spinner } from "@/components/shared/spinner";
import { useTranslation } from "react-i18next";
import { deriveEncryptionKey, decryptData, computeMnemonicFingerprint } from "@/lib/wallet/crypto";
import { isPasswordBackoffError, verifyPasswordWithBackoff } from "@/lib/wallet/password-throttle";
import { usePasswordBackoff } from "@/hooks/use-password-backoff";
import {
  parsePasskeyCredentialRecord,
  unlockMnemonicWithPasskey,
  type PasskeyCredentialRecord,
} from "@/lib/wallet/passkeys";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  ScrollArea,
  Icon,
  Button,
  InfoPanel,
  DisclosureCard,
  SelectableCard,
  ToneBadge,
  Switch,
  Input,
  Card,
} from "kaleido-ui";
import { useDomLocalization } from "@/i18n/dom-localizer";
import { isOfficialRgbUsdt } from "@/lib/assets/known-assets";
import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { formatAssetUnits, officialUsdtAmount } from "./rgb-amount";
import { NOSTR_KIND_NAME_SLUGS, NOSTR_KIND_ACTION_SLUGS } from "@/protocols/nostr/event-kinds";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";
import { CONFIRMATION_POPUP_AUTO_DENY_MS, isConfirmationExpired } from "@/lib/confirmation-timing";
import {
  MAX_WAITING_BULK_DAPP_REQUESTS,
  MAX_WAITING_DAPP_REQUESTS,
  type DappQueueLocation,
} from "@/lib/runtime/dapp-request-queue";
import { useCopy } from "@/hooks/use-copy";
import { getProtocol } from "./protocol";
import { ignoresBlur } from "./blur-policy";
import { payingAccountRow } from "./paying-account";
import { approveShortcutModifier } from "./shortcut";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type PopupState = "loading" | "ready" | "processing" | "success" | "denied" | "error";

/** Minimal shape of react-i18next's `t` — avoids importing its generic TFunction type. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

// Grantable capabilities for the per-origin "Custom" access mode on the
// connect screen. Must match GRANTABLE_CAPABILITIES in permission-store.ts.
const GRANTABLE_CAPABILITY_KEYS = [
  "readWallet",
  "makeInvoice",
  "sendPayment",
  "signMessage",
  "signPsbt",
  "sendBitcoin",
  "issueAsset",
  "trade",
  "nostr",
] as const;

const CAPABILITY_I18N_KEYS: Record<string, { labelKey: string; descKey: string }> = {
  readWallet: {
    labelKey: "confirmation.capabilities.readWallet.label",
    descKey: "confirmation.capabilities.readWallet.desc",
  },
  makeInvoice: {
    labelKey: "confirmation.capabilities.makeInvoice.label",
    descKey: "confirmation.capabilities.makeInvoice.desc",
  },
  sendPayment: {
    labelKey: "confirmation.capabilities.sendPayment.label",
    descKey: "confirmation.capabilities.sendPayment.desc",
  },
  signMessage: {
    labelKey: "confirmation.capabilities.signMessage.label",
    descKey: "confirmation.capabilities.signMessage.desc",
  },
  signPsbt: {
    labelKey: "confirmation.capabilities.signPsbt.label",
    descKey: "confirmation.capabilities.signPsbt.desc",
  },
  sendBitcoin: {
    labelKey: "confirmation.capabilities.sendBitcoin.label",
    descKey: "confirmation.capabilities.sendBitcoin.desc",
  },
  issueAsset: {
    labelKey: "confirmation.capabilities.issueAsset.label",
    descKey: "confirmation.capabilities.issueAsset.desc",
  },
  trade: {
    labelKey: "confirmation.capabilities.trade.label",
    descKey: "confirmation.capabilities.trade.desc",
  },
  nostr: {
    labelKey: "confirmation.capabilities.nostr.label",
    descKey: "confirmation.capabilities.nostr.desc",
  },
};

// Nostr request types that may carry standing "don't ask again" consent.
// NOSTR_SIGN_SCHNORR is deliberately excluded — raw blind signing always
// confirms.
const NOSTR_REMEMBER_TYPES = new Set([
  "NOSTR_SIGN_EVENT",
  "NOSTR_NIP04_ENCRYPT",
  "NOSTR_NIP04_DECRYPT",
  "NOSTR_NIP44_ENCRYPT",
  "NOSTR_NIP44_DECRYPT",
]);

// Confirmations whose follow-up operation contacts another host request access
// for *those exact origins* as part of approval (never a broad all-sites grant).
// CONNECT grants the dApp origin, LNURL grants its callback service, and an RGB
// transfer grants each canonical invoice relay displayed in the review.
const HOST_GRANT_TIMEOUT_MS = 15_000;

/** Exact origin URLs to request as part of an approval, never a broad grant. */
function hostGrantUrls(data: {
  type: string;
  domain?: string;
  params?: ConfirmationParams;
}): string[] {
  if (data.type === "CONNECT_WEBAPP") {
    const origin = data.params?.origin;
    return typeof origin === "string" && origin ? [origin] : [];
  }
  if (data.type === "LNURL_AUTH" || data.type === "LNURL_WITHDRAW") {
    const host = data.type === "LNURL_AUTH" ? data.params?.domain : data.params?.serviceDomain;
    return typeof host === "string" && host ? [`https://${host}`] : [];
  }
  if (data.type === "ASSET_SEND_REQUEST") {
    const urls = rgbTransportHttpUrls(data.params?.transportEndpoints ?? []);
    const needsDns = urls.some((url) => !/^(?:[0-9.]+|\[.*\])$/.test(new URL(url).hostname));
    return needsDns ? [...urls, "https://cloudflare-dns.com"] : urls;
  }
  return [];
}

type RequestPurpose = "auth" | "social" | "messages" | "zap" | "payment" | "blocked" | "unknown";

// Connect-time Nostr permission presets, shown when a nostr client connects.
const NOSTR_PRESET_KEYS = ["paranoid", "reasonable"] as const;
const NOSTR_PRESET_I18N: Record<
  (typeof NOSTR_PRESET_KEYS)[number],
  { labelKey: string; descKey: string }
> = {
  reasonable: {
    labelKey: "confirmation.nostrPresets.reasonableLabel",
    descKey: "confirmation.nostrPresets.reasonableDesc",
  },
  paranoid: {
    labelKey: "confirmation.nostrPresets.paranoidLabel",
    descKey: "confirmation.nostrPresets.paranoidDesc",
  },
};

interface ConfirmationData {
  type: string;
  domain: string;
  params: ConfirmationParams;
  requestId: string;
  timestamp: number;
}

interface ConfirmationParams {
  address?: string;
  amountDisplay?: string;
  chainName?: string;
  dstEid?: number;
  txid?: string;
  allowance?: { remaining?: number };
  amount?: number;
  amounts?: number[];
  amountSats?: number;
  amountMsat?: number;
  amtMsat?: number;
  assetAmount?: number;
  assetId?: string;
  /** CREATE_RGB_INVOICE with no asset id: the invoice accepts any asset. */
  anyAsset?: boolean;
  assignment?: { value?: number };
  /** RGB_ISSUE_ASSET of a UDA: how many attachments the token carries. */
  attachmentCount?: number;
  clientPubkey?: string;
  /** NIP46_CONNECT: name the client sent, if any, and its shortened npub. */
  clientName?: string;
  clientNpub?: string;
  content?: string;
  description?: string;
  details?: string | null;
  destination?: string;
  domain?: string;
  durationSeconds?: number;
  expirySec?: number;
  expirySeconds?: number;
  feeRate?: number;
  feeSats?: number;
  /** RGB_SIGN_PSBT: finalize after signing. */
  finalize?: boolean;
  inputCount?: number;
  invoice?: string;
  k1?: string;
  kind?: number;
  httpAuth?: { url: string; method: string };
  requireNostrReview?: boolean;
  dappQueue?: DappQueueLocation;
  maxWithdrawable?: number;
  /** RGB_ISSUE_ASSET of a UDA/CFA: the main media's type and size. */
  media?: { mime?: string; size?: number } | null;
  memo?: string;
  message?: string;
  minConfirmations?: number;
  minWithdrawable?: number;
  name?: string;
  /** LNURL service host, shown beside the requesting site in the header. */
  serviceDomain?: string;
  nodeUri?: string;
  nostr?: boolean;
  /** CONNECT_WEBAPP: the provider whose call opened the prompt (set by the background). */
  provider?: string;
  /** Nostr prompt for a site already connected via WebLN/WebBTC — no method picker. */
  nostrOnly?: boolean;
  num?: number;
  origin?: string;
  precision?: number;
  outputCount?: number;
  outputs?: Array<{ address: string | null; amountSats: number; isMine?: boolean }>;
  paymentRequest?: string;
  /** Account that pays or receives, set by the background (SPARK / ARKADE / RGB_LN / …). */
  layer?: string;
  /** makeInvoice on Arkade via Intents — real bolt11, not tark1. */
  viaIntents?: boolean;
  solverFeeSats?: number;
  payAmountSats?: number;
  invoiceExpiresAt?: number;
  expiresAt?: number;
  estimatedFeeSats?: number;
  peer?: string;
  prehashed?: boolean;
  preview?: string;
  psbtBytes?: number;
  reason?: string;
  recipientId?: string;
  /** Canonical invoice-bound relays used for exact host-permission requests. */
  transportEndpoints?: string[];
  /** Canonical relay hosts disclosed in the transfer review. */
  transportEndpointHosts?: string[];
  schema?: string;
  sigHash?: string;
  sigType?: string;
  /** RGB_SIGN_PSBT: inputs the RGB wallet will sign. */
  signInputs?: number;
  /** WEBBTC_SIGN_PSBT: each input's sighash and whether the wallet signs it. */
  psbtInputs?: Array<{ index: number; sighash: string; willSign: boolean }>;
  size?: number;
  tags?: string[][];
  tagsCount?: number;
  eventCreatedAt?: number;
  eventSigner?: string;
  /** NOSTR_SIGN_EVENT kind 3: `p` tags in the whole follow list, not just the tags sent. */
  followCount?: number;
  ticker?: string;
  totalOutSats?: number;
  totalSats?: number;
  totalSupply?: number;
  txBytes?: number;
  unlockRequired?: boolean;
  /** CREATE_RGB_INVOICE: witness (sender funds a new output) vs blinded. */
  witness?: boolean;
  /** Instant offers: the asset amount in base units and the price, as decimal strings. */
  offerAmount?: string;
  priceSats?: string;
  /** RGB_CREATE_INSTANT_OFFER: the tokens first move onto an output of their own. */
  needsMove?: boolean;
  /** RGB_CREATE_REVERSE_SWAP: the least the swap pays out, in contract units, and its maker. */
  minReceive?: number;
  makerUrl?: string;
  /** RGB_BUY_INSTANT_OFFER */
  netSpendSats?: number;
  marketFeeSats?: number;
  marketFeeAddress?: string;
  payoutAddress?: string;
  broadcast?: boolean;
  /** ASSET_SEND_REQUEST: on-chain sats paid to the recipient's witness output. */
  witnessAmountSats?: number;
  zapAmountSats?: number;
  zapLnurl?: string;
  zapRecipient?: string;
  zapRelays?: string[];
  zapRequest?: {
    addressableCoordinate?: string;
    contentPreview?: string;
    eventId?: string;
    pubkey?: string;
    recipient?: string;
    relays?: string[];
  };
  zapTargetEvent?: string;
  zapWarnings?: string[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatSats(sats: number): string {
  if (!sats || sats === 0) return "0 sats";
  if (sats === 1) return "1 sat";
  if (sats >= 100_000_000) return `${(sats / 100_000_000).toFixed(8)} BTC`;
  return `${sats.toLocaleString()} sats`;
}

function truncate(s: string, head = 10, tail = 8): string {
  if (!s) return "";
  if (s.length <= head + tail + 3) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

/** Translated Nostr kind name, or undefined if the kind isn't in the registry. */
function translatedKindName(kind: number, t: Translate): string | undefined {
  const slug = NOSTR_KIND_NAME_SLUGS[kind];
  return slug ? t(`confirmation.nostrKinds.names.${slug}`) : undefined;
}

/** Translated plain-language action for a kind, or undefined if we have none. */
function translatedKindAction(kind: number, t: Translate): string | undefined {
  const slug = NOSTR_KIND_ACTION_SLUGS[kind];
  return slug ? t(`confirmation.nostrKinds.actions.${slug}`) : undefined;
}

/** Translated short label: the kind's name if known, else "kind N". */
function translatedKindShort(kind: number, t: Translate): string {
  return translatedKindName(kind, t) ?? t("confirmation.nostrKinds.fallback", { n: kind });
}

/** Translated "Name (kind N)" for known kinds, "kind N" otherwise. */
function translatedFormatKind(kind: number, t: Translate): string {
  const name = translatedKindName(kind, t);
  return name
    ? t("confirmation.nostrKinds.suffix", { name, n: kind })
    : t("confirmation.nostrKinds.fallback", { n: kind });
}

/**
 * Detail rows for a decoded Bitcoin transaction (PSBT sign/finalize/broadcast):
 * per-output destination + amount, total, and fee. When decoding could not
 * recover amounts, an explicit warning row replaces silent omission — the user
 * must know they are approving without seeing where funds go.
 */
function psbtAmountRows(p: ConfirmationParams, t: Translate): DetailRowData[] {
  const outputs = Array.isArray(p.outputs)
    ? (p.outputs as Array<{ address: string | null; amountSats: number; isMine?: boolean }>)
    : null;
  if (!outputs || outputs.length === 0) {
    return [
      {
        label: t("confirmation.details.amounts"),
        value: t("confirmation.details.amountsUnavailable"),
        text: true,
        danger: true,
      },
    ];
  }
  // Every destination must remain visible. Collapsing later outputs into an
  // amount-only summary lets a malicious PSBT hide its payment after output 6.
  const rows = outputs.map((o, i) => ({
    label:
      outputs.length === 1
        ? t("confirmation.details.to")
        : t("confirmation.details.output", { n: i + 1 }),
    value: `${formatSats(o.amountSats)} → ${o.address ?? t("confirmation.details.nonStandardScript")}${
      o.isMine ? ` (${t("confirmation.details.ownOutput")})` : ""
    }`,
    copyable: Boolean(o.address),
  }));
  return [
    ...rows,
    {
      label: t("confirmation.details.totalOut"),
      value:
        p.totalOutSats != null
          ? formatSats(p.totalOutSats)
          : t("confirmation.details.unknownShort"),
    },
    {
      label: t("confirmation.details.networkFee"),
      value: p.feeSats != null ? formatSats(p.feeSats) : t("confirmation.details.feeUnknown"),
      ...(p.feeSats == null ? { danger: true } : {}),
    },
  ];
}

function formatExpiry(seconds: number): string {
  if (seconds >= 3600)
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function getPurpose(type: string, params: ConfirmationParams = {}): RequestPurpose {
  if (type === "BLOCKED_WEBAPP_REQUEST") return "blocked";
  if (
    type === "REQUEST_PAYMENT" ||
    type === "WEBLN_SEND_PAYMENT" ||
    type === "PAYMENT_REQUEST" ||
    type === "ASSET_SEND_REQUEST" ||
    type === "RGB_LN_PAY_INVOICE" ||
    type === "WEBBTC_SEND_TRANSACTION" ||
    type === "WEBBTC_BROADCAST_TX" ||
    type === "BITCOINWALLET_SEND_BITCOIN"
  ) {
    return "payment";
  }
  if (type === "NOSTR_SIGN_EVENT" && Number(params.kind) === 9734) return "zap";
  if (
    type === "CONNECT_WEBAPP" ||
    type === "NIP46_CONNECT" ||
    type === "UNLOCK_WALLET" ||
    type === "LNURL_AUTH" ||
    (type === "NOSTR_SIGN_EVENT" && [22242, 27235].includes(Number(params.kind)))
  ) {
    return "auth";
  }
  if (type.startsWith("NOSTR_NIP04") || type.startsWith("NOSTR_NIP44")) return "messages";
  if (type === "NOSTR_SIGN_EVENT") return "social";
  return "unknown";
}

function purposeShellClass(purpose: RequestPurpose): string {
  return `confirmation-shell confirmation-shell--${purpose}`;
}

function nostrPurposeRows(kind: number, p: ConfirmationParams, t: Translate): DetailRowData[] {
  const tags: string[][] = Array.isArray(p.tags) ? p.tags : [];
  const actionLabel = t("confirmation.hero.action");
  if (kind === 1) {
    const note = typeof p.content === "string" ? p.content : "";
    return [
      { label: actionLabel, value: t("confirmation.nostrEvent.publishNote"), highlight: true },
      // The note itself is what gets published under the user's name.
      ...(note
        ? [
            {
              label: t("confirmation.details.content"),
              value: note.length > 600 ? `${note.slice(0, 600)}…` : note,
              wrap: true,
              text: true,
            },
          ]
        : []),
    ];
  }
  if (kind === 7) {
    const reaction = typeof p.content === "string" && p.content ? p.content : "+";
    const target = tags.find((tag) => tag[0] === "e")?.[1] || "";
    return [
      {
        label: actionLabel,
        value:
          reaction === "-"
            ? t("confirmation.nostrEvent.removeReaction")
            : t("confirmation.nostrEvent.reactToPost"),
        highlight: true,
      },
      { label: t("confirmation.details.reaction"), value: reaction },
      ...(target
        ? [
            {
              label: t("confirmation.details.post"),
              value: truncate(target, 12, 10),
              copyable: true,
            },
          ]
        : []),
    ];
  }
  if (kind === 3) {
    const follows =
      typeof p.followCount === "number"
        ? p.followCount
        : tags.filter((tag) => tag[0] === "p").length;
    return [
      {
        label: actionLabel,
        value: t("confirmation.nostrEvent.updateFollowList", { count: follows }),
        highlight: true,
      },
    ];
  }
  if (kind === 5) {
    return [
      {
        label: actionLabel,
        value: t("confirmation.nostrEvent.deleteEvent"),
        highlight: true,
        danger: true,
      },
    ];
  }
  if (kind === 22242 || kind === 27235) {
    return [
      { label: actionLabel, value: t("confirmation.nostrEvent.signInWithNostr"), highlight: true },
      ...(kind === 27235 && p.httpAuth
        ? [
            ...(URL.canParse(p.httpAuth.url)
              ? [
                  {
                    label: t("confirmation.details.to"),
                    value: new URL(p.httpAuth.url).host,
                    highlight: true,
                    wrap: true,
                  },
                ]
              : []),
            {
              label: t("confirmation.details.url", { defaultValue: "URL" }),
              value: `${p.httpAuth.method} ${p.httpAuth.url}`,
              wrap: true,
            },
          ]
        : []),
    ];
  }
  if (kind === 10133) {
    return [
      {
        label: actionLabel,
        value: t("confirmation.nostrEvent.updatePaymentTargets"),
        highlight: true,
      },
    ];
  }
  return [];
}

function zapPaymentRows(p: ConfirmationParams, t: Translate): DetailRowData[] {
  const zap = p.zapRequest;
  if (!zap || typeof zap !== "object") return [];
  return [
    {
      label: t("confirmation.details.zapFlow"),
      value: t("confirmation.details.zapFlowFound"),
      text: true,
      highlight: true,
    },
    ...(zap.pubkey
      ? [
          {
            label: t("confirmation.details.zapSender"),
            value: truncate(String(zap.pubkey), 12, 10),
            copyable: true,
          },
        ]
      : []),
    ...(zap.recipient
      ? [
          {
            label: t("confirmation.details.zapRecipient"),
            value: truncate(String(zap.recipient), 12, 10),
            copyable: true,
          },
        ]
      : []),
    ...(zap.eventId || zap.addressableCoordinate
      ? [
          {
            label: t("confirmation.details.zapTarget"),
            value: truncate(String(zap.eventId || zap.addressableCoordinate), 12, 10),
            copyable: true,
          },
        ]
      : []),
    ...(Array.isArray(zap.relays) && zap.relays.length > 0
      ? [{ label: t("confirmation.details.receiptRelays"), value: String(zap.relays.length) }]
      : []),
    ...(zap.contentPreview
      ? [
          {
            label: t("confirmation.details.zapComment"),
            value: truncate(String(zap.contentPreview), 28, 20),
          },
        ]
      : []),
  ];
}

// ---------------------------------------------------------------------------
// Request type definitions
// ---------------------------------------------------------------------------

/** Sats per whole unit of the asset, rounded to whole sats. */
function pricePerUnit(p: ConfirmationParams): string {
  const units = Number(p.offerAmount ?? 0);
  if (!units) return "-";
  const perUnit = (Number(p.priceSats ?? 0) * 10 ** (p.precision ?? 0)) / units;
  return `${Math.round(perUnit).toLocaleString()} sat`;
}

interface RequestConfig {
  titleKey: string;
  subtitleKey: string;
  icon: string;
  danger: boolean;
  warningKey: string;
  /** Optional large hero value (amount, action label, …). Omit or return null to skip. */
  hero?:
    | ((
        params: ConfirmationParams,
        t: Translate,
      ) => { label: string; value: string; sub?: string; usdt?: boolean } | null)
    | null;
  details: (
    params: ConfirmationParams,
    t: Translate,
  ) => Array<{
    label: string;
    value: string;
    copyable?: boolean;
    highlight?: boolean;
    danger?: boolean;
    /** Low-level/technical row — hidden under the "Technical details" toggle. */
    advanced?: boolean;
  }>;
}

/** The verb on the approve button; anything not listed reads "Allow". */
const APPROVE_ACTIONS: Record<
  string,
  "connect" | "sign" | "pay" | "send" | "broadcast" | "create" | "unlock"
> = {
  CONNECT_WEBAPP: "connect",
  NIP46_CONNECT: "connect",
  NOSTR_SIGN_EVENT: "sign",
  NOSTR_SIGN_SCHNORR: "sign",
  SIGN_MESSAGE: "sign",
  RGB_SIGN_MESSAGE: "sign",
  WEBBTC_SIGN_PSBT: "sign",
  WEBBTC_SIGN_MESSAGE: "sign",
  BITCOINWALLET_SIGN_MESSAGE: "sign",
  RGB_SIGN_PSBT: "sign",
  REQUEST_PAYMENT: "pay",
  WEBLN_SEND_PAYMENT: "pay",
  PAYMENT_REQUEST: "pay",
  RGB_LN_PAY_INVOICE: "pay",
  WEBBTC_SEND_TRANSACTION: "send",
  ASSET_SEND_REQUEST: "send",
  WEBBTC_BROADCAST_TX: "broadcast",
  WEBLN_MAKE_INVOICE: "create",
  INVOICE_REQUEST: "create",
  CREATE_RGB_INVOICE: "create",
  RGB_LN_MAKE_INVOICE: "create",
  RGB_CREATE_UTXOS: "create",
  RGB_BURN_ASSET: "send",
  RGB_ISSUE_ASSET: "create",
  RGB_CREATE_INSTANT_OFFER: "sign",
  RGB_CANCEL_INSTANT_OFFER: "send",
  RGB_BUY_INSTANT_OFFER: "pay",
  RGB_CREATE_REVERSE_SWAP: "create",
  UNLOCK_WALLET: "unlock",
};

const REQUEST_CONFIGS: Record<string, RequestConfig> = {
  REQUEST_PAYMENT: {
    titleKey: "confirmation.requests.lightningPayment.title",
    subtitleKey: "confirmation.requests.lightningPayment.subtitle",
    icon: "bolt",
    danger: true,
    warningKey: "confirmation.requests.lightningPayment.warning",
    hero: (p, t) => ({
      label: p.zapRequest ? t("confirmation.hero.zapPayment") : t("confirmation.hero.youWillSend"),
      value:
        p.amountMsat != null
          ? formatSats(p.amountMsat / 1000)
          : p.amountSats
            ? formatSats(p.amountSats)
            : t("confirmation.hero.amountUnknown"),
      sub: p.description || undefined,
    }),
    details: (p, t) => [
      ...zapPaymentRows(p, t),
      {
        label: t("confirmation.details.destination"),
        value: truncate(p.destination || "", 12, 10),
        copyable: true,
        danger: false,
      },
      {
        label: t("confirmation.details.invoice"),
        value: truncate(p.invoice || "", 12, 10),
        copyable: true,
      },
      ...(p.allowance
        ? [
            {
              label: t("confirmation.details.dailyAllowanceLeft"),
              value: formatSats(Number(p.allowance.remaining ?? 0)),
            },
          ]
        : []),
    ],
  },

  NOSTR_SIGN_EVENT: {
    titleKey: "confirmation.requests.nostrSignEvent.title",
    subtitleKey: "confirmation.requests.nostrSignEvent.subtitle",
    icon: "edit_document",
    danger: true,
    warningKey: "confirmation.requests.nostrSignEvent.warning",
    hero: (p, t) => {
      const kind = Number(p.kind ?? -1);
      // NIP-57 zap request: show the sats amount (and recipient) instead of an
      // opaque "Signing kind 9734" — the amount/recipient are surfaced from the
      // event tags by the background handler.
      if (kind === 9734) {
        return {
          label: t("confirmation.hero.zap"),
          value: p.zapAmountSats
            ? formatSats(Number(p.zapAmountSats))
            : t("confirmation.hero.zapRequest"),
          sub: p.zapRecipient
            ? t("confirmation.hero.zapTo", { recipient: truncate(String(p.zapRecipient), 10, 8) })
            : undefined,
        };
      }
      // Lead with the plain-language action ("Save app settings"); keep the
      // technical kind as a subtitle for anyone who wants it.
      const action = translatedKindAction(kind, t);
      return {
        label: t("confirmation.hero.thisWill"),
        value: action ?? t("confirmation.hero.signKind", { kind: translatedKindShort(kind, t) }),
        sub: translatedFormatKind(kind, t),
      };
    },
    details: (p, t) => {
      const kind = Number(p.kind ?? -1);
      const tags: string[][] = Array.isArray(p.tags) ? p.tags : [];
      const totalTags = Number(p.tagsCount ?? tags.length);
      // Zap amount/recipient stay in the primary view — they're the point of a
      // zap. Everything else (raw tags, full content) is technical detail.
      const zapRows =
        kind === 9734
          ? [
              ...(p.zapAmountSats
                ? [
                    {
                      label: t("confirmation.details.zapAmount"),
                      value: formatSats(Number(p.zapAmountSats)),
                      highlight: true,
                    },
                  ]
                : []),
              ...(p.zapRecipient
                ? [
                    {
                      label: t("confirmation.hero.recipient"),
                      value: truncate(String(p.zapRecipient), 12, 10),
                      copyable: true,
                    },
                  ]
                : []),
              ...(Array.isArray(p.zapRelays) && p.zapRelays.length > 0
                ? [
                    {
                      label: t("confirmation.details.receiptRelays"),
                      value: String(p.zapRelays.length),
                    },
                  ]
                : []),
              ...(p.zapTargetEvent
                ? [
                    {
                      label: t("confirmation.details.zapTarget"),
                      value: truncate(String(p.zapTargetEvent), 12, 10),
                      copyable: true,
                    },
                  ]
                : []),
              ...(p.zapLnurl
                ? [
                    {
                      label: t("confirmation.details.lnurl"),
                      value: truncate(String(p.zapLnurl), 12, 10),
                      copyable: true,
                    },
                  ]
                : []),
              ...(Array.isArray(p.zapWarnings) && p.zapWarnings.length > 0
                ? [
                    {
                      label: t("confirmation.details.warningLabel"),
                      value: p.zapWarnings.join(", "),
                      danger: true,
                    },
                  ]
                : []),
            ]
          : [];
      return [
        ...nostrPurposeRows(kind, p, t),
        ...zapRows,
        {
          label: t("confirmation.details.eventKind"),
          value: translatedFormatKind(kind, t),
          advanced: true,
        },
        { label: t("confirmation.details.tags"), value: String(totalTags), advanced: true },
        {
          label: "NIP-01",
          value: JSON.stringify([
            0,
            p.eventSigner,
            p.eventCreatedAt,
            kind,
            tags,
            p.content,
          ]).replace(
            /[\u007f-\uffff]/g,
            (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
          ),
          copyable: true,
          advanced: true,
          wrap: true,
        },
      ];
    },
  },

  NOSTR_SIGN_SCHNORR: {
    titleKey: "confirmation.requests.nostrSignSchnorr.title",
    subtitleKey: "confirmation.requests.nostrSignSchnorr.subtitle",
    icon: "signature",
    danger: true,
    warningKey: "confirmation.requests.nostrSignSchnorr.warning",
    hero: (p, t) => ({
      label: p.prehashed ? t("confirmation.hero.digest") : t("confirmation.hero.message"),
      value: p.prehashed
        ? truncate(String(p.sigHash || ""), 10, 8)
        : truncate(String(p.message || ""), 18, 12),
    }),
    details: (p, t) =>
      p.prehashed
        ? [
            {
              label: t("confirmation.details.hash32"),
              value: String(p.sigHash || ""),
              copyable: true,
            },
          ]
        : [
            {
              label: t("confirmation.hero.message"),
              value: String(p.message || ""),
              copyable: true,
            },
            {
              label: t("confirmation.hero.digest"),
              value: truncate(String(p.sigHash || ""), 10, 8),
              copyable: true,
            },
          ],
  },

  NOSTR_NIP04_ENCRYPT: {
    titleKey: "confirmation.requests.nostrNip04Encrypt.title",
    subtitleKey: "confirmation.requests.nostrNip04Encrypt.subtitle",
    icon: "lock",
    danger: false,
    warningKey: "confirmation.requests.nostrNip04Encrypt.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.recipient"),
      value: truncate(p.peer || "", 8, 8),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.recipientPubkey"), value: p.peer || "", copyable: true },
      {
        label: t("confirmation.details.preview"),
        value: p.preview ? truncate(p.preview, 60, 0) : t("confirmation.details.previewEmpty"),
      },
    ],
  },

  NOSTR_NIP04_DECRYPT: {
    titleKey: "confirmation.requests.nostrNip04Decrypt.title",
    subtitleKey: "confirmation.requests.nostrNip04Decrypt.subtitle",
    icon: "lock_open",
    danger: true,
    warningKey: "confirmation.requests.nostrNip04Decrypt.warning",
    hero: (p, t) => ({ label: t("confirmation.hero.sender"), value: truncate(p.peer || "", 8, 8) }),
    details: (p, t) => [
      {
        label: t("confirmation.hero.action"),
        value: t("confirmation.details.revealContent"),
        text: true,
        highlight: true,
      },
      { label: t("confirmation.details.senderPubkey"), value: p.peer || "", copyable: true },
    ],
  },

  NOSTR_NIP44_ENCRYPT: {
    titleKey: "confirmation.requests.nostrNip44Encrypt.title",
    subtitleKey: "confirmation.requests.nostrNip44Encrypt.subtitle",
    icon: "lock",
    danger: false,
    warningKey: "confirmation.requests.nostrNip44Encrypt.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.recipient"),
      value: truncate(p.peer || "", 8, 8),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.recipientPubkey"), value: p.peer || "", copyable: true },
      {
        label: t("confirmation.details.preview"),
        value: p.preview ? truncate(p.preview, 60, 0) : t("confirmation.details.previewEmpty"),
      },
    ],
  },

  NOSTR_NIP44_DECRYPT: {
    titleKey: "confirmation.requests.nostrNip44Decrypt.title",
    subtitleKey: "confirmation.requests.nostrNip44Decrypt.subtitle",
    icon: "lock_open",
    danger: true,
    warningKey: "confirmation.requests.nostrNip44Decrypt.warning",
    hero: (p, t) => ({ label: t("confirmation.hero.sender"), value: truncate(p.peer || "", 8, 8) }),
    details: (p, t) => [
      {
        label: t("confirmation.hero.action"),
        value: t("confirmation.details.revealContent"),
        text: true,
        highlight: true,
      },
      { label: t("confirmation.details.senderPubkey"), value: p.peer || "", copyable: true },
    ],
  },

  WEBLN_SEND_PAYMENT: {
    titleKey: "confirmation.requests.sendPayment.title",
    subtitleKey: "confirmation.requests.lightningPayment.subtitle",
    icon: "bolt",
    danger: true,
    warningKey: "confirmation.requests.lightningPayment.warning",
    hero: (p, t) => ({
      label: p.zapRequest ? t("confirmation.hero.zapPayment") : t("confirmation.hero.youWillSend"),
      value: p.amountSats ? formatSats(p.amountSats) : t("confirmation.hero.amountUnknown"),
      sub: p.description || undefined,
    }),
    details: (p, t) => [
      ...zapPaymentRows(p, t),
      ...(p.estimatedFeeSats
        ? [
            {
              label: t("confirmation.details.estimatedFee", {
                defaultValue: "Estimated fee",
              }),
              value: formatSats(Number(p.estimatedFeeSats)),
            },
          ]
        : []),
      {
        label: t("confirmation.details.destination"),
        value: truncate(p.destination || "", 12, 10),
        copyable: true,
        danger: false,
      },
      {
        label: t("confirmation.details.description"),
        value: p.description || t("confirmation.details.noDescription"),
      },
      {
        label: t("confirmation.details.invoice"),
        value: truncate(p.invoice || "", 12, 10),
        copyable: true,
      },
      ...(p.allowance
        ? [
            {
              label: t("confirmation.details.dailyAllowanceLeft"),
              value: formatSats(Number(p.allowance.remaining ?? 0)),
            },
          ]
        : []),
    ],
  },

  WEBLN_MAKE_INVOICE: {
    titleKey: "confirmation.requests.createInvoice.title",
    subtitleKey: "confirmation.requests.invoiceCreation.subtitle",
    icon: "receipt_long",
    danger: false,
    warningKey: "confirmation.requests.invoiceCreation.warning",
    hero: (p, t) =>
      p.amountSats
        ? {
            label: t("confirmation.hero.youWillReceive"),
            value: formatSats(p.amountSats),
            sub: p.viaIntents ? t("paymentsUx.viaLightningIntents") : undefined,
          }
        : {
            label: t("confirmation.hero.action"),
            value: t("confirmation.hero.createInvoiceAnyAmount"),
          },
    details: (p, t) => [
      ...(p.viaIntents
        ? [
            {
              label: t("paymentsUx.realLnInvoice"),
              value: t("paymentsUx.realLnInvoiceDetail"),
              text: true,
              highlight: true,
            },
          ]
        : []),
      {
        label: t("confirmation.details.description"),
        value: p.memo || t("confirmation.details.noDescription"),
      },
      ...(typeof p.solverFeeSats === "number"
        ? [
            {
              label: t("paymentsUx.solverFee"),
              value: formatSats(p.solverFeeSats),
            },
          ]
        : []),
      ...(typeof p.payAmountSats === "number"
        ? [
            {
              label: t("paymentsUx.amount"),
              value: formatSats(p.payAmountSats),
            },
          ]
        : []),
      // Only the Arkade Intents path quotes an invoice before approval; other
      // wallets create it after the user approves.
      ...(p.paymentRequest
        ? [
            {
              label: t("confirmation.details.invoice"),
              value: truncate(p.paymentRequest, 12, 10),
              copyable: true,
            },
          ]
        : []),
    ],
  },

  SIGN_MESSAGE: {
    titleKey: "confirmation.requests.signMessage.title",
    subtitleKey: "confirmation.requests.signMessage.subtitle",
    icon: "signature",
    danger: true,
    warningKey: "confirmation.requests.signMessage.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.message"),
      value: truncate(p.message || "", 20, 20),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.fullMessage"), value: p.message || "", copyable: true },
    ],
  },

  RGB_SIGN_MESSAGE: {
    titleKey: "confirmation.requests.signMessage.title",
    subtitleKey: "confirmation.requests.signMessage.subtitle",
    icon: "signature",
    danger: true,
    warningKey: "confirmation.requests.signMessage.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.message"),
      value: truncate(p.message || "", 20, 20),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.fullMessage"), value: p.message || "", copyable: true },
    ],
  },

  WEBBTC_SIGN_PSBT: {
    titleKey: "confirmation.requests.signPsbt.title",
    subtitleKey: "confirmation.requests.signPsbt.subtitle",
    icon: "edit_document",
    danger: true,
    warningKey: "confirmation.requests.signPsbt.warning",
    hero: (p, t) => ({
      label:
        p.totalOutSats != null
          ? t("confirmation.hero.transactionTotal")
          : t("confirmation.hero.action"),
      value:
        p.totalOutSats != null
          ? formatSats(p.totalOutSats)
          : p.inputCount != null
            ? t("confirmation.hero.signInputPsbt", { count: p.inputCount })
            : t("confirmation.hero.signPsbtAction"),
      sub:
        p.inputCount != null && p.outputCount != null
          ? t("confirmation.hero.ioSummary", { inputs: p.inputCount, outputs: p.outputCount })
          : undefined,
    }),
    details: (p, t) => [
      ...psbtAmountRows(p, t),
      ...(p.psbtInputs ?? []).map((input) => ({
        label: t("confirmation.details.input", { n: input.index + 1 }),
        value: t(
          input.willSign
            ? "confirmation.details.psbtInputWillSign"
            : "confirmation.details.psbtInputNotSigned",
          { sighash: input.sighash },
        ),
        highlight: input.willSign,
      })),
      {
        label: t("confirmation.details.inputs"),
        value: p.inputCount != null ? String(p.inputCount) : t("confirmation.details.unknownShort"),
        advanced: true,
      },
      {
        label: t("confirmation.details.outputs"),
        value:
          p.outputCount != null ? String(p.outputCount) : t("confirmation.details.unknownShort"),
        advanced: true,
      },
      {
        label: t("confirmation.details.size"),
        value:
          p.psbtBytes != null
            ? t("confirmation.details.bytes", { n: p.psbtBytes })
            : t("confirmation.details.unknownShort"),
        advanced: true,
      },
    ],
  },

  WEBBTC_SIGN_MESSAGE: {
    titleKey: "confirmation.requests.signMessage.title",
    subtitleKey: "confirmation.requests.signBip322Message.subtitle",
    icon: "signature",
    danger: true,
    warningKey: "confirmation.requests.signBip322Message.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.message"),
      value: truncate(p.message || "", 20, 20),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.fullMessage"), value: p.message || "", copyable: true },
      {
        label: t("confirmation.details.address"),
        value: truncate(p.address || "", 12, 10),
        copyable: true,
      },
    ],
  },

  WEBBTC_FINALIZE_PSBT: {
    titleKey: "confirmation.requests.finalizePsbt.title",
    subtitleKey: "confirmation.requests.finalizePsbt.subtitle",
    icon: "check_circle",
    danger: false,
    warningKey: "confirmation.requests.finalizePsbt.warning",
    hero: (p, t) => ({
      label:
        p.totalOutSats != null
          ? t("confirmation.hero.transactionTotal")
          : t("confirmation.hero.action"),
      value:
        p.totalOutSats != null
          ? formatSats(p.totalOutSats)
          : p.inputCount != null
            ? t("confirmation.hero.finalizeInputTx", { count: p.inputCount })
            : t("confirmation.hero.finalizePsbtAction"),
      sub:
        p.inputCount != null && p.outputCount != null
          ? t("confirmation.hero.ioSummary", { inputs: p.inputCount, outputs: p.outputCount })
          : undefined,
    }),
    details: (p, t) => [
      ...psbtAmountRows(p, t),
      {
        label: t("confirmation.details.inputs"),
        value: p.inputCount != null ? String(p.inputCount) : t("confirmation.details.unknownShort"),
        advanced: true,
      },
      {
        label: t("confirmation.details.outputs"),
        value:
          p.outputCount != null ? String(p.outputCount) : t("confirmation.details.unknownShort"),
        advanced: true,
      },
    ],
  },

  WEBBTC_BROADCAST_TX: {
    titleKey: "confirmation.requests.broadcastTx.title",
    subtitleKey: "confirmation.requests.broadcastTx.subtitle",
    icon: "cloud_upload",
    danger: true,
    warningKey: "confirmation.requests.broadcastTx.warning",
    hero: (p, t) => ({
      label:
        p.totalOutSats != null
          ? t("confirmation.hero.transactionTotal")
          : t("confirmation.hero.action"),
      value:
        p.totalOutSats != null
          ? formatSats(p.totalOutSats)
          : t("confirmation.hero.broadcastToNetwork"),
    }),
    details: (p, t) => [
      ...(Array.isArray(p.outputs) && p.outputs.length ? psbtAmountRows(p, t) : []),
      {
        label: t("confirmation.details.size"),
        value:
          p.txBytes != null
            ? t("confirmation.details.bytes", { n: p.txBytes })
            : t("confirmation.details.unknownShort"),
        advanced: true,
      },
    ],
  },

  BITCOINWALLET_SIGN_MESSAGE: {
    titleKey: "confirmation.requests.signMessage.title",
    subtitleKey: "confirmation.requests.signBitcoinMessage.subtitle",
    icon: "signature",
    danger: true,
    warningKey: "confirmation.requests.signBitcoinMessage.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.message"),
      value: truncate(p.message || "", 20, 20),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.fullMessage"), value: p.message || "", copyable: true },
      {
        label: t("confirmation.details.format"),
        value:
          p.sigType === "bip322-simple"
            ? t("confirmation.details.bip322")
            : t("confirmation.details.ecdsa"),
      },
    ],
  },

  WEBBTC_SEND_TRANSACTION: {
    titleKey: "confirmation.requests.sendBitcoin.title",
    subtitleKey: "confirmation.requests.sendBitcoin.subtitle",
    icon: "send",
    danger: true,
    warningKey: "confirmation.requests.sendBitcoin.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.youWillSend"),
      value: p.amountSats ? formatSats(p.amountSats) : t("confirmation.hero.amountUnknown"),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.address"),
        value: truncate(p.address || "", 12, 10),
        copyable: true,
      },
    ],
  },

  LNURL_AUTH: {
    titleKey: "confirmation.requests.lnurlAuth.title",
    subtitleKey: "confirmation.requests.lnurlAuth.subtitle",
    icon: "key",
    danger: false,
    warningKey: "confirmation.requests.lnurlAuth.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.authenticateTo"),
      value: p.domain || t("common.unknown"),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.challenge"), value: String(p.k1 || "").slice(0, 16) },
    ],
  },

  LNURL_WITHDRAW: {
    titleKey: "confirmation.requests.lnurlWithdraw.title",
    subtitleKey: "confirmation.requests.lnurlWithdraw.subtitle",
    icon: "download",
    danger: false,
    warningKey: "confirmation.requests.lnurlWithdraw.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.maxWithdrawable"),
      value: p.maxWithdrawable ? formatSats(p.maxWithdrawable) : t("common.unknown"),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.service"), value: p.serviceDomain || t("common.unknown") },
      {
        label: t("confirmation.details.description"),
        value: p.description || t("confirmation.details.noDescription"),
      },
      {
        label: t("confirmation.details.min"),
        value: formatSats(p.minWithdrawable ?? 0),
      },
      {
        label: t("confirmation.details.max"),
        value: p.maxWithdrawable ? formatSats(p.maxWithdrawable) : t("common.unknown"),
      },
    ],
  },

  LNURL_CHANNEL: {
    titleKey: "confirmation.requests.lnurlChannel.title",
    subtitleKey: "confirmation.requests.lnurlChannel.subtitle",
    icon: "cable",
    danger: false,
    warningKey: "confirmation.requests.lnurlChannel.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.channelWith"),
      value: p.nodeUri || t("common.unknown"),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.service"), value: p.serviceDomain || t("common.unknown") },
      {
        label: t("confirmation.details.nodeUri"),
        value: truncate(p.nodeUri || "", 14, 14),
        copyable: true,
      },
    ],
  },

  PAYMENT_REQUEST: {
    titleKey: "confirmation.requests.lightningPayment.title",
    subtitleKey: "confirmation.requests.lightningPayment.subtitle",
    icon: "bolt",
    danger: true,
    warningKey: "confirmation.requests.lightningPaymentShortWarning",
    hero: (p, t) => ({
      label: t("confirmation.hero.youWillSend"),
      value: p.amountSats
        ? formatSats(p.amountSats)
        : p.invoice
          ? t("confirmation.hero.seeInvoice")
          : t("confirmation.hero.amountUnknown"),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.invoice"),
        value: truncate(p.invoice || "", 14, 10),
        copyable: true,
      },
    ],
  },

  INVOICE_REQUEST: {
    titleKey: "confirmation.requests.invoiceCreation.title",
    subtitleKey: "confirmation.requests.invoiceCreation.subtitle",
    icon: "receipt_long",
    danger: false,
    warningKey: "confirmation.requests.invoiceCreation.warning",
    hero: (p, t) =>
      p.amtMsat
        ? {
            label: t("confirmation.hero.youWillReceive"),
            value: formatSats(Math.floor(p.amtMsat / 1000)),
          }
        : {
            label: t("confirmation.hero.action"),
            value: t("confirmation.hero.createInvoiceAnyAmount"),
          },
    details: (p, t) => [
      {
        label: t("confirmation.details.description"),
        value: p.description || t("confirmation.details.noDescription"),
      },
      { label: t("confirmation.details.expiry"), value: formatExpiry(p.expirySec || 3600) },
    ],
  },

  CREATE_RGB_INVOICE: {
    titleKey: "confirmation.requests.rgbInvoice.title",
    subtitleKey: "confirmation.requests.rgbInvoice.subtitle",
    icon: "token",
    danger: false,
    warningKey: "confirmation.requests.rgbInvoice.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.receiveAsset"),
      value: p.anyAsset
        ? t("confirmation.hero.anyAsset")
        : isOfficialRgbUsdt(p.assetId)
          ? (officialUsdtAmount(p.assetId, p.amount) ?? "USDT")
          : truncate(p.assetId || t("confirmation.hero.unknownAsset"), 10, 8),
      usdt: isOfficialRgbUsdt(p.assetId),
      sub: t("confirmation.hero.validFor", { duration: formatExpiry(p.durationSeconds || 3600) }),
    }),
    details: (p, t) => [
      p.anyAsset
        ? {
            label: t("confirmation.details.assetId"),
            value: t("confirmation.hero.anyAsset"),
            highlight: true,
          }
        : {
            label: t("confirmation.details.assetId"),
            value: truncate(p.assetId || "", 12, 10),
            copyable: true,
            highlight: true,
          },
      ...(p.amount !== undefined
        ? [
            {
              label: t("confirmation.details.amount"),
              value: officialUsdtAmount(p.assetId, p.amount) ?? Number(p.amount).toLocaleString(),
              highlight: true,
            },
          ]
        : []),
      {
        label: t("confirmation.details.invoiceType"),
        value: p.witness ? t("confirmation.details.witness") : t("confirmation.details.blinded"),
      },
      { label: t("confirmation.details.minConfirmations"), value: String(p.minConfirmations || 1) },
      { label: t("confirmation.details.validFor"), value: formatExpiry(p.durationSeconds || 3600) },
    ],
  },

  RGB_CANCEL_RECEIVE: {
    titleKey: "confirmation.requests.cancelRgbReceive.title",
    subtitleKey: "confirmation.requests.cancelRgbReceive.subtitle",
    icon: "token",
    danger: false,
    warningKey: "confirmation.requests.cancelRgbReceive.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.action"),
      value: t("confirmation.hero.cancelReceive"),
      sub: p.anyAsset
        ? t("confirmation.hero.anyAsset")
        : isOfficialRgbUsdt(p.assetId)
          ? (officialUsdtAmount(p.assetId, p.amount) ?? "USDT")
          : truncate(p.assetId || t("confirmation.hero.unknownAsset"), 10, 8),
      usdt: isOfficialRgbUsdt(p.assetId),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.hero.recipient"),
        value: truncate(p.recipientId || "", 12, 10),
        copyable: true,
        highlight: true,
      },
      p.anyAsset
        ? { label: t("confirmation.details.assetId"), value: t("confirmation.hero.anyAsset") }
        : {
            label: t("confirmation.details.assetId"),
            value: truncate(p.assetId || "", 12, 10),
            copyable: true,
          },
      ...(p.amount !== undefined
        ? [
            {
              label: t("confirmation.details.amount"),
              value: officialUsdtAmount(p.assetId, p.amount) ?? Number(p.amount).toLocaleString(),
            },
          ]
        : []),
      {
        label: t("confirmation.details.invoiceType"),
        value: p.witness ? t("confirmation.details.witness") : t("confirmation.details.blinded"),
      },
    ],
  },

  RGB_SIGN_PSBT: {
    titleKey: "confirmation.requests.rgbSignPsbt.title",
    subtitleKey: "confirmation.requests.rgbSignPsbt.subtitle",
    icon: "edit_document",
    danger: true,
    warningKey: "confirmation.requests.rgbSignPsbt.warning",
    hero: (p, t) => ({
      label:
        p.totalOutSats != null
          ? t("confirmation.hero.transactionTotal")
          : t("confirmation.hero.action"),
      value:
        p.totalOutSats != null ? formatSats(p.totalOutSats) : t("confirmation.hero.signPsbtAction"),
      sub: t("confirmation.hero.signOwnInputs", {
        n: p.signInputs ?? 0,
        total: p.inputCount ?? 0,
      }),
    }),
    details: (p, t) => [
      ...psbtAmountRows(p, t),
      {
        label: t("confirmation.details.signedInputs"),
        value: `${p.signInputs ?? 0} / ${p.inputCount ?? 0}`,
        highlight: true,
      },
      ...(p.finalize
        ? [
            {
              label: t("confirmation.details.finalize"),
              value: t("confirmation.details.finalizeYes"),
            },
          ]
        : []),
    ],
  },

  RGB_CREATE_UTXOS: {
    titleKey: "confirmation.requests.createRgbUtxos.title",
    subtitleKey: "confirmation.requests.createRgbUtxos.subtitle",
    icon: "token",
    danger: true,
    warningKey: "confirmation.requests.createRgbUtxos.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.thisWill"),
      value: t("confirmation.hero.createUtxos", { num: p.num ?? 0 }),
      sub: t("confirmation.hero.utxoTotal", { amount: formatSats(p.totalSats ?? 0) }),
    }),
    details: (p, t) => [
      { label: t("confirmation.details.utxoCount"), value: String(p.num ?? 0), highlight: true },
      { label: t("confirmation.details.utxoSize"), value: formatSats(p.size ?? 0) },
      {
        label: t("confirmation.details.totalOut"),
        value: formatSats(p.totalSats ?? 0),
        highlight: true,
      },
      {
        label: t("confirmation.details.feeRate"),
        value: p.feeRate ? `${p.feeRate} sat/vB` : t("confirmation.details.feeRateDefault"),
      },
    ],
  },

  RGB_BURN_ASSET: {
    titleKey: "confirmation.requests.burnRgbAsset.title",
    subtitleKey: "confirmation.requests.burnRgbAsset.subtitle",
    icon: "token",
    danger: true,
    warningKey: "confirmation.requests.burnRgbAsset.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.thisWill"),
      value: t("confirmation.hero.burnAsset", {
        amount: `${p.amountDisplay ?? p.amount ?? ""}${p.ticker ? ` ${p.ticker}` : ""}`,
      }),
      sub: p.chainName ?? "",
    }),
    details: (p, t) => [
      { label: t("confirmation.details.payoutChain"), value: p.chainName ?? "", highlight: true },
      {
        label: t("confirmation.details.address"),
        value: p.address ?? "",
        copyable: true,
        highlight: true,
      },
      { label: t("confirmation.details.payoutEndpoint"), value: String(p.dstEid ?? "") },
      {
        label: t("confirmation.details.assetId"),
        value: truncate(p.assetId || "", 12, 10),
        copyable: true,
      },
      {
        label: t("confirmation.details.networkFee"),
        value: p.feeSats != null ? formatSats(p.feeSats) : t("confirmation.details.feeUnknown"),
      },
      { label: t("confirmation.details.feeRate"), value: `${p.feeRate ?? ""} sat/vB` },
      {
        label: t("confirmation.details.minConfirmations"),
        value: String(p.minConfirmations ?? ""),
      },
    ],
  },

  RGB_SHARE_BURN_PROOF: {
    titleKey: "confirmation.requests.shareBurnProof.title",
    subtitleKey: "confirmation.requests.shareBurnProof.subtitle",
    icon: "verified",
    danger: false,
    warningKey: "confirmation.requests.shareBurnProof.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.action"),
      value: t("confirmation.hero.shareBurnProof"),
      sub: p.chainName ?? truncate(p.assetId || "", 10, 8),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.burnTxid"),
        value: truncate(p.txid || "", 12, 10),
        copyable: true,
        highlight: true,
      },
      {
        label: t("confirmation.details.assetId"),
        value: truncate(p.assetId || "", 12, 10),
        copyable: true,
      },
      ...(p.address
        ? [
            { label: t("confirmation.details.payoutChain"), value: p.chainName ?? "" },
            { label: t("confirmation.details.address"), value: p.address, copyable: true },
          ]
        : []),
    ],
  },

  RGB_CREATE_INSTANT_OFFER: {
    titleKey: "confirmation.requests.instantOfferCreate.title",
    subtitleKey: "confirmation.requests.instantOfferCreate.subtitle",
    icon: "token",
    danger: true,
    warningKey: "confirmation.requests.instantOfferCreate.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.youSell"),
      value: `${formatAssetUnits(p.offerAmount, p.precision)} ${p.ticker || truncate(p.assetId || "", 8, 6)}`,
      sub: t("confirmation.hero.forPrice", { amount: formatSats(Number(p.priceSats ?? 0)) }),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.assetId"),
        value: truncate(p.assetId || "", 12, 10),
        copyable: true,
        highlight: true,
      },
      {
        label: t("confirmation.details.amount"),
        value: formatAssetUnits(p.offerAmount, p.precision),
        highlight: true,
      },
      {
        label: t("confirmation.details.price"),
        value: formatSats(Number(p.priceSats ?? 0)),
        highlight: true,
      },
      { label: t("confirmation.details.pricePerUnit"), value: pricePerUnit(p) },
      ...(p.needsMove
        ? [
            {
              label: t("confirmation.details.moveFirst"),
              value: t("confirmation.details.moveFirstValue"),
            },
            {
              label: t("confirmation.details.feeRate"),
              value: p.feeRate ? `${p.feeRate} sat/vB` : t("confirmation.details.feeRateDefault"),
            },
          ]
        : []),
    ],
  },

  RGB_CANCEL_INSTANT_OFFER: {
    titleKey: "confirmation.requests.instantOfferCancel.title",
    subtitleKey: "confirmation.requests.instantOfferCancel.subtitle",
    icon: "token",
    danger: false,
    warningKey: "confirmation.requests.instantOfferCancel.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.action"),
      value: t("confirmation.hero.cancelOffer"),
      sub: `${formatAssetUnits(p.offerAmount, p.precision)} ${p.ticker || truncate(p.assetId || "", 8, 6)}`,
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.assetId"),
        value: truncate(p.assetId || "", 12, 10),
        copyable: true,
      },
      { label: t("confirmation.details.price"), value: formatSats(Number(p.priceSats ?? 0)) },
      {
        label: t("confirmation.details.feeRate"),
        value: p.feeRate ? `${p.feeRate} sat/vB` : t("confirmation.details.feeRateDefault"),
      },
    ],
  },

  RGB_CREATE_REVERSE_SWAP: {
    titleKey: "confirmation.requests.reverseSwap.title",
    subtitleKey: "confirmation.requests.reverseSwap.subtitle",
    icon: "token",
    danger: false,
    warningKey: "confirmation.requests.reverseSwap.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.youWillReceive"),
      value: t("confirmation.hero.atLeast", {
        amount:
          `${formatAssetUnits(String(p.minReceive ?? 0), p.precision)} ${p.ticker || ""}`.trim(),
      }),
      sub: t("confirmation.hero.forLightning", { amount: formatSats(p.amountSats ?? 0) }),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.amount"),
        value: formatSats(p.amountSats ?? 0),
        highlight: true,
      },
      {
        label: t("confirmation.details.swapProvider"),
        value: p.makerUrl || "",
        copyable: true,
      },
    ],
  },

  RGB_BUY_INSTANT_OFFER: {
    titleKey: "confirmation.requests.instantOfferBuy.title",
    subtitleKey: "confirmation.requests.instantOfferBuy.subtitle",
    icon: "token",
    danger: true,
    warningKey: "confirmation.requests.instantOfferBuy.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.youBuy"),
      value: `${formatAssetUnits(p.offerAmount, p.precision)} ${p.ticker || truncate(p.assetId || "", 8, 6)}`,
      sub: t("confirmation.hero.totalCost", { amount: formatSats(p.netSpendSats ?? 0) }),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.assetId"),
        value: truncate(p.assetId || "", 12, 10),
        copyable: true,
        highlight: true,
      },
      {
        label: t("confirmation.details.amount"),
        value: formatAssetUnits(p.offerAmount, p.precision),
        highlight: true,
      },
      {
        label: t("confirmation.details.price"),
        value: formatSats(Number(p.priceSats ?? 0)),
        highlight: true,
      },
      { label: t("confirmation.details.pricePerUnit"), value: pricePerUnit(p) },
      { label: t("confirmation.details.networkFee"), value: formatSats(p.feeSats ?? 0) },
      ...(p.marketFeeSats
        ? [
            { label: t("confirmation.details.marketFee"), value: formatSats(p.marketFeeSats) },
            {
              label: t("confirmation.details.marketFeeAddress"),
              value: truncate(p.marketFeeAddress || "", 12, 10),
              copyable: true,
            },
          ]
        : []),
      {
        label: t("confirmation.details.netSpend"),
        value: formatSats(p.netSpendSats ?? 0),
        highlight: true,
      },
      {
        label: t("confirmation.details.sellerPayout"),
        value: truncate(p.payoutAddress || "", 12, 10),
        copyable: true,
      },
      {
        label: t("confirmation.details.settlesAfter"),
        value: t("confirmation.details.confirmationsCount", { count: p.minConfirmations ?? 3 }),
      },
      ...(p.broadcast === false
        ? [
            {
              label: t("confirmation.details.broadcast"),
              value: t("confirmation.details.broadcastBySite"),
            },
          ]
        : []),
    ],
  },

  RGB_ISSUE_ASSET: {
    titleKey: "confirmation.requests.issueRgbAsset.title",
    subtitleKey: "confirmation.requests.issueRgbAsset.subtitle",
    icon: "token",
    danger: true,
    warningKey: "confirmation.requests.issueRgbAsset.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.newAsset"),
      value: t("confirmation.hero.tickerName", {
        ticker: p.ticker || String(p.schema || "?").toUpperCase(),
        name: p.name || t("confirmation.hero.unnamed"),
      }),
      sub: t("confirmation.hero.supply", { supply: Number(p.totalSupply ?? 0).toLocaleString() }),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.schema"),
        value: String(p.schema || "nia").toUpperCase(),
        highlight: true,
      },
      ...(p.ticker ? [{ label: t("confirmation.details.ticker"), value: String(p.ticker) }] : []),
      { label: t("confirmation.details.name"), value: String(p.name || "") },
      ...(p.details
        ? [{ label: t("confirmation.details.assetDescription"), value: String(p.details) }]
        : []),
      ...(p.media
        ? [
            {
              label: t("confirmation.details.media"),
              value: `${p.media.mime ?? ""} · ${Math.ceil(Number(p.media.size ?? 0) / 1024)} KiB`,
            },
          ]
        : []),
      ...(Number(p.attachmentCount ?? 0) > 0
        ? [{ label: t("confirmation.details.attachments"), value: String(p.attachmentCount) }]
        : []),
      {
        label: t("confirmation.details.totalSupply"),
        value: Number(p.totalSupply ?? 0).toLocaleString(),
        highlight: true,
      },
      { label: t("confirmation.details.precision"), value: String(p.precision ?? 0) },
      ...(Array.isArray(p.amounts) && p.amounts.length > 1
        ? [
            {
              label: t("confirmation.details.allocations"),
              value: p.amounts.map(String).join(", "),
            },
          ]
        : []),
    ],
  },

  RGB_LN_MAKE_INVOICE: {
    titleKey: "confirmation.requests.rgbLnInvoice.title",
    subtitleKey: "confirmation.requests.rgbLnInvoice.subtitle",
    icon: "bolt",
    danger: false,
    warningKey: "confirmation.requests.rgbLnInvoice.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.receiveAsset"),
      value:
        p.assetAmount !== undefined
          ? t("confirmation.hero.sendUnits", { amount: Number(p.assetAmount).toLocaleString() })
          : t("confirmation.hero.createInvoiceAnyAmount"),
      sub: truncate(p.assetId || "", 8, 6),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.assetId"),
        value: truncate(p.assetId || "", 12, 10),
        copyable: true,
        highlight: true,
      },
      ...(p.assetAmount !== undefined
        ? [
            {
              label: t("confirmation.details.amount"),
              value: Number(p.assetAmount).toLocaleString(),
              highlight: true,
            },
          ]
        : []),
      {
        label: t("confirmation.details.bitcoinBtc"),
        value: formatSats(p.amountSats ?? 0),
      },
      {
        label: t("confirmation.details.description"),
        value: p.description || t("confirmation.details.noDescription"),
      },
      { label: t("confirmation.details.validFor"), value: formatExpiry(p.expirySeconds || 3600) },
    ],
  },

  RGB_LN_PAY_INVOICE: {
    titleKey: "confirmation.requests.rgbLnPayment.title",
    subtitleKey: "confirmation.requests.rgbLnPayment.subtitle",
    icon: "bolt",
    danger: true,
    warningKey: "confirmation.requests.rgbLnPayment.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.youWillSend"),
      value: t("confirmation.hero.sendUnits", {
        amount: Number(p.assetAmount ?? 0).toLocaleString(),
      }),
      sub: truncate(p.assetId || "", 8, 6),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.assetId"),
        value: truncate(p.assetId || "", 12, 10),
        copyable: true,
        danger: true,
      },
      {
        label: t("confirmation.details.amount"),
        value: Number(p.assetAmount ?? 0).toLocaleString(),
        danger: true,
        highlight: true,
      },
      {
        label: t("confirmation.details.bitcoinBtc"),
        value: formatSats(p.amountSats ?? 0),
        danger: true,
      },
      {
        label: t("confirmation.details.description"),
        value: p.description || t("confirmation.details.noDescription"),
      },
      {
        label: t("confirmation.details.destination"),
        value: truncate(p.destination || "", 12, 10),
        copyable: true,
      },
      {
        label: t("confirmation.details.invoice"),
        value: truncate(p.invoice || "", 12, 10),
        copyable: true,
      },
    ],
  },

  ASSET_SEND_REQUEST: {
    titleKey: "confirmation.requests.rgbTransfer.title",
    subtitleKey: "confirmation.requests.rgbTransfer.subtitle",
    icon: "token",
    danger: true,
    warningKey: "confirmation.requests.rgbTransfer.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.youWillSend"),
      value:
        officialUsdtAmount(p.assetId, p.amount ?? p.assignment?.value) ??
        t("confirmation.hero.sendUnits", {
          amount: (p.amount ?? p.assignment?.value ?? "?").toLocaleString(),
        }),
      sub: truncate(p.assetId || "", 8, 6),
      usdt: isOfficialRgbUsdt(p.assetId),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.details.assetId"),
        value: truncate(p.assetId || "", 12, 10),
        copyable: true,
        danger: true,
      },
      {
        label: t("confirmation.details.amount"),
        value:
          officialUsdtAmount(p.assetId, p.amount ?? p.assignment?.value) ??
          (p.amount ?? p.assignment?.value ?? "N/A").toLocaleString(),
        danger: true,
        highlight: true,
      },
      {
        label: t("confirmation.hero.recipient"),
        value: truncate(p.recipientId || "", 12, 10),
        copyable: true,
      },
      ...(p.transportEndpointHosts ?? []).map((host, index) => ({
        label: `RGB proxy ${index + 1}`,
        value: host,
        copyable: true,
        danger: true,
        wrap: true,
      })),
      ...(p.witnessAmountSats
        ? [
            {
              label: t("confirmation.details.witnessAmount"),
              value: formatSats(p.witnessAmountSats),
              danger: true,
              highlight: true,
            },
          ]
        : []),
      {
        label: t("confirmation.details.feeRate"),
        value: p.feeRate ? `${p.feeRate} sat/vB` : t("confirmation.details.feeRateDefault"),
      },
      ...(p.allowance
        ? [
            {
              label: t("confirmation.details.dailyAllowanceLeft"),
              value:
                officialUsdtAmount(p.assetId, p.allowance.remaining ?? 0) ??
                t("confirmation.hero.sendUnits", {
                  amount: Number(p.allowance.remaining ?? 0).toLocaleString(),
                }),
            },
          ]
        : []),
    ],
  },

  BALANCE_REQUEST: {
    titleKey: "confirmation.requests.balanceAccess.title",
    subtitleKey: "confirmation.requests.balanceAccess.subtitle",
    icon: "account_balance_wallet",
    danger: false,
    warningKey: "confirmation.requests.balanceAccess.warning",
    hero: null,
    details: (p, t) => [
      {
        label: t("confirmation.details.asset"),
        value: p.assetId ? truncate(p.assetId, 10, 8) : t("confirmation.details.bitcoinBtc"),
        highlight: true,
      },
      {
        label: t("confirmation.details.dataShared"),
        value: t("confirmation.details.balanceOnly"),
        text: true,
      },
    ],
  },

  UNLOCK_WALLET: {
    titleKey: "confirmation.requests.unlock.title",
    subtitleKey: "confirmation.requests.unlock.subtitle",
    icon: "lock_open",
    danger: false,
    warningKey: "confirmation.requests.unlock.warning",
    hero: null,
    details: (p, t) => [
      ...(p.reason === "nostr"
        ? [
            {
              label: t("confirmation.details.waitingRequest"),
              value: t("confirmation.details.waitingNostr"),
              text: true,
              highlight: true,
            },
          ]
        : []),
      ...(p.reason === "nip46"
        ? [
            {
              label: t("confirmation.details.waitingRequest"),
              value: t("confirmation.details.waitingNip46"),
              text: true,
              highlight: true,
            },
          ]
        : []),
      ...(p.clientPubkey
        ? [
            {
              label: t("confirmation.details.client"),
              value: truncate(String(p.clientPubkey), 12, 10),
              copyable: true,
            },
          ]
        : []),
    ],
  },

  NIP46_CONNECT: {
    titleKey: "confirmation.requests.nip46Connect.title",
    subtitleKey: "confirmation.requests.nip46Connect.subtitle",
    icon: "key",
    danger: true,
    warningKey: "confirmation.requests.nip46Connect.warning",
    hero: (p, t) => ({
      label: t("confirmation.details.client"),
      value: p.clientName || p.clientNpub || t("common.unknown"),
      sub: p.clientName ? p.clientNpub : undefined,
    }),
    details: (p, t) =>
      p.clientPubkey
        ? [
            {
              label: t("confirmation.details.client"),
              value: truncate(String(p.clientPubkey), 12, 10),
              copyable: true,
            },
          ]
        : [],
  },

  CONNECT_WEBAPP: {
    titleKey: "confirmation.requests.connect.title",
    subtitleKey: "confirmation.requests.connect.subtitle",
    icon: "link",
    danger: false,
    warningKey: "confirmation.requests.connect.warning",
    hero: (p, t) => ({
      label: t("confirmation.hero.origin"),
      value: p.origin || t("common.unknownOrigin"),
    }),
    details: (p, t) => [
      {
        label: t("confirmation.hero.origin"),
        value: p.origin || t("common.unknownOrigin"),
        copyable: true,
        highlight: true,
      },
      {
        label: t("confirmation.details.access"),
        value: t("confirmation.details.accessDescription"),
        text: true,
      },
      {
        label: t("confirmation.details.permission"),
        value: t("confirmation.details.permissionDescription"),
        text: true,
      },
      ...(p.unlockRequired
        ? [
            {
              label: t("confirmation.details.unlock"),
              value: t("confirmation.details.unlockRequired"),
              text: true,
            },
          ]
        : []),
    ],
  },
};

function getConfig(type: string): RequestConfig {
  return (
    REQUEST_CONFIGS[type] ?? {
      titleKey: "confirmation.requests.unknown.title",
      subtitleKey: "confirmation.requests.unknown.subtitle",
      icon: "help",
      danger: true,
      warningKey: "confirmation.requests.unknown.warning",
      hero: null,
      details: (_p, t) => [{ label: t("confirmation.details.type"), value: type }],
    }
  );
}

// ---------------------------------------------------------------------------
// Copy button
// ---------------------------------------------------------------------------

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopy(1500);
  return (
    <button
      onClick={() => void copy(text)}
      title={t("common.copy")}
      className="ml-1 p-0.5 rounded text-muted-foreground hover:text-primary transition-colors flex-shrink-0"
    >
      <Icon name={copied ? "check" : "content_copy"} className="text-icon-xs" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Detail row
// ---------------------------------------------------------------------------

interface DetailRowData {
  label: string;
  value: string;
  copyable?: boolean;
  highlight?: boolean;
  danger?: boolean;
  advanced?: boolean;
  wrap?: boolean;
  /** A sentence, not an address or amount: set in the UI font. */
  text?: boolean;
}

function DetailRow({ d }: { d: DetailRowData }) {
  return (
    <div className="flex items-center justify-between py-1.5">
      <span className="text-xxs text-muted-foreground flex-shrink-0 mr-2">{d.label}</span>
      <div className="flex items-center min-w-0 justify-end">
        <span
          className={`text-xxs ${d.text ? "" : "font-mono "}text-right ${d.wrap ? "min-w-0 break-all whitespace-pre-wrap" : "truncate"} ${
            d.danger ? "text-danger" : d.highlight ? "text-primary" : "text-foreground/70"
          }`}
        >
          {d.value}
        </span>
        {d.copyable && d.value && <CopyButton text={d.value} />}
      </div>
    </div>
  );
}

function DappQueueProgress({ location }: { location?: DappQueueLocation }) {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState(0);

  useEffect(() => {
    if (!location) return;
    const { tabId, documentId, origin, requestId } = location;
    let stopped = false;
    async function refresh() {
      try {
        const status: { waiting?: unknown } | undefined = await chrome.tabs.sendMessage(
          tabId,
          { action: "DAPP_QUEUE_STATUS", origin, requestId },
          documentId ? { documentId } : { frameId: 0 },
        );
        if (stopped) return;
        const count = status?.waiting;
        setWaiting(
          typeof count === "number" &&
            Number.isInteger(count) &&
            count >= 0 &&
            count <= MAX_WAITING_DAPP_REQUESTS + MAX_WAITING_BULK_DAPP_REQUESTS
            ? count
            : 0,
        );
      } catch {
        if (!stopped) setWaiting(0);
      }
    }
    void refresh();
    const timer = setInterval(refresh, 500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [location]);

  if (!location || waiting === 0) return null;
  return (
    <p className="flex-shrink-0 px-3.5 pb-2 text-xxs text-muted-foreground" role="status">
      {t("confirmation.queuedRequests", { total: waiting + 1 })}
    </p>
  );
}

function PopupShell({ purpose, children }: { purpose: RequestPurpose; children: ReactNode }) {
  return (
    <div className={purposeShellClass(purpose)}>
      <div className="confirmation-panel">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Auto-deny countdown
// ---------------------------------------------------------------------------

/**
 * Minimum time the popup must be visible before its Allow/Confirm action
 * can fire. Defeats fast-click and clickjack patterns where the user has
 * already begun clicking somewhere on screen when the popup appears under
 * their cursor — without this guard a single rogue click can both reveal
 * AND approve a payment in one motion.
 */
const APPROVE_ARM_DELAY_MS = 500;
const BLUR_GRACE_MS = 300;

// Internal error codes thrown by handleResponse's password-unlock branch —
// never shown directly, only used to decide which translated message (if any)
// to display.
const ERR_PASSWORD_REQUIRED = "PASSWORD_REQUIRED";
const ERR_NO_PASSWORD_SET = "NO_PASSWORD_SET";
const ERR_INVALID_PASSWORD = "INVALID_PASSWORD";
const ERR_NO_WALLET_TO_UNLOCK = "NO_WALLET_TO_UNLOCK";
const ERR_PASSKEY_FAILED = "PASSKEY_FAILED";
const ERR_APPROVAL_ENDED = "APPROVAL_ENDED";

type UnlockMethod = "password" | "passkey";

// ---------------------------------------------------------------------------
// Main App
// ---------------------------------------------------------------------------

export default function ConfirmationApp() {
  const { t } = useTranslation();
  useDomLocalization();
  const { isLockedOut: passwordLockedOut, remainingSeconds: passwordBackoffSeconds } =
    usePasswordBackoff();
  const [popupState, setPopupState] = useState<PopupState>("loading");
  const [confirmationData, setConfirmationData] = useState<ConfirmationData | null>(null);
  const [countdown, setCountdown] = useState(CONFIRMATION_POPUP_AUTO_DENY_MS / 1000);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [passkeyRecord, setPasskeyRecord] = useState<PasskeyCredentialRecord | null>(null);
  const [unlockingWith, setUnlockingWith] = useState<UnlockMethod | null>(null);
  const [approveArmed, setApproveArmed] = useState(false);
  // Per-method permission selection (CONNECT_WEBAPP only). Default is full
  // access; expanding "Customize permissions" lets the user opt down.
  const [accessMode, setAccessMode] = useState<"full" | "custom">("full");
  const [grantedCaps, setGrantedCaps] = useState<Set<string>>(
    () => new Set(GRANTABLE_CAPABILITY_KEYS),
  );
  const [customizeOpen, setCustomizeOpen] = useState(false);
  // "Don't ask again" selection for Nostr sign/encrypt/decrypt prompts.
  const [remember, setRemember] = useState(false);
  // How long the remembered decision lasts: undefined = forever, ms = temporary.
  const [rememberTtlMs, setRememberTtlMs] = useState<number | undefined>(undefined);
  const canRememberNostr =
    confirmationData !== null &&
    NOSTR_REMEMBER_TYPES.has(confirmationData.type) &&
    !confirmationData.params.requireNostrReview;
  // Reveal the low-level "Technical details" rows (tags, raw content, digests).
  const [showAdvanced, setShowAdvanced] = useState(false);
  // Connect-time Nostr permission preset (CONNECT_WEBAPP from a nostr client).
  const [nostrPreset, setNostrPreset] = useState<"reasonable" | "paranoid">("paranoid");
  const isProcessingRef = useRef(false);
  const nativePromptOpen = useRef(false);
  const nativePromptEndedAt = useRef<number | undefined>(undefined);
  const dismissed = useRef(false);

  // Arm the Allow/Confirm action only after the popup has been visible for
  // APPROVE_ARM_DELAY_MS. Deny remains immediately available — slowing
  // approval is the asymmetry we want. A popup the background opened behind
  // another approval counts from when it is first focused, and disarms on blur,
  // so the delay cannot run out while it is hidden.
  useEffect(() => {
    if (popupState !== "ready") return;
    const openedBehind = new URLSearchParams(window.location.search).get("behind") === "1";
    setApproveArmed(false);
    let id: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(id);
      id = setTimeout(() => setApproveArmed(true), APPROVE_ARM_DELAY_MS);
    };
    const disarm = () => {
      clearTimeout(id);
      setApproveArmed(false);
    };
    if (!openedBehind || document.hasFocus()) arm();
    if (openedBehind) {
      window.addEventListener("focus", arm);
      window.addEventListener("blur", disarm);
    }
    return () => {
      clearTimeout(id);
      window.removeEventListener("focus", arm);
      window.removeEventListener("blur", disarm);
    };
  }, [popupState]);

  // Load from storage.
  //
  // The background persists the pending-confirmation queue as a record keyed by
  // requestId in chrome.storage.session (falling back to local) so concurrent
  // connect prompts from two tabs don't clobber each other and the request
  // survives a service-worker eviction. The background appends
  // `?requestId=<id>` to this window's URL, so each popup renders exactly the
  // entry it was opened for. Fallback to the newest entry is only for legacy
  // popups without that parameter. We
  // probe session first, then local, then the legacy single-key shape for
  // upgrade-in-place installs.
  const loadData = useCallback(async () => {
    const targetRequestId = new URLSearchParams(window.location.search).get("requestId");

    const pickEntry = (record: unknown): ConfirmationData | null => {
      if (!record || typeof record !== "object") return null;
      const entries = Object.values(record as Record<string, ConfirmationData>).filter(
        (e): e is ConfirmationData => !!e && typeof e === "object" && "requestId" in e,
      );
      if (targetRequestId) return entries.find((e) => e.requestId === targetRequestId) ?? null;
      return entries.reduce<ConfirmationData | null>(
        (newest, e) => (!newest || e.timestamp > newest.timestamp ? e : newest),
        null,
      );
    };

    try {
      if (typeof chrome !== "undefined" && chrome.storage) {
        const areas = [chrome.storage.session, chrome.storage.local].filter(Boolean);
        for (let attempt = 0; attempt < 8; attempt++) {
          for (const storageArea of areas) {
            const result = await storageArea.get(["pendingConfirmations", "pendingConfirmation"]);
            const fromQueue = pickEntry(result.pendingConfirmations);
            const legacy = result.pendingConfirmation as ConfirmationData | undefined;
            const entry =
              fromQueue ??
              (!targetRequestId || legacy?.requestId === targetRequestId ? legacy : undefined);
            if (entry) {
              if (isConfirmationExpired(entry.timestamp)) {
                window.close();
                setPopupState("error");
                return;
              }
              const remainingMs = entry.timestamp + CONFIRMATION_POPUP_AUTO_DENY_MS - Date.now();
              setCountdown(Math.max(0, Math.ceil(remainingMs / 1000)));
              setConfirmationData(entry);
              setPopupState("ready");
              return;
            }
          }
          if (attempt < 7) await new Promise((r) => setTimeout(r, 150));
        }
      }
      setPopupState("error");
    } catch {
      setPopupState("error");
    }
  }, []);

  // A switch away from a payment or signature the user has already looked at
  // ends that approval. The policy arms only once the popup has had focus: a
  // prompt that opens behind another app must not vanish before it is seen.
  // Approvals that ask for the wallet password stay open on blur, since the
  // password often comes from a password manager in another window; the
  // deadline still bounds them. Native permission and passkey prompts
  // temporarily own focus after the user's click.
  useEffect(() => {
    if (!confirmationData) return;
    if (
      confirmationData.type === "UNLOCK_WALLET" ||
      confirmationData.params?.unlockRequired === true
    )
      return;
    if (popupState !== "ready" && popupState !== "processing") return;
    let armed = document.hasFocus();
    let blurCheck: ReturnType<typeof setTimeout> | undefined;
    const blurIgnored = () =>
      ignoresBlur(nativePromptOpen.current, nativePromptEndedAt.current, Date.now());
    const closeOnBlur = () => {
      if (blurIgnored() || dismissed.current || document.hasFocus()) return;
      dismissed.current = true;
      void chrome.runtime
        .sendMessage({
          action: "CONFIRMATION_RESPONSE",
          data: {
            approved: false,
            requestId: confirmationData.requestId,
            responseData: { closed: true },
          },
        })
        .catch(() => {});
      window.close();
    };
    let popupWindowId: number | undefined;
    void chrome.windows
      .getCurrent()
      .then(({ id }) => {
        popupWindowId = id;
      })
      .catch(() => {});
    const onFocus = () => {
      armed = true;
    };
    // A brief blur (an OS overlay, a focus bounce) is not a switch away: act
    // only if the popup is still unfocused after a short grace period.
    const onBlur = () => {
      if (!armed || blurIgnored()) return;
      clearTimeout(blurCheck);
      blurCheck = setTimeout(closeOnBlur, BLUR_GRACE_MS);
    };
    // Chrome reports focus changes between its windows even if the page never
    // receives a DOM blur. On Linux a window switch can briefly report NONE.
    const onWindowFocusChanged = (windowId: number) => {
      if (popupWindowId === undefined) return;
      if (windowId === popupWindowId) onFocus();
      else if (windowId !== chrome.windows.WINDOW_ID_NONE) onBlur();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    chrome.windows.onFocusChanged.addListener(onWindowFocusChanged);
    return () => {
      clearTimeout(blurCheck);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      chrome.windows.onFocusChanged.removeListener(onWindowFocusChanged);
    };
  }, [confirmationData, popupState]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage) return;
    chrome.storage.local
      .get(STORAGE_KEYS.PASSKEY_CREDENTIAL)
      .then((stored) =>
        setPasskeyRecord(parsePasskeyCredentialRecord(stored[STORAGE_KEYS.PASSKEY_CREDENTIAL])),
      )
      .catch(() => setPasskeyRecord(null));
  }, []);

  // Send response
  const handleResponse = useCallback(
    async (
      approved: boolean,
      timedOut = false,
      unlockMethod: UnlockMethod = passkeyRecord?.version === 2 ? "passkey" : "password",
    ) => {
      if (isProcessingRef.current || dismissed.current || !confirmationData) return;
      // Guard against fast-click / clickjack on the approve path. Deny is
      // never throttled — users can always abort instantly.
      if (approved && !approveArmed) return;
      isProcessingRef.current = true;
      setPopupState("processing");
      setPasswordError("");
      setUnlockingWith(approved ? unlockMethod : null);

      const assertApprovalIsLive = () => {
        if (dismissed.current || isConfirmationExpired(confirmationData.timestamp)) {
          throw new Error(ERR_APPROVAL_ENDED);
        }
      };
      try {
        if (approved) assertApprovalIsLive();
        // Grant host access for the exact displayed service/relay origins as
        // part of approval. Must be the first await so the approve-click gesture
        // remains live for chrome.permissions.request. It resolves immediately
        // when already granted and throws into the error state on denial.
        if (approved) {
          const grantUrls = hostGrantUrls(confirmationData);
          if (grantUrls.length > 0) {
            nativePromptOpen.current = true;
            try {
              const grant = ensureOriginsPermission(grantUrls, {
                timeoutMs: HOST_GRANT_TIMEOUT_MS,
              });
              // Connecting works without it, so an unanswered or denied prompt
              // must not hold the connection.
              if (confirmationData.type === "CONNECT_WEBAPP") await grant.catch(() => {});
              else await grant;
            } finally {
              nativePromptOpen.current = false;
              nativePromptEndedAt.current = Date.now();
            }
            assertApprovalIsLive();
          }
        }

        const requiresPassword =
          confirmationData.type === "UNLOCK_WALLET" ||
          confirmationData.params?.unlockRequired === true;
        if (approved && requiresPassword && unlockMethod === "passkey") {
          if (!passkeyRecord) throw new Error(ERR_PASSKEY_FAILED);
          let mnemonic: string;
          nativePromptOpen.current = true;
          try {
            mnemonic = await unlockMnemonicWithPasskey(passkeyRecord);
          } catch {
            throw new Error(ERR_PASSKEY_FAILED);
          } finally {
            nativePromptOpen.current = false;
            nativePromptEndedAt.current = Date.now();
          }
          const stored = await chrome.storage.local.get(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT);
          const expectedFingerprint = stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT];
          if (
            typeof expectedFingerprint === "string" &&
            (await computeMnemonicFingerprint(mnemonic)) !== expectedFingerprint
          ) {
            throw new Error(ERR_PASSKEY_FAILED);
          }
          assertApprovalIsLive();
          const unlockResult = await chrome.runtime.sendMessage({
            action: "WALLET_UNLOCK_SESSION",
            data: { mnemonic },
          });
          if (unlockResult?.error) {
            throw new Error(String(unlockResult.error));
          }
        } else if (approved && requiresPassword) {
          if (!password) {
            throw new Error(ERR_PASSWORD_REQUIRED);
          }
          const storage = await chrome.storage.local.get([
            STORAGE_KEYS.PASSWORD_HASH,
            STORAGE_KEYS.PASSWORD_SALT,
            STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
            STORAGE_KEYS.MASTER_MNEMONIC_SALT,
          ]);
          const hash = storage[STORAGE_KEYS.PASSWORD_HASH];
          const salt = storage[STORAGE_KEYS.PASSWORD_SALT];
          if (!hash || !salt) {
            throw new Error(ERR_NO_PASSWORD_SET);
          }

          const isValid = await verifyPasswordWithBackoff(password, hash, salt);
          if (!isValid) {
            throw new Error(ERR_INVALID_PASSWORD);
          }

          // Actually unlock the wallet — not just verify. Decrypt the mnemonic
          // here (Argon2/WASM is reliable in this page context, unlike the
          // service worker) and hand it to the background via
          // WALLET_UNLOCK_SESSION so it's cached in memory. Without this the
          // dApp unlock prompt only checked the password and the wallet stayed
          // locked, breaking any follow-up that needs the mnemonic (LNURL-auth,
          // signing). WALLET_UNLOCK_SESSION is accepted because this page is an
          // extension-internal sender.
          const encryptedJson = storage[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED] as
            string | undefined;
          const mnemonicSalt = storage[STORAGE_KEYS.MASTER_MNEMONIC_SALT] as string | undefined;
          if (!encryptedJson || !mnemonicSalt) {
            throw new Error(ERR_NO_WALLET_TO_UNLOCK);
          }
          const encKey = await deriveEncryptionKey(password, mnemonicSalt);
          const mnemonic = await decryptData(JSON.parse(encryptedJson), encKey);
          assertApprovalIsLive();
          const unlockResult = await chrome.runtime.sendMessage({
            action: "WALLET_UNLOCK_SESSION",
            data: { mnemonic },
          });
          if (unlockResult?.error) {
            throw new Error(String(unlockResult.error));
          }
        }

        // On a connect approval, send back the chosen capability allowlist
        // (Custom mode only — full access omits `methods`) and, for a
        // nostr-initiated connect, the chosen Nostr permission preset.
        let responseData: Record<string, unknown> | undefined;
        if (approved && confirmationData.type === "CONNECT_WEBAPP") {
          const payload: Record<string, unknown> = {};
          if (accessMode === "custom" && !confirmationData.params?.nostrOnly)
            payload.methods = Array.from(grantedCaps);
          if (confirmationData.params?.nostr) payload.nostrPreset = nostrPreset;
          if (Object.keys(payload).length > 0) responseData = payload;
        }
        // On a Nostr response where the user ticked "don't ask again", tell the
        // background to remember the decision — approve remembers consent,
        // deny remembers a block (the background coerces scope-all denials to
        // "op"). The optional TTL applies to either action: a temporary allow
        // on approve, a temporary block on deny.
        if (remember && canRememberNostr) {
          responseData = { remember: true, rememberScope: "op", rememberTtlMs };
        }
        if (timedOut) responseData = { timedOut: true };

        if (approved) assertApprovalIsLive();
        const response = await chrome.runtime.sendMessage({
          action: "CONFIRMATION_RESPONSE",
          data: { approved, requestId: confirmationData.requestId, responseData },
        });

        if (response?.success) {
          setPopupState(approved ? "success" : "denied");
          setTimeout(() => window.close(), 1000);
        } else {
          throw new Error(response?.error || "UNKNOWN_ERROR");
        }
      } catch (error: unknown) {
        const code = error instanceof Error ? error.message : String(error);
        if (
          dismissed.current ||
          code === ERR_APPROVAL_ENDED ||
          code === "Confirmation request expired" ||
          code === "Unknown confirmation request"
        ) {
          window.close();
          return;
        }
        setUnlockingWith(null);
        if (isPasswordBackoffError(error)) {
          setPasswordError(
            t("common.tryAgainIn", { seconds: Math.max(1, Math.ceil(error.retryAfterMs / 1000)) }),
          );
          isProcessingRef.current = false;
          setPopupState("ready");
        } else if (
          code === ERR_INVALID_PASSWORD ||
          code === ERR_PASSWORD_REQUIRED ||
          code === ERR_PASSKEY_FAILED
        ) {
          setPasswordError(
            t(
              code === ERR_INVALID_PASSWORD
                ? "confirmation.invalidPassword"
                : code === ERR_PASSKEY_FAILED
                  ? passkeyRecord?.version === 2
                    ? // Passkey-derived wallets have no password to fall back on.
                      "confirmation.passkeyFailedNoPassword"
                    : "confirmation.passkeyFailed"
                  : "confirmation.passwordRequired",
            ),
          );
          isProcessingRef.current = false;
          setPopupState("ready");
        } else {
          setPopupState("error");
          setTimeout(() => {
            isProcessingRef.current = false;
            setPopupState("ready");
          }, 2500);
        }
      }
    },
    // `approveArmed` must be a dependency: it flips from false→true after the
    // arm delay, and a stale `false` capture would make Allow/Confirm silently
    // no-op forever.
    [
      confirmationData,
      password,
      passkeyRecord,
      approveArmed,
      accessMode,
      grantedCaps,
      remember,
      rememberTtlMs,
      canRememberNostr,
      nostrPreset,
      t,
    ],
  );

  // Recompute from creation time so throttled timers, editing approval options
  // and processing a failed password attempt never restart the countdown.
  useEffect(() => {
    if (popupState !== "ready" || !confirmationData) return;
    const update = () => {
      const remainingMs = confirmationData.timestamp + CONFIRMATION_POPUP_AUTO_DENY_MS - Date.now();
      setCountdown(Math.max(0, Math.ceil(remainingMs / 1000)));
      if (remainingMs <= 0) void handleResponse(false, true);
    };
    update();
    const id = setInterval(update, 250);
    return () => clearInterval(id);
  }, [popupState, confirmationData, handleResponse]);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (popupState !== "ready") return;
      if (e.key === "Escape") handleResponse(false);
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) handleResponse(true);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [popupState, handleResponse]);

  // ── Loading ────────────────────────────────────────────────────────────────
  if (popupState === "loading") {
    return (
      <PopupShell purpose="unknown">
        <div className="w-full h-full bg-background flex flex-col items-center justify-center gap-3">
          <Spinner size="xl" />
          <p className="text-muted-foreground text-sm">{t("confirmation.loading")}</p>
        </div>
      </PopupShell>
    );
  }

  // ── No data ────────────────────────────────────────────────────────────────
  if (!confirmationData) {
    return (
      <PopupShell purpose="blocked">
        <div className="w-full h-full bg-background flex flex-col items-center justify-center gap-4 p-6">
          <Icon name="error_outline" className="text-danger text-icon-5xl" />
          <p className="text-muted-foreground text-sm text-center">{t("confirmation.loadError")}</p>
          <Button variant="secondary" onClick={() => window.close()}>
            {t("common.close")}
          </Button>
        </div>
      </PopupShell>
    );
  }

  const config = getConfig(confirmationData.type);
  const approveAction = APPROVE_ACTIONS[confirmationData.type];
  const approveLabel = approveAction
    ? t(`confirmation.approveActions.${approveAction}`)
    : t("common.allow");
  const payingAccount = payingAccountRow(confirmationData.type, confirmationData.params?.layer, t);
  const details: DetailRowData[] = [
    ...(payingAccount ? [payingAccount] : []),
    ...config.details(confirmationData.params || {}, t),
  ];
  const hero = config.hero ? config.hero(confirmationData.params || {}, t) : null;
  // Don't repeat the hero value as a primary row — the hero already shows it.
  const primaryDetails = details.filter((d) => !d.advanced && !(hero && d.value === hero.value));
  const advancedDetails = details.filter((d) => d.advanced);
  const protocol = getProtocol(confirmationData.type, confirmationData.params || {});
  const purpose = getPurpose(confirmationData.type, confirmationData.params || {});
  const requiresPassword =
    confirmationData.type === "UNLOCK_WALLET" || confirmationData.params?.unlockRequired === true;
  const isProc = popupState === "processing";
  const isSuccess = popupState === "success";
  const isDenied = popupState === "denied";

  // ── Success / Denied ─────────────────────────────────────────────────────
  if (isSuccess || isDenied) {
    return (
      <PopupShell purpose={purpose}>
        <div className="w-full h-full bg-background flex flex-col items-center justify-center gap-3 p-6">
          <Icon
            name={isSuccess ? "check_circle" : "cancel"}
            className={`text-icon-5xl ${isSuccess ? "text-primary" : "text-muted-foreground"}`}
          />
          <p
            className={`font-bold text-lg ${isSuccess ? "text-primary" : "text-muted-foreground"}`}
          >
            {isSuccess ? t("common.approved") : t("common.denied")}
          </p>
          <p className="text-muted-foreground text-xs">{t("confirmation.closing")}</p>
        </div>
      </PopupShell>
    );
  }

  // ── Ready / Processing ─────────────────────────────────────────────────────
  return (
    <PopupShell purpose={purpose}>
      <div className="w-full h-full bg-background text-foreground font-display flex flex-col overflow-hidden">
        {/* ── Header — brand + protocol + countdown ── */}
        <header className="flex-shrink-0 flex items-center justify-between px-3.5 py-2">
          <div className="flex items-center gap-1.5">
            <Icon name="account_balance_wallet" className="text-primary text-icon-md" />
            <span className="font-bold text-xs text-foreground">{t("common.appName")}</span>
          </div>
          <div className="flex items-center gap-2">
            {protocol && <ToneBadge tone={protocol.tone}>{protocol.label}</ToneBadge>}
            {popupState === "ready" && (
              <span
                className={`text-xxs font-bold tabular-nums ${countdown <= 15 ? "text-danger" : "text-muted-foreground"}`}
                title={t("confirmation.secondsRemaining", { seconds: countdown })}
              >
                {countdown}s
              </span>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => handleResponse(false)}
              disabled={isProc}
              aria-label={t("confirmation.denyAndClose")}
            >
              <Icon name="close" className="text-icon-sm" />
            </Button>
          </div>
        </header>

        {/* ── Site identity ── */}
        <div className="flex-shrink-0 flex items-center gap-2 px-3.5 pb-2">
          <Icon name="link" className="text-muted-foreground text-icon-md flex-shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="break-all text-sm font-semibold leading-tight text-primary">
              {confirmationData.domain || t("common.unknown")}
            </p>
            <p className="text-xxs text-muted-foreground leading-tight truncate">
              {t(config.subtitleKey)}
            </p>
          </div>
        </div>

        <DappQueueProgress location={confirmationData.params.dappQueue} />

        {/* ── Scrollable body ── */}
        <ScrollArea className="min-h-0 flex-1" viewportAs="main">
          <div className="px-3.5 py-3 space-y-3">
            {/* Hero — the essential WHAT: amount / action */}
            {hero && (
              <div className="text-center py-1">
                <p className="text-xxs uppercase tracking-widest text-muted-foreground mb-0.5">
                  {hero.label}
                </p>
                {hero.usdt && (
                  <span className="relative mx-auto my-1.5 block size-9" data-testid="usdt-logo">
                    <img src="/icons/crypto/usdt.png" alt="" className="size-9 rounded-full" />
                    <img
                      src={qrNetworkLogo("rgb")}
                      alt=""
                      className="absolute -bottom-0.5 -right-0.5 size-4 rounded-full bg-background p-px"
                    />
                  </span>
                )}
                <p className="text-xl font-bold tracking-tight leading-tight text-foreground">
                  {hero.value}
                </p>
                {hero.sub && (
                  <p className="text-xxs text-muted-foreground mt-0.5 truncate">{hero.sub}</p>
                )}
              </div>
            )}

            {/* Primary detail rows — the essentials, always visible */}
            {primaryDetails.length > 0 && (
              <Card className="px-3 py-1.5">
                {primaryDetails.map((d, i) => (
                  <DetailRow key={i} d={d} />
                ))}
              </Card>
            )}

            {/* Technical details — collapsed by default so routine prompts stay
              clean. Raw tags, full content and digests live here. */}
            {advancedDetails.length > 0 && (
              <DisclosureCard
                title={t("confirmation.technicalDetails", { count: advancedDetails.length })}
                open={showAdvanced}
                onOpenChange={setShowAdvanced}
                contentClassName="py-1"
              >
                {advancedDetails.map((d, i) => (
                  <DetailRow key={i} d={d} />
                ))}
              </DisclosureCard>
            )}

            {/* Warning / info — risky ops get a caution, benign ops a neutral note. */}
            <InfoPanel tone={config.danger ? "warning" : "info"}>{t(config.warningKey)}</InfoPanel>

            {/* "Don't ask again" — Nostr sign/encrypt/decrypt only */}
            {canRememberNostr && (
              <Card className="p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block text-xxs text-foreground">
                      {t("confirmation.remember.dontAskAgain")}
                    </span>
                    <span className="block text-xxs text-muted-foreground">
                      {t("confirmation.remember.note")}
                    </span>
                  </span>
                  <Switch checked={remember} onCheckedChange={setRemember} />
                </div>
                {remember && (
                  <>
                    <InfoPanel tone="info">
                      {confirmationData.type === "NOSTR_SIGN_EVENT"
                        ? t("confirmation.remember.onlyKind", {
                            kind: translatedKindShort(
                              Number(confirmationData.params?.kind ?? -1),
                              t,
                            ),
                          })
                        : t("confirmation.remember.onlyAction")}
                    </InfoPanel>
                    <div className="flex gap-2">
                      {([undefined, 3600000] as const).map((ttl) => (
                        <Button
                          key={ttl ?? "forever"}
                          variant={rememberTtlMs === ttl ? "default" : "secondary"}
                          size="sm"
                          className="flex-1"
                          onClick={() => setRememberTtlMs(ttl)}
                        >
                          {ttl === undefined
                            ? t("confirmation.remember.forever")
                            : t("confirmation.remember.forOneHour")}
                        </Button>
                      ))}
                    </div>
                  </>
                )}
              </Card>
            )}

            {/* Nostr permission preset — nostr-initiated connect only */}
            {confirmationData.type === "CONNECT_WEBAPP" && confirmationData.params?.nostr && (
              <div className="space-y-2">
                <p className="text-xxs font-semibold text-muted-foreground uppercase tracking-wider px-0.5">
                  {t("confirmation.nostrPermissions.title")}
                </p>
                <InfoPanel tone="warning">{t("confirmation.nostrPermissions.identity")}</InfoPanel>
                {NOSTR_PRESET_KEYS.map((preset) => (
                  <SelectableCard
                    key={preset}
                    selected={nostrPreset === preset}
                    onClick={() => setNostrPreset(preset)}
                    title={t(NOSTR_PRESET_I18N[preset].labelKey)}
                    description={t(NOSTR_PRESET_I18N[preset].descKey)}
                  />
                ))}
                <p className="text-xxs text-muted-foreground leading-snug px-0.5">
                  {t("confirmation.nostrPermissions.budgetNote")}
                </p>
              </div>
            )}

            {/* Per-method access — connect screen only. Full access by default;
              expand this card to restrict specific capabilities. */}
            {confirmationData.type === "CONNECT_WEBAPP" && !confirmationData.params?.nostrOnly && (
              <DisclosureCard
                title={t("confirmation.customize.title")}
                open={customizeOpen}
                onOpenChange={setCustomizeOpen}
                contentClassName="space-y-2.5 py-1"
              >
                {GRANTABLE_CAPABILITY_KEYS.map((cap) => (
                  <div key={cap} className="flex items-center justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block text-xxs text-foreground truncate">
                        {CAPABILITY_I18N_KEYS[cap] ? t(CAPABILITY_I18N_KEYS[cap].labelKey) : cap}
                      </span>
                      <span className="block text-xxs text-muted-foreground truncate">
                        {CAPABILITY_I18N_KEYS[cap] ? t(CAPABILITY_I18N_KEYS[cap].descKey) : ""}
                      </span>
                    </span>
                    <Switch
                      checked={grantedCaps.has(cap)}
                      onCheckedChange={() => {
                        setAccessMode("custom");
                        setGrantedCaps((prev) => {
                          const next = new Set(prev);
                          if (next.has(cap)) next.delete(cap);
                          else next.add(cap);
                          return next;
                        });
                      }}
                    />
                  </div>
                ))}
                <p className="text-xxs text-muted-foreground pt-1">
                  {t("confirmation.customize.footnote")}
                </p>
              </DisclosureCard>
            )}

            {/* Error feedback */}
            {passwordError && <InfoPanel tone="danger">{passwordError}</InfoPanel>}
            {popupState === "error" && !passwordError && (
              <InfoPanel tone="danger">{t("confirmation.failedToProcess")}</InfoPanel>
            )}

            {requiresPassword && passkeyRecord && (
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => handleResponse(true, false, "passkey")}
                disabled={isProc || !approveArmed}
              >
                {isProc && unlockingWith === "passkey" ? (
                  <>
                    <Spinner size="xs" tone="current" />
                    {t("confirmation.checkingPasskey")}
                  </>
                ) : (
                  <>
                    <Icon name="fingerprint" className="text-icon-sm" />
                    {t("confirmation.unlockWithPasskey")}
                  </>
                )}
              </Button>
            )}

            {/* Password Input for UNLOCK_WALLET */}
            {requiresPassword && passkeyRecord?.version !== 2 && (
              <div className="space-y-1.5">
                <label className="text-xxs font-semibold uppercase tracking-widest text-muted-foreground px-0.5">
                  {t("confirmation.walletPassword")}
                </label>
                <div className="relative">
                  <Input
                    type={showPassword ? "text" : "password"}
                    placeholder={t("confirmation.enterPassword")}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoFocus
                    className="pr-10"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !passwordLockedOut) handleResponse(true);
                    }}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((s) => !s)}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-muted-foreground hover:text-foreground transition-colors"
                    aria-label={t(
                      showPassword ? "confirmation.hidePassword" : "confirmation.showPassword",
                    )}
                  >
                    <Icon
                      name={showPassword ? "visibility_off" : "visibility"}
                      className="text-icon-md"
                    />
                  </button>
                </div>
                {passwordLockedOut && (
                  <p
                    className="text-xs text-danger px-0.5"
                    data-testid="password-backoff-countdown"
                  >
                    {t("common.tryAgainIn", { seconds: passwordBackoffSeconds })}
                  </p>
                )}
              </div>
            )}
          </div>
        </ScrollArea>

        {/* ── Footer ── */}
        <footer className="flex-shrink-0 px-3.5 pt-2.5 pb-3 space-y-2">
          <div className="flex gap-2">
            <Button
              variant="ghost"
              className="flex-1"
              onClick={() => handleResponse(false)}
              disabled={isProc}
            >
              {t("common.deny")}
            </Button>
            <Button
              variant="default"
              className="flex-1"
              onClick={() => handleResponse(true)}
              disabled={isProc || !approveArmed || (requiresPassword && passwordLockedOut)}
              title={!approveArmed ? t("confirmation.reviewDelay") : undefined}
            >
              {isProc && unlockingWith !== null ? (
                <>
                  <Spinner size="xs" tone="current" />
                  {t("common.processing")}
                </>
              ) : !approveArmed ? (
                <>
                  <Icon name="hourglass_top" className="text-icon-sm" />
                  {approveLabel}
                </>
              ) : (
                <>
                  <Icon name="check_circle" className="text-icon-sm" />
                  {approveLabel}
                </>
              )}
            </Button>
          </div>
          <p className="text-center text-muted-foreground text-xxs tracking-wide">
            {t("confirmation.shortcutHint", { modifier: approveShortcutModifier(navigator) })}
          </p>
        </footer>
      </div>
    </PopupShell>
  );
}
