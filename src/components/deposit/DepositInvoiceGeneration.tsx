import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { trustedAssetLogo } from "@/lib/assets/known-assets";
import { Spinner } from "@/components/shared/spinner";
import { ReceiveAmountChoice } from "./ReceiveAmountChoice";
import { RgbReceiveRequests } from "@/components/rgb/RgbReceiveRequests";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import {
  AssetIcon,
  cn,
  CopyIcon,
  DepositGeneratedView,
  DepositPreGeneration,
  DepositSuccessScreen,
  InvoiceStatusBanner,
  NETWORK_CONFIG,
  PageHeader,
  PaidOverlay,
  QrCode,
  ScrollArea,
  type BtcUnifiedReceiveResult,
  type DepositAccountId,
  type DepositInvoiceGenerationProps,
  type DepositNetworkKey,
  type DepositTransferMethod,
  type NetworkBadgeProps,
  Icon,
} from "kaleido-ui";

import { buildRgbReceiveUri } from "@/lib/transfers/bip21";
import { rgbRequestAmountInput } from "@/lib/transfers/rgb-requests";
import { parseRoundedAssetUnits } from "@/lib/assets/amounts";
import { BTC_ASSET_ID } from "@/types/wallet";
import { useAmountEntryUnit } from "@/hooks/use-amount-entry-unit";
import { useWalletStore } from "@/store/wallet-store";
import { isFiatValuedNetwork } from "@/lib/portfolio/fiat-valuation";
import { AmountConversionHint, AmountUnitSelector } from "@/components/shared/AmountUnitSelector";
import {
  RGB_HTLC_MIN_SAT,
  RGB_INVOICE_DEFAULT_EXPIRY_SEC,
  RGB_RECEIVE_MIN_CONFIRMATIONS,
} from "@/lib/config";
import { useArkadeIntentsSolver } from "@/hooks/use-arkade-intents-solver";
import { ArkadeIntentsCorridorPanel } from "@/components/intents/ArkadeIntentsCorridorPanel";
import { ArkadeIntentsReceiveInvoice } from "@/components/intents/ArkadeIntentsReceiveInvoice";
import { useArkadeIntentsReceiveAvailability } from "@/hooks/use-arkade-intents-receive-availability";
import { resolveReceiveRoutes, type RouteResolverAccounts } from "@/lib/transfers/route-resolver";
import { ReceiveRoutePicker } from "./ReceiveRouteSelector";
import type { AccountId, BtcReceiveAccount } from "@/lib/wallet/routing";
import { LightningAddressCard } from "@/components/shared/LightningAddressCard";
import {
  resolveDepositAddressLabel,
  resolveReceiveQrValue,
  shouldUseStaticReceivePanel,
} from "./receive-ui-helpers";
import { NetworkBadgeWrapper } from "@/components/shared/NetworkBadgeWrapper";
import { LightningNwcDeposit } from "./LightningNwcDeposit";
import {
  shouldShowLightningAddress,
  type LightningDepositRoute,
} from "@/lib/transfers/external-lightning";
import { AddressChunks } from "./AddressChunks";
import { RgbExpiryField } from "./RgbExpiryField";
import { RgbReceiveForm, type RgbAssetOption } from "./RgbReceiveForm";
import { RgbGeneratedInvoice } from "./RgbGeneratedInvoice";

// kaleido-ui's DepositAccountId (v0.1.88) has no LIQUID; widen locally. The
// Liquid destination rail is hidden (one account, no choice), so we never pass
// "LIQUID" to kaleido-ui's AccountChoiceChip.
type ReceiveAccount = DepositAccountId | "LIQUID";
type ReceiveAssetFamily = "BTC" | "RGB" | "SPARK" | "ARKADE" | "LIQUID";

/**
 * The shared matrix also carries `rgb_l1` and `liquid`, which kaleido-ui's
 * MethodChoiceChip has no rendering for. Narrow to what the chips accept rather
 * than widening `DepositTransferMethod` in the registry for rails the deposit
 * screen reaches by other means.
 */
/** Which address row a given rail selects in the unified receive panel. */
const METHOD_NETWORK: Record<
  DepositTransferMethod,
  BtcUnifiedReceiveResult["addresses"][number]["network"]
> = {
  bitcoin_l1: "onchain",
  lightning: "lightning",
  spark: "spark",
  arkade: "arkade",
  boarding: "onchain",
  submarine_swap: "lightning",
};

function getAssetFamily(
  assetId: string,
  ticker?: string,
  accountId?: ReceiveAccount,
): ReceiveAssetFamily {
  if (assetId === BTC_ASSET_ID) return "BTC";
  if (assetId === "new:SPARK") return "SPARK";
  if (assetId === "new:ARKADE") return "ARKADE";

  // Trust the asset's own accountId first — for existing tokens the wallet
  // already knows whether they live on Spark or Arkade. Falling back to the
  // ticker-prefix heuristic incorrectly classifies e.g. an existing
  // USDT-on-Spark token as RGB.
  if (accountId === "SPARK") return "SPARK";
  if (accountId === "ARKADE") return "ARKADE";
  if (accountId === "LIQUID") return "LIQUID";
  if (accountId === "RGB") return "RGB";

  const normalized = (ticker || "").trim().toUpperCase();
  if (normalized.startsWith("SPARK")) return "SPARK";
  if (normalized.startsWith("ARK")) return "ARKADE";
  return "RGB";
}

// Maps the receive-row network key onto the NetworkBadge network name so the
// address rows share the exact chip + glyph the dashboard renders.
const RECEIVE_ROW_BADGE_NETWORK: Record<DepositNetworkKey, NetworkBadgeProps["network"]> = {
  onchain: "L1",
  lightning: "LN",
  spark: "Spark",
  arkade: "Arkade",
  liquid: "Liquid",
};

// Which NETWORK_CONFIG palette a BTC destination account draws (QR frame,
// loading glyph). Kept as a string param because the runtime value can be
// "LIQUID", which kaleido-ui's DepositAccountId union doesn't yet include.
function accountNetworkConfigKey(account: string): DepositNetworkKey {
  if (account === "SPARK") return "spark";
  if (account === "ARKADE") return "arkade";
  if (account === "LIQUID") return "liquid";
  return "onchain";
}

export function ReceiveRows({
  result,
  copied,
  copyToClipboard,
  selectedQrValue,
  onSelectQr,
}: {
  result: BtcUnifiedReceiveResult;
  copied: string | null;
  copyToClipboard: (text: string) => Promise<void>;
  selectedQrValue?: string;
  onSelectQr?: (value: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xxs font-bold uppercase tracking-widest text-white/30">
        Available Addresses
      </p>
      {result.addresses.map((address, index) => {
        const network = NETWORK_CONFIG[address.network];
        const isActiveQr = selectedQrValue === address.value;
        // Long Lightning invoices stay collapsed; the plain addresses
        // (on-chain / Spark / Arkade / Liquid) open in full so they can be
        // read and verified without an extra tap.
        const isLightning = address.network === "lightning";
        return (
          <div
            key={`${address.network}-${address.label}-${index}`}
            data-testid="deposit-generated-address"
            data-address={address.value}
            data-network={address.network}
            className={cn(
              // items-center: an expanded address wraps over several lines, and
              // the badge / QR / copy glyphs read as belonging to the whole row
              // when they sit centred against it rather than on its first line.
              "group flex cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2",
              "transition-all active:scale-[0.98]",
              isActiveQr ? "bg-white/8 ring-1 ring-white/10" : "bg-white/3 hover:bg-white/6",
            )}
            style={{ borderLeftWidth: 3, borderLeftColor: network.color }}
            onClick={() => {
              onSelectQr?.(address.value);
              void copyToClipboard(address.value);
            }}
          >
            <NetworkBadgeWrapper
              network={RECEIVE_ROW_BADGE_NETWORK[address.network]}
              size="sm"
              className="flex-shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p className="flex items-baseline gap-1.5">
                {/* One neutral label colour across the rows. Bitcoin orange and
                    Lightning amber sat adjacent and read as the same colour, so
                    the tinting cost more than it carried — the left stripe and
                    the badge already say which rail this is. */}
                <span className="text-xxs font-bold uppercase tracking-widest text-white/45">
                  {address.label}
                </span>
                {address.amountSats ? (
                  <span className={cn("text-xxs font-bold tabular-nums", network.text)}>
                    {address.amountSats.toLocaleString()} sats
                  </span>
                ) : (
                  isLightning && <span className="text-xxs text-white/30">any amount</span>
                )}
              </p>
              {/* An invoice is not an address: 16 of its ~250 characters verify
                  nothing, so a truncated `lnbc1p4g…sqmh4h54` is noise wearing
                  the shape of information. What a sender checks is the amount,
                  which now sits in the label, and the full string is one tap
                  away for anyone who wants to read it. */}
              {isLightning ? (
                <AddressChunks
                  value={address.value}
                  collapsedLabel="Show invoice"
                  forceExpanded={copied === address.value}
                />
              ) : (
                <AddressChunks value={address.value} defaultExpanded />
              )}
            </div>
            <CopyIcon copied={copied === address.value} />
          </div>
        );
      })}
    </div>
  );
}

export function StaticAccountReceive({
  btcSelectedAccount,
  currentMethod,
  preferUnifiedQr,
  result,
  invoiceStatus,
  isInvoicePending,
  isInvoicePaid,
  isInvoiceFailedOrExpired,
  amount,
  handleAmountChange,
  amountEntry,
  loading,
  copied,
  copyToClipboard,
}: {
  btcSelectedAccount: ReceiveAccount;
  /** Rail the method chips currently have selected — drives which address the QR shows. */
  currentMethod: DepositTransferMethod;
  /**
   * True when the user chose a destination rather than a rail, so the QR must
   * keep carrying every rail at once instead of following `currentMethod` to a
   * single address.
   */
  preferUnifiedQr: boolean;
  result: BtcUnifiedReceiveResult;
  invoiceStatus: string | null;
  isInvoicePending: boolean;
  isInvoicePaid: boolean;
  isInvoiceFailedOrExpired: boolean;
  amount: string;
  handleAmountChange: (event: ChangeEvent<HTMLInputElement>) => void;
  amountEntry: ReturnType<typeof useAmountEntryUnit>;
  loading: boolean;
  copied: string | null;
  copyToClipboard: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  // On first mount the QR must already reflect the rail actually selected
  // (e.g. the default Lightning-via-Spark receive), not the unified BIP21 URI
  // — the sync effect below only reacts to a *change* in `currentMethod`, so
  // an initial value of `result.qrValue` would sit there unnoticed until the
  // user switched rails once.
  const [activeQrValue, setActiveQrValue] = useState(() =>
    resolveReceiveQrValue(result, currentMethod, preferUnifiedQr),
  );

  // Keep active QR in sync when the result changes (e.g. amount entered → invoice generated)
  // but preserve any explicit user selection if the new result still contains that value.
  // A vanished value re-resolves against the picked rail, not the unified URI.
  if (
    result.qrValue !== activeQrValue &&
    !result.addresses.some((a) => a.value === activeQrValue)
  ) {
    setActiveQrValue(resolveReceiveQrValue(result, currentMethod, preferUnifiedQr));
  }

  // Picking a rail selects that rail's address. Without this the method chips
  // highlight but nothing else moves — every account returns all of its
  // addresses at once, so the QR would keep showing the unified URI whichever
  // rail was chosen.
  // On the destination axis there is no rail to follow: the unified URI already
  // carries all of them, so the QR stays on it and the rows below list what it
  // contains.
  const [syncedMethod, setSyncedMethod] = useState(currentMethod);
  if (syncedMethod !== currentMethod) {
    setSyncedMethod(currentMethod);
    if (!preferUnifiedQr) {
      const target = result.addresses.find((a) => a.network === METHOD_NETWORK[currentMethod]);
      if (target) setActiveQrValue(target.value);
    } else if (result.qrValue !== activeQrValue) {
      setActiveQrValue(result.qrValue);
    }
  }

  const activeAddress = result.addresses.find((a) => a.value === activeQrValue);
  const activeQrLabel = activeAddress?.label ?? result.qrLabel;
  const amountSats = parseRoundedAssetUnits(amount, 0);
  const paymentQrValue =
    activeAddress?.network === "onchain" && Number.isSafeInteger(amountSats) && amountSats > 0
      ? buildRgbReceiveUri({ onchain: activeAddress.value, amountSats })
      : activeQrValue;

  // QR frame styling follows the active rail. Spark's unified URI is styled as
  // Spark; otherwise key off the account (Spark/Arkade), falling back to the
  // on-chain palette for RGB whose QR is a plain Bitcoin (BIP21) URI.
  const qrNetwork =
    activeQrLabel === "Spark Invoice" || activeQrLabel === "Spark Address"
      ? NETWORK_CONFIG.spark
      : btcSelectedAccount === "SPARK"
        ? NETWORK_CONFIG.spark
        : btcSelectedAccount === "ARKADE"
          ? NETWORK_CONFIG.arkade
          : btcSelectedAccount === "LIQUID"
            ? NETWORK_CONFIG.liquid
            : NETWORK_CONFIG.onchain;

  return (
    <div className="space-y-3 animate-in fade-in zoom-in-95 duration-300">
      {/* QR first — it's the primary artifact of a receive screen; the
          optional amount refinement sits below it. */}
      <div className="flex flex-col items-center gap-3">
        <div
          className={cn(
            "relative flex flex-col items-center overflow-hidden rounded-2xl border-2 bg-white p-2 transition-all",
            qrNetwork.qrBorder,
          )}
          style={qrNetwork.qrGlow}
        >
          <QrCode
            value={paymentQrValue}
            size={200}
            logoSrc={qrNetworkLogo(activeAddress?.network)}
          />
          {!isInvoicePaid && (
            <div
              key={paymentQrValue}
              aria-hidden
              className="qr-sweep pointer-events-none absolute inset-x-1 top-0 h-14 bg-gradient-to-b from-transparent via-primary/25 to-transparent"
            />
          )}
          {isInvoicePaid && <PaidOverlay />}
        </div>
        {(() => {
          const isQrCopied = copied === activeQrValue;
          return (
            <button
              type="button"
              className={cn(
                "flex items-center gap-1 rounded-full px-2.5 py-1 text-xxs font-bold uppercase tracking-widest transition-all",
                isQrCopied
                  ? "bg-primary/10 text-primary"
                  : "bg-white/[0.08] text-muted-foreground hover:bg-accent hover:text-white",
              )}
              onClick={(event) => {
                event.stopPropagation();
                void copyToClipboard(activeQrValue);
              }}
            >
              <Icon name={isQrCopied ? "check" : "content_copy"} className="text-icon-sm" />
              {isQrCopied ? (
                "Copied"
              ) : (
                <>
                  {t("arkadeLive.copyPrefix")} <span>{activeQrLabel}</span>
                </>
              )}
            </button>
          );
        })()}
      </div>

      <ReceiveAmountChoice amount={amount}>
        <div className="flex flex-col gap-2 rounded-xl bg-white/3 p-2.5">
          <div className="flex items-baseline justify-between gap-2 px-1">
            <label
              htmlFor="deposit-amount"
              className="text-xxs font-bold uppercase tracking-widest text-white/40"
            >
              Amount (optional)
            </label>
            {amountEntry.conversionHint && (
              <AmountConversionHint
                hint={amountEntry.conversionHint}
                onToggle={amountEntry.toggleCounterpart}
              />
            )}
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-transparent bg-white/5 px-3 py-1.5 transition-all focus-within:border-primary/25">
            <input
              id="deposit-amount"
              type="text"
              value={amountEntry.converted ? amountEntry.draft : amount}
              onChange={amountEntry.converted ? amountEntry.handleDraftChange : handleAmountChange}
              placeholder="0"
              className="min-w-0 flex-1 bg-transparent font-mono text-sm font-bold tabular-nums text-white placeholder:text-white/25 focus:outline-none"
              inputMode="decimal"
            />
            {amountEntry.available ? (
              <AmountUnitSelector
                options={amountEntry.unitOptions}
                selectedUnit={amountEntry.selectedUnit}
                onSelect={amountEntry.selectUnit}
                className="-mr-1.5"
              />
            ) : (
              <span className="shrink-0 text-xs font-semibold text-white/45">sats</span>
            )}
          </div>
          {amount && loading && (
            <p className="flex items-center gap-1 text-xxs text-warning/70">
              <Spinner size="xs" tone="current" />
              Updating invoice...
            </p>
          )}
        </div>
      </ReceiveAmountChoice>

      {invoiceStatus && (
        <InvoiceStatusBanner
          isInvoicePending={isInvoicePending}
          isInvoicePaid={isInvoicePaid}
          isInvoiceFailedOrExpired={isInvoiceFailedOrExpired}
          invoiceStatus={invoiceStatus}
        />
      )}

      {/* A method pick ("Lightning invoice") already resolved to one address —
          the QR and copy button above are it, and this row is just its
          readable text/copy affordance. Listing every rail the account
          accepts would put back the account-level choice the user just
          avoided by picking a method, so it's narrowed to the active one. The
          full list is for the "By account" pick, which has no single rail to
          show and needs the whole set. */}
      <ReceiveRows
        result={
          preferUnifiedQr
            ? result
            : { ...result, addresses: result.addresses.filter((a) => a.value === activeQrValue) }
        }
        copied={copied}
        copyToClipboard={copyToClipboard}
        selectedQrValue={activeQrValue}
        onSelectQr={setActiveQrValue}
      />

      {/* Spark claims each L1 deposit through the SSP, which needs confirmations
          and a credit above dust after its fee. */}
      {btcSelectedAccount === "SPARK" &&
        (preferUnifiedQr || activeAddress?.network === "onchain") &&
        result.addresses.some((a) => a.network === "onchain") && (
          <p className="text-xxs leading-snug text-white/40">
            Reusable Spark Bitcoin address. Send at least 500 sats; the deposit arrives after 3
            confirmations.
          </p>
        )}
    </div>
  );
}

function StaticGeneratedReceive({
  network,
  address,
  addressLabel,
  recipientId,
  copied,
  copyToClipboard,
  isSparkAmountBound,
}: {
  network: Extract<DepositNetworkKey, "spark" | "arkade">;
  address: string;
  addressLabel: string;
  recipientId: string;
  copied: string | null;
  copyToClipboard: (text: string) => Promise<void>;
  isSparkAmountBound: boolean;
}) {
  const [activeQrValue, setActiveQrValue] = useState(address);

  // Reset when address changes (e.g. amount cleared → invoice → address)
  if (activeQrValue !== address && activeQrValue !== recipientId) {
    setActiveQrValue(address);
  }

  const net = NETWORK_CONFIG[network];
  const result: BtcUnifiedReceiveResult = {
    qrValue: address,
    qrLabel: addressLabel,
    addresses: [{ label: addressLabel, value: address, network }],
  };

  return (
    <div className="space-y-3 animate-in fade-in zoom-in-95 duration-300">
      <div className="flex flex-col items-center gap-3">
        <div
          className={cn(
            "relative flex flex-col items-center rounded-2xl border-2 bg-white p-3.5 transition-all",
            net.qrBorder,
          )}
          style={net.qrGlow}
        >
          <QrCode value={activeQrValue} size={188} logoSrc={qrNetworkLogo(network)} />
        </div>
        {(() => {
          const isAddressCopied = copied === activeQrValue;
          return (
            <button
              type="button"
              className={cn(
                "flex items-center gap-1 rounded-full px-2.5 py-1 text-xxs font-bold uppercase tracking-widest transition-all",
                isAddressCopied
                  ? "bg-primary/10 text-primary"
                  : "bg-white/[0.08] text-muted-foreground hover:bg-accent hover:text-white",
              )}
              onClick={(event) => {
                event.stopPropagation();
                void copyToClipboard(activeQrValue);
              }}
            >
              <Icon name={isAddressCopied ? "check" : "content_copy"} className="text-icon-sm" />
              {isAddressCopied
                ? "Copied"
                : network === "spark" && isSparkAmountBound
                  ? "Copy Invoice"
                  : "Copy Address"}
            </button>
          );
        })()}
      </div>

      <ReceiveRows
        result={result}
        copied={copied}
        copyToClipboard={copyToClipboard}
        selectedQrValue={activeQrValue}
        onSelectQr={setActiveQrValue}
      />

      {recipientId && (
        <div
          className="group flex cursor-pointer items-center gap-2 rounded-xl bg-primary/5 px-2.5 py-1.5 transition-all hover:bg-primary/8 active:scale-[0.98]"
          style={{ borderLeftWidth: 3, borderLeftColor: "var(--primary)" }}
          onClick={() => void copyToClipboard(recipientId)}
        >
          <div className="flex size-5 flex-shrink-0 items-center justify-center rounded-md bg-primary/15">
            <Icon name="person" className="text-icon-sm text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xxs font-bold uppercase tracking-widest text-primary">
              Recipient ID
            </p>
            <AddressChunks value={recipientId} />
          </div>
          <CopyIcon copied={copied === recipientId} />
        </div>
      )}
    </div>
  );
}

/**
 * BTC-leg amount input for an RGB-over-Lightning receive. RGB assets moved over
 * Lightning must carry a small Bitcoin amount in the HTLC — this exposes that
 * amount (defaulting to RGB_HTLC_MIN_SAT) and explains why it's there, so the
 * user can also choose to receive BTC alongside the asset.
 */
function RgbLnBtcLegInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const belowMin = value !== "" && Number(value) < RGB_HTLC_MIN_SAT;
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-white/3 p-2.5">
      <div className="flex items-center justify-between px-1">
        <label className="text-xxs font-bold uppercase tracking-widest text-white/40">
          Bitcoin amount (sats)
        </label>
        <span className="text-xxs text-white/30">min {RGB_HTLC_MIN_SAT}</span>
      </div>
      <input
        type="text"
        inputMode="numeric"
        value={value}
        onChange={onChange}
        placeholder={String(RGB_HTLC_MIN_SAT)}
        className="w-full rounded-lg border border-transparent bg-white/5 px-3 py-1.5 font-mono text-xs font-bold text-white transition-all placeholder:text-white/25 focus:border-primary/25 focus:outline-none"
      />
      <p className="flex items-start gap-1.5 px-1 text-xxs leading-snug text-white/45">
        <Icon name="info" className="mt-[1px] flex-shrink-0 text-icon-xxs" />
        <span>
          RGB assets sent over Lightning must carry a small amount of Bitcoin in the same payment.
          The default {RGB_HTLC_MIN_SAT} sats is the network minimum — increase it to also receive
          Bitcoin alongside the asset.
        </span>
      </p>
      {belowMin && (
        <p className="px-1 text-xxs text-warning/80">
          Amounts below {RGB_HTLC_MIN_SAT} sats fall back to the {RGB_HTLC_MIN_SAT}-sat minimum.
        </p>
      )}
    </div>
  );
}

type DepositInvoiceGenerationExtendedProps = Omit<
  DepositInvoiceGenerationProps,
  "walletChoice" | "setWalletChoice"
> & {
  /**
   * kaleido-ui types this `'RGB' | 'SPARK'`, which predates Spark serving the
   * on-chain rail and Arkade serving Lightning. Widened locally — same pattern
   * as ReceiveAccount above — until the registry catches up.
   */
  walletChoice: BtcReceiveAccount;
  setWalletChoice: (choice: BtcReceiveAccount) => void;
  /** Inline RGB asset-id (receive a specific asset) shown on the receive screen. */
  newAssetId?: string;
  setNewAssetId?: (value: string) => void;
  /** RGB assets the wallet holds — what a "new asset" receive can be bound to. */
  ownedRgbAssets?: RgbAssetOption[];
  /** A new-asset RGB receive opened for USDT: shown as USDT, no asset picker. */
  rgbReceiveUsdt?: boolean;
  /** Switch to receiving BTC into the RGB wallet. */
  onAddRgbBtc?: () => void;
  /** Open the RGB invoice without the form: reuse an open any-asset request or make one. */
  rgbQuickReceive?: boolean;
  onRgbQuickReceiveHandled?: () => void;
  /** Create the default receiving slots in one click (witness → blinded). */
  onPrepareSlots?: () => void | Promise<void>;
  /** No receiving slot and no BTC to prepare one: blinded cannot work yet. */
  blindedNeedsBtc?: boolean;
  btcConfirming?: boolean;
  preparingSlots?: boolean;
  prepareSlotsError?: string | null;
  /** Available colorable (uncolored) UTXOs for a blinded RGB receive. */
  colorableUtxoCount?: number;
  freeColorableOutpoint?: string;
  /** True when the Liquid account is connected — gates the Liquid receive path. */
  isLiquidConnected?: boolean;
  /**
   * True only when the RLN (rgb-lightning-node) backing is connected — as
   * opposed to `isRgbConnected`, which is also true for the node-less RGB-L1
   * backing. The Lightning rail needs an actual node, so it must gate on this,
   * not on either-backing connectivity (issue: "Lightning Node" / Lightning
   * method showed up with only RGB-L1 connected).
   */
  isRlnConnected?: boolean;
  /** True when the node-less RGB-L1 (on-chain only) backing is connected. */
  isRgbL1Connected?: boolean;
  /** Select Liquid as the BTC deposit destination ("Deposit BTC via Liquid"). */
  onSelectBtcLiquid?: () => void;
  /** Clear the Liquid BTC destination (called when another BTC account chip is picked). */
  onResetBtcLiquid?: () => void;
  /** True when Liquid is the active BTC destination (btcSelectedAccount === "LIQUID"). */
  btcLiquidActive?: boolean;
  /** The one selected external Lightning provider, or the configuration route. */
  lightningProviderRoute?: LightningDepositRoute;
  /** Display name for the RGB destination — see `resolveRgbAccountTitle`. */
  rgbAccountTitle?: string;
  lightningBalanceSats?: string;
  lightningProviderActive?: boolean;
  onSelectLightning?: () => void;
  onResetLightning?: () => void;
  onLightningSettled?: () => void;
  /**
   * Fired whenever the user explicitly picks a BTC rail/account via the
   * "By method"/"By account" selector — the caller persists it so the next
   * BTC deposit opens on the same choice instead of the built-in default.
   */
  onBtcRouteChosen?: (
    network: DepositNetworkKey,
    walletChoice: BtcReceiveAccount,
    variant?: "boarding",
  ) => void;
};

export function DepositInvoiceGeneration(props: DepositInvoiceGenerationExtendedProps) {
  const { t } = useTranslation();
  const [rgbRequestBack, setRgbRequestBack] = useState<(() => void) | null>(null);
  const onRgbRequestBackChange = useCallback(
    (handler: (() => void) | null) => setRgbRequestBack(() => handler),
    [],
  );
  const {
    handleBack,
    handleDone,
    selectedAsset,
    selectedAssetId,
    isNewAsset,
    channelsLoading,
    channels,
    network,
    setNetwork,
    isLightningAvailable,
    isRgbConnected,
    isRlnConnected = isRgbConnected,
    isRgbL1Connected = false,
    isSparkConnected,
    isArkadeConnected,
    isLiquidConnected,
    onSelectBtcLiquid,
    onResetBtcLiquid,
    btcLiquidActive = false,
    lightningProviderRoute = "configure",
    rgbAccountTitle = "RGB",
    lightningBalanceSats,
    lightningProviderActive = false,
    onSelectLightning,
    onResetLightning,
    onLightningSettled,
    onBtcRouteChosen,
    isSparkLightning,
    maxDepositAmount,
    usePrivacy,
    setUsePrivacy,
    walletChoice,
    setWalletChoice,
    arkSubMode,
    setArkSubMode,
    btcSelectedAccount,
    gen,
    needsColorableUtxos,
    onOpenCreateUtxos,
    newAssetId,
    setNewAssetId,
    ownedRgbAssets,
    rgbReceiveUsdt = false,
    onAddRgbBtc,
    rgbQuickReceive = false,
    onRgbQuickReceiveHandled,
    onPrepareSlots,
    blindedNeedsBtc = false,
    btcConfirming = false,
    preparingSlots = false,
    prepareSlotsError = null,
    colorableUtxoCount,
    freeColorableOutpoint,
  } = props;

  const {
    amount,
    address,
    recipientId,
    loading,
    depositDetected,
    detectedNetwork,
    invoiceStatus,
    isInvoicePending,
    isInvoicePaid,
    isInvoiceFailedOrExpired,
    accountReceiveResult,
    copied,
    handleAmountChange,
    generateInvoice,
    copyToClipboard,
    getUnitLabel,
    setAddress,
    setRecipientId,
    setAmount,
    setInvoiceStatus,
  } = gen;
  // lnBtcAmount / handleLnBtcAmountChange are extension-only fields (RGB-over-LN
  // BTC leg) not declared on the shared kaleido-ui controller type.
  // lnBtcAmount / handleLnBtcAmountChange and the RGB invoice parameters
  // (expiry, min confirmations, expiry stamp) are extension-only fields not
  // declared on the shared kaleido-ui controller type.
  const genExt = gen as unknown as {
    commitAmount?: (validated: string) => void;
    lnBtcAmount?: string;
    handleLnBtcAmountChange?: (e: ChangeEvent<HTMLInputElement>) => void;
    rgbExpirySeconds?: number;
    setRgbExpirySeconds?: (value: number) => void;
    rgbMinConfirmations?: number;
    setRgbMinConfirmations?: (value: number) => void;
    rgbQuota?: number;
    setRgbQuota?: (value: number) => void;
    rgbAmountPolicy?: "Whatever" | "Exact" | "AtLeast";
    setRgbAmountPolicy?: (value: "Whatever" | "Exact" | "AtLeast") => void;
    rgbInvoiceExpiresAt?: number | null;
    detectedAsset?: { id: string; ticker: string; name: string } | null;
  };
  const commitAmount = genExt.commitAmount ?? setAmount;
  // Quick RGB receive found no open request: generate one as soon as the slot
  // count is known, so the mode (blinded with a free slot, else witness) is set.
  const [quickCreatePending, setQuickCreatePending] = useState(false);
  useEffect(() => {
    if (!quickCreatePending || colorableUtxoCount === undefined || loading || address) return;
    // With no free slot the receive switches to witness first; wait for it.
    if (colorableUtxoCount === 0 && usePrivacy) return;
    setQuickCreatePending(false);
    void generateInvoice();
  }, [quickCreatePending, colorableUtxoCount, usePrivacy, loading, address, generateInvoice]);
  // Preparing a blinded receive slot finishes the job: once the slot shows up,
  // the invoice is created without a second tap. A failed or deferred
  // preparation (no slot) drops the intent.
  const [createAfterPrepare, setCreateAfterPrepare] = useState(false);
  const prepareSlotsAndCreate = useMemo(
    () =>
      onPrepareSlots
        ? async () => {
            setCreateAfterPrepare(true);
            await onPrepareSlots();
          }
        : undefined,
    [onPrepareSlots],
  );
  useEffect(() => {
    if (!createAfterPrepare || preparingSlots || loading) return;
    setCreateAfterPrepare(false);
    if (address || prepareSlotsError || !usePrivacy || !colorableUtxoCount) return;
    void generateInvoice();
  }, [
    createAfterPrepare,
    preparingSlots,
    loading,
    address,
    prepareSlotsError,
    usePrivacy,
    colorableUtxoCount,
    generateInvoice,
  ]);
  // Lightning → Arkade over Intents: the amount the user asked to land on
  // Arkade, once they press "Create invoice". Owns the screen while set.
  const [intentsReceiveSats, setIntentsReceiveSats] = useState<number | null>(null);
  const lnBtcAmount = genExt.lnBtcAmount ?? "";
  const handleLnBtcAmountChange = genExt.handleLnBtcAmountChange ?? (() => {});
  const rgbExpirySeconds = genExt.rgbExpirySeconds ?? RGB_INVOICE_DEFAULT_EXPIRY_SEC;
  const setRgbExpirySeconds = genExt.setRgbExpirySeconds ?? (() => {});
  const rgbMinConfirmations = genExt.rgbMinConfirmations ?? RGB_RECEIVE_MIN_CONFIRMATIONS;
  const setRgbMinConfirmations = genExt.setRgbMinConfirmations ?? (() => {});
  const rgbQuota = genExt.rgbQuota ?? 1;
  const setRgbQuota = genExt.setRgbQuota ?? (() => {});
  const rgbAmountPolicy = genExt.rgbAmountPolicy ?? "Whatever";
  const setRgbAmountPolicy = genExt.setRgbAmountPolicy ?? (() => {});
  const rgbInvoiceExpiresAt = genExt.rgbInvoiceExpiresAt ?? null;

  const isBtc = selectedAssetId === BTC_ASSET_ID;
  const accountNetworks = useWalletStore((state) => state.accounts);
  // selectedAsset.accountId carries the protocol the asset actually lives
  // on (RGB / SPARK / ARKADE) — much more reliable than the ticker-prefix
  // heuristic which mis-classifies e.g. USDT-on-Spark as RGB.
  const assetFamily = getAssetFamily(
    selectedAssetId,
    selectedAsset?.ticker,
    (selectedAsset as { accountId?: ReceiveAccount } | null)?.accountId,
  );
  const isLiquidAsset = assetFamily === "LIQUID";
  // Liquid reuses the "onchain" network key for generation, so anything drawn
  // from `network` alone (palette, logos) must check for Liquid first.
  const isLiquidReceive = btcLiquidActive || isLiquidAsset;
  const displayTicker = selectedAsset?.ticker ?? (isBtc ? "BTC" : "RGB");
  const selectedAccount: ReceiveAccount = isLiquidAsset
    ? "LIQUID"
    : network === "spark"
      ? "SPARK"
      : network === "arkade"
        ? "ARKADE"
        : network === "lightning" && isBtc && walletChoice === "SPARK"
          ? "SPARK"
          : "RGB";
  // "Lightning invoice → on Arkade" from the Cambia sheet: the rail is
  // Lightning but the funds land on Arkade through an Intents swap. Without
  // this flag the Lightning branch above resolves to RGB and the pick showed
  // a generic Bitcoin URI instead of the corridor. It is the only rail the
  // corridor serves: a native Arkade deposit (ark address or boarding) is no
  // swap and shows none.
  const isArkadeLnRoute = isBtc && network === "lightning" && walletChoice === "ARKADE";
  useEffect(() => {
    // A prepared Intents invoice belongs to the Arkade route it was made on.
    if (!isArkadeLnRoute) setIntentsReceiveSats(null);
  }, [isArkadeLnRoute]);
  const currentMethod =
    network === "spark"
      ? "spark"
      : network === "arkade"
        ? arkSubMode === "boarding"
          ? "boarding"
          : "arkade"
        : network === "lightning"
          ? "lightning"
          : "bitcoin_l1";
  // Typed as RouteResolverAccounts rather than Record<ReceiveAccount, boolean>,
  // so adding an account to the resolver becomes a compile error here instead of
  // a route that silently never appears.
  const routeAccounts: RouteResolverAccounts = {
    // The Lightning rail needs an actual node — gate on the real RLN signal,
    // not `isRgbConnected` (which is also true when only the node-less RGB-L1
    // backing is up, and RGB-L1 cannot do Lightning).
    RGB: isRlnConnected,
    SPARK: isSparkConnected,
    ARKADE: isArkadeConnected,
    LIQUID: isLiquidConnected ?? false,
    RGB_L1: isRgbL1Connected,
    // Bark receives through its own account surface, not the shared deposit
    // picker (kaleido-ui has no account badge for it yet).
    BARK: false,
  };
  // For BTC the account comes from the chip row (btcSelectedAccount); the
  // legacy `selectedAccount` derivation only ever recognised Spark, and then
  // only on the Lightning rail.
  const methodAccount: ReceiveAccount = isBtc ? btcSelectedAccount : selectedAccount;
  // `walletChoice` (and so `methodAccount`) can only ever say "RGB" — the
  // fold in `applyMethodSelection` below maps a picked RGB-L1 route onto it,
  // since kaleido-ui's account union has no RGB-L1 slot. On the on-chain
  // rail that's ambiguous between the two real backings, and the route the
  // resolver actually offered may genuinely be "RGB_L1" — comparing the
  // folded "RGB" against it never matches, so the "Bitcoin address" group
  // (or its RGB-L1 row) could never show as picked/expanded. Resolve which
  // backing is actually serving on-chain, the same way generation does.
  const pickerSelectedAccount: AccountId =
    methodAccount === "RGB" && currentMethod === "bitcoin_l1"
      ? routeAccounts.RGB
        ? "RGB"
        : routeAccounts.RGB_L1
          ? "RGB_L1"
          : "RGB"
      : methodAccount;

  const receiveNetwork = lightningProviderActive
    ? null
    : accountNetworks[btcLiquidActive ? "LIQUID" : pickerSelectedAccount].network;
  // Receive amounts can be typed in fiat too. Mainnet BTC only: an RGB asset
  // has no price to convert against and test coins have no fiat value.
  // `commitAmount` rather than `setAmount` so a fiat-derived amount meets the
  // same Lightning inbound cap a typed one does.
  const amountEntry = useAmountEntryUnit({
    amount,
    setAmount: commitAmount,
    enabled: isBtc,
    fiat: isFiatValuedNetwork(receiveNetwork),
  });

  // One matrix for the picker, enterable by method ("I'll pay you over
  // Lightning") or by account ("top up this balance") — same routes either way,
  // only the grouping axis differs.
  // Set when the pick came from the destination axis, where the user chose an
  // account and not a rail — the QR then stays on the unified URI. Defaults
  // off: every entry into this screen — including before any explicit pick —
  // already resolves one specific default rail (e.g. Lightning via Spark), so
  // the narrowed view is correct from the first render. Only an explicit "By
  // account" pick should widen it back out to the account's full address set.
  const [preferUnifiedQr, setPreferUnifiedQr] = useState(false);

  const arkadeIntentsSolver = useArkadeIntentsSolver();
  const arkadeIntentsReceive = useArkadeIntentsReceiveAvailability(isBtc && !!isArkadeConnected);

  const receiveRoutes = resolveReceiveRoutes({
    assetFamily,
    accounts: routeAccounts,
    isLightningAvailable,
    arkadeIntentsSolver,
    arkadeIntentsReceive,
  });

  const applyMethodSelection = (account: ReceiveAccount, method: DepositTransferMethod) => {
    // `walletChoice` is the account that catches the funds. Both the on-chain
    // and Lightning rails are served by more than one account, so it has to
    // follow the user's account pick — hardcoding "RGB" here is what produced
    // an RGB node address after choosing Spark. LIQUID never reaches this path
    // (its rail is selected separately), so it falls back to RGB.
    const receivingAccount: BtcReceiveAccount = account === "LIQUID" ? "RGB" : account;

    let resolvedNetwork: DepositNetworkKey;
    let resolvedWalletChoice: BtcReceiveAccount;

    switch (method) {
      case "bitcoin_l1":
        resolvedNetwork = "onchain";
        resolvedWalletChoice = receivingAccount;
        break;
      case "lightning":
        resolvedNetwork = "lightning";
        resolvedWalletChoice = receivingAccount;
        break;
      case "spark":
        resolvedNetwork = "spark";
        resolvedWalletChoice = "SPARK";
        break;
      case "arkade":
        resolvedNetwork = "arkade";
        // walletChoice doesn't drive the Arkade rail, but it's still recorded
        // so a remembered route names the account that must stay connected
        // for this pick to be restorable later.
        resolvedWalletChoice = "ARKADE";
        setArkSubMode("ark");
        break;
      case "boarding":
        resolvedNetwork = "arkade";
        resolvedWalletChoice = "ARKADE";
        setArkSubMode("boarding");
        break;
      case "submarine_swap":
        resolvedNetwork = "lightning";
        resolvedWalletChoice = "RGB";
        break;
    }

    setNetwork(resolvedNetwork);
    setWalletChoice(resolvedWalletChoice);
    // Remember this pick as the default for the next BTC deposit — but only
    // for BTC itself, not an RGB/Spark/Arkade asset receive that happens to
    // route through the same rails.
    if (isBtc) {
      onBtcRouteChosen?.(
        resolvedNetwork,
        resolvedWalletChoice,
        method === "boarding" ? "boarding" : undefined,
      );
    }
  };

  if (depositDetected) {
    // Show the network the funds *actually arrived on*, which can differ from
    // the user's last-toggled selection (RLN BTC unified receive exposes both
    // an on-chain address and an LN invoice).
    return (
      <DepositSuccessScreen
        handleDone={handleDone}
        displayTicker={displayTicker}
        selectedAsset={selectedAsset}
        network={detectedNetwork ?? network}
        arkSubMode={arkSubMode}
      />
    );
  }

  const net = NETWORK_CONFIG[isLiquidReceive ? "liquid" : network];
  const isSparkTokenReceive = network === "spark" && !isBtc;
  const isAutoGenerate =
    (network === "onchain" && isBtc) ||
    network === "spark" ||
    network === "arkade" ||
    network === "lightning";
  const addressLabel = resolveDepositAddressLabel({
    network,
    arkSubMode,
    amount: isSparkTokenReceive ? "" : amount,
  });
  const showChannelWarning =
    selectedAccount === "RGB" &&
    !isArkadeLnRoute &&
    network === "lightning" &&
    !channelsLoading &&
    channels.length === 0 &&
    !isSparkConnected;
  const showLiquidityWarning =
    !isSparkLightning &&
    network === "lightning" &&
    maxDepositAmount === 0 &&
    !channelsLoading &&
    !isBtc;
  const isNewRgbAsset = isNewAsset && assetFamily === "RGB";
  // RGB asset received over Lightning: the invoice carries a small BTC leg
  // alongside the asset, which we expose as an editable field (below).
  const isRgbLnReceive = network === "lightning" && !isBtc && assetFamily === "RGB";
  // RGB asset received on-chain — the `createRgbInvoice` path, which gets its
  // own form (every invoice parameter is editable) and generated view (the
  // parameters plus a live expiry countdown).
  const isRgbOnchainReceive = network === "onchain" && !isBtc && assetFamily === "RGB";
  // The node-less wallet's assets are known under RGB_L1, not the RLN account.
  const headerAccount = isRgbOnchainReceive && isRgbL1Connected ? "RGB_L1" : selectedAccount;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground">
      <PageHeader
        className={
          isRgbOnchainReceive
            ? "flex-wrap gap-y-2 [&_[data-slot=page-header-leading]]:min-w-[min(100%,15rem)] [&_.truncate]:whitespace-normal [&_.truncate]:break-words [&_.truncate]:overflow-visible"
            : undefined
        }
        title={`Receive ${selectedAsset?.ticker ?? (isNewAsset ? "RGB" : "Asset")}${
          isRgbOnchainReceive && selectedAsset?.ticker && selectedAsset.ticker !== "RGB"
            ? " on RGB"
            : ""
        }`}
        // BTC receive keeps the logo but drops the "Bitcoin" subtitle.
        subtitle={isRgbOnchainReceive || isBtc ? undefined : selectedAsset?.name}
        titleAlign="start"
        onBack={isRgbOnchainReceive && rgbRequestBack ? rgbRequestBack : handleBack}
        left={
          <span className="shrink-0">
            <AssetIcon
              ticker={displayTicker}
              networkLogoSrc={
                isNewRgbAsset && !newAssetId
                  ? undefined
                  : qrNetworkLogo(
                      assetFamily === "RGB" ? "rgb" : isLiquidReceive ? "liquid" : network,
                    )
              }
              logoUri={trustedAssetLogo(
                headerAccount,
                accountNetworks[headerAccount]?.network,
                isNewRgbAsset ? newAssetId : selectedAssetId,
              )}
              size={28}
            />
          </span>
        }
        right={
          isRgbOnchainReceive ? undefined : (
            <div className="flex shrink-0 items-center gap-1.5">
              <div className="flex size-5 items-center justify-center rounded-full bg-primary/10 shadow-inner">
                <span className="text-xxs font-black text-primary">1</span>
              </div>
              <div className="h-px w-3 bg-white/10" />
              <div className="flex size-5 items-center justify-center rounded-full bg-primary shadow-sm">
                <span className="text-xxs font-black text-background">2</span>
              </div>
            </div>
          )
        }
      />

      {genExt.detectedAsset && (
        <div role="status" className="mx-4 rounded-xl bg-white/5 p-3 text-xs">
          <p>
            Token balance changed. Check the token ID and amount in Activity; this does not confirm
            this payment.
          </p>
          <p className="mt-2 break-all font-mono" translate="no">
            {genExt.detectedAsset.id}
          </p>
        </div>
      )}

      {(() => {
        // Suppress the destination/transfer chip rail whenever the user is
        // creating a *new* asset (RGB / Spark / Arkade). The destination is
        // implicit — it's the protocol they just chose on the asset
        // selection step — so the chip rail just duplicates info the
        // Receive Summary card already shows.
        // Liquid has a single destination (the Liquid account) and one
        // confidential address — no account/method choice. Show a Liquid chip
        // instead of the choice rail (kaleido-ui's AccountChoiceChip can't
        // render LIQUID anyway).
        if (isLiquidAsset) {
          return (
            <div className="flex-shrink-0 bg-background px-4 py-2">
              <p className="text-xxs font-bold uppercase tracking-widest text-white/35">
                Destination Account
              </p>
              <div className="mt-1.5">
                <NetworkBadgeWrapper network="Liquid" size="sm" showLabel />
              </div>
            </div>
          );
        }
        // For node-less RGB asset receives there is only one possible route
        // (RGB on-chain invoice), so a "Change" route selector offers no
        // real choice and only clutters the screen.
        const singleRgbRoute = !isBtc && assetFamily === "RGB" && receiveRoutes.length <= 1;
        const hideDestinationRail = isNewAsset || singleRgbRoute;
        if (hideDestinationRail) return null;
        return (
          <div className="flex-shrink-0 space-y-1.5 bg-background px-4 py-2">
            {isBtc && lightningProviderRoute === "nwc" && (
              <button
                type="button"
                data-testid="deposit-provider-lightning"
                aria-pressed={lightningProviderActive}
                onClick={onSelectLightning}
                className={cn(
                  "flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-bold",
                  lightningProviderActive
                    ? "bg-primary/10 text-primary"
                    : "bg-white/4 text-white/90 hover:bg-white/6",
                )}
              >
                <NetworkBadgeWrapper network="LN" size="sm" />
                {rgbAccountTitle}
              </button>
            )}
            <ReceiveRoutePicker
              routes={receiveRoutes}
              // The RGB slot is whichever wallet is actually connected — see
              // resolveRgbAccountTitle. Decided in Deposit, which is where the
              // RLN-vs-node-less split is known.
              accountTitles={{
                RGB: rgbAccountTitle,
                RGB_L1: isBtc ? t("rgbUx.btcRgbAccount") : "RGB",
              }}
              selected={
                lightningProviderActive
                  ? undefined
                  : btcLiquidActive
                    ? { account: "LIQUID", method: "liquid" }
                    : {
                        account: pickerSelectedAccount,
                        method:
                          !isBtc && assetFamily === "RGB" && currentMethod === "bitcoin_l1"
                            ? "rgb_l1"
                            : currentMethod,
                      }
              }
              onSelect={(route, source) => {
                // A destination pick keeps the QR on the account's unified URI.
                // The route it carries is only the native rail, needed so the
                // screen can resolve a destination — honouring it as a rail
                // choice would narrow the QR to one of the addresses the user
                // deliberately did not choose between.
                setPreferUnifiedQr(source === "account");
                // Liquid has its own pair of callbacks and is not in
                // DepositTransferMethod, so it is handled before the shared
                // account/method mapping.
                if (route.method === "liquid") {
                  onSelectBtcLiquid?.();
                  return;
                }
                onResetBtcLiquid?.();
                // Switching rails drops any prepared external-Lightning (NWC)
                // receive.
                onResetLightning?.();
                // RGB_L1 shares the RGB account's on-chain rail; the narrower
                // ReceiveAccount union has no separate entry for it.
                if (route.account === "BARK") return;
                const account: ReceiveAccount = route.account === "RGB_L1" ? "RGB" : route.account;
                if (route.method === "rgb_l1") {
                  applyMethodSelection(account, "bitcoin_l1");
                  return;
                }
                applyMethodSelection(account, route.method as DepositTransferMethod);
              }}
            />
          </div>
        );
      })()}

      <ScrollArea
        className="flex-1"
        viewportAs="main"
        // `min-h-full + flex flex-col + [&>*]:my-auto` keeps the receive
        // content vertically centered when it fits in the popup, and
        // anchors to the top (no clipped header) when content overflows
        // — `my-auto` resolves to 0 once the child is taller than the
        // viewport, where the previous `justify-center` pushed the QR
        // above the scroll origin and the user could not scroll back up
        // on the BTC deposit page with 3 addresses listed.
        viewportClassName={cn(
          "flex min-h-full flex-col gap-2.5 px-4 py-2.5",
          !isRgbOnchainReceive && "[&>*]:my-auto",
        )}
      >
        {/* Lightning Address — shown for BTC on the Spark/Lightning receive
            paths since it's a strictly better receive primitive than a
            single-use invoice (reusable, shorter to share, works from any
            LN wallet). */}
        {isArkadeLnRoute && intentsReceiveSats !== null ? (
          <ArkadeIntentsReceiveInvoice
            amountSats={intentsReceiveSats}
            onBack={() => setIntentsReceiveSats(null)}
          />
        ) : (
          isArkadeLnRoute && (
            // Lightning → Arkade is a corridor swap and solvers cannot issue an
            // amountless invoice: the amount is asked here, with what it costs,
            // before the invoice is requested.
            <ArkadeIntentsCorridorPanel
              initialDirection="ln_to_ark"
              lockDirection
              onReceive={(sats) => setIntentsReceiveSats(sats)}
            />
          )
        )}
        {!isArkadeLnRoute &&
          shouldShowLightningAddress({
            isBitcoin: isBtc,
            network,
            externalRoute: lightningProviderRoute,
            account: selectedAccount,
          }) && <LightningAddressCard />}
        {isRgbLnReceive && (
          <div className="space-y-2">
            <RgbLnBtcLegInput value={lnBtcAmount} onChange={handleLnBtcAmountChange} />
            <RgbExpiryField expirySeconds={rgbExpirySeconds} onExpiryChange={setRgbExpirySeconds} />
          </div>
        )}
        {isBtc && lightningProviderActive && lightningProviderRoute === "nwc" ? (
          <LightningNwcDeposit balanceSats={lightningBalanceSats} onSettled={onLightningSettled} />
        ) : isArkadeLnRoute ? null : isBtc && accountReceiveResult ? (
          // All BTC account receives share one panel: inline amount field +
          // "Copy Bitcoin URI" + the address-row picker. RGB's result is
          // already shape-compatible (BIP21 qrValue + onchain/lightning rows),
          // and this panel has no regenerate CTA, which sidesteps the
          // unreliable RGB on-chain regenerate path.
          <StaticAccountReceive
            btcSelectedAccount={btcSelectedAccount}
            currentMethod={currentMethod}
            preferUnifiedQr={preferUnifiedQr}
            result={accountReceiveResult}
            invoiceStatus={invoiceStatus}
            isInvoicePending={isInvoicePending}
            isInvoicePaid={isInvoicePaid}
            isInvoiceFailedOrExpired={isInvoiceFailedOrExpired}
            amount={amount}
            handleAmountChange={handleAmountChange}
            amountEntry={amountEntry}
            loading={loading}
            copied={copied}
            copyToClipboard={copyToClipboard}
          />
        ) : isBtc && !accountReceiveResult && loading ? (
          <div className="flex flex-col items-center gap-4 py-10">
            <div
              className={cn(
                "flex size-16 items-center justify-center rounded-2xl",
                NETWORK_CONFIG[accountNetworkConfigKey(btcSelectedAccount)].bg,
              )}
            >
              <Icon
                name="autorenew"
                className={cn(
                  "animate-spin text-icon-4xl",
                  NETWORK_CONFIG[accountNetworkConfigKey(btcSelectedAccount)].text,
                )}
              />
            </div>
            <div className="space-y-1 text-center">
              <p className="text-sm font-bold text-muted-foreground">Generating addresses...</p>
            </div>
          </div>
        ) : isRgbOnchainReceive ? (
          <RgbReceiveRequests
            onBackChange={onRgbRequestBackChange}
            autoStart={rgbQuickReceive && isNewRgbAsset}
            onAutoCreate={() => setQuickCreatePending(true)}
            onAutoStartHandled={onRgbQuickReceiveHandled}
            receiveOnly
            currentInvoice={address}
            assetId={isNewRgbAsset ? (newAssetId ?? "") : selectedAssetId}
            onNew={() => {
              setAddress("");
              setRecipientId("");
            }}
            onCustomize={(req) => {
              setAddress("");
              setRecipientId("");
              if (isNewRgbAsset && setNewAssetId && !rgbReceiveUsdt) {
                setNewAssetId(req.assetId ?? "");
              }
              setUsePrivacy(!req.witness);
              if (req.minConfirmations > 0) {
                setRgbMinConfirmations(req.minConfirmations);
              }
              setAmount(rgbRequestAmountInput(req));
            }}
            hideQuickAmount={
              (selectedAsset as { collectibleSchema?: string } | undefined)?.collectibleSchema ===
              "Uda"
            }
            expirySeconds={rgbExpirySeconds}
            minConfirmations={rgbMinConfirmations}
            quota={rgbQuota}
            amountPolicy={rgbAmountPolicy}
            onQuickOptions={(req, next) => {
              setAddress("");
              setRecipientId("");
              if (isNewRgbAsset && setNewAssetId && !rgbReceiveUsdt) {
                setNewAssetId(req.assetId ?? "");
              }
              setUsePrivacy(!req.witness);
              setRgbExpirySeconds(next.expirySeconds);
              setRgbMinConfirmations(next.minConfirmations);
              if (next.quota != null) setRgbQuota(next.quota);
              if (next.amountPolicy != null) setRgbAmountPolicy(next.amountPolicy);
              setAmount(rgbRequestAmountInput(req));
              setQuickCreatePending(true);
            }}
            onQuickAmount={(req, nextAmount) => {
              setAddress("");
              setRecipientId("");
              if (isNewRgbAsset && setNewAssetId && !rgbReceiveUsdt) {
                setNewAssetId(req.assetId ?? "");
              }
              setUsePrivacy(!req.witness);
              if (req.minConfirmations > 0) {
                setRgbMinConfirmations(req.minConfirmations);
              }
              setAmount(nextAmount);
              setQuickCreatePending(true);
            }}
          >
            {!address ? (
              <RgbReceiveForm
                rgbNetwork={accountNetworks.RGB_L1.network}
                assetTicker={isNewRgbAsset && !rgbReceiveUsdt ? undefined : selectedAsset?.ticker}
                assetPrecision={selectedAsset?.precision}
                assetId={isNewRgbAsset ? (newAssetId ?? "") : selectedAssetId}
                onAssetIdChange={
                  isNewRgbAsset && setNewAssetId && !rgbReceiveUsdt
                    ? (value) => {
                        setNewAssetId(value);
                        // Units and precision belong to the asset; don't carry
                        // an amount over to a different one.
                        setAmount("");
                      }
                    : undefined
                }
                assetOptions={ownedRgbAssets}
                amount={amount}
                onAmountChange={handleAmountChange}
                unitLabel={getUnitLabel()}
                expirySeconds={rgbExpirySeconds}
                onExpiryChange={setRgbExpirySeconds}
                minConfirmations={rgbMinConfirmations}
                onMinConfirmationsChange={setRgbMinConfirmations}
                quota={rgbQuota}
                onQuotaChange={setRgbQuota}
                amountPolicy={rgbAmountPolicy}
                onAmountPolicyChange={setRgbAmountPolicy}
                isCollectible={
                  (selectedAsset as { collectibleSchema?: string } | undefined)
                    ?.collectibleSchema === "Uda"
                }
                usePrivacy={usePrivacy}
                setUsePrivacy={setUsePrivacy}
                colorableUtxoCount={colorableUtxoCount}
                freeColorableOutpoint={freeColorableOutpoint}
                needsColorableUtxos={needsColorableUtxos ?? false}
                onOpenCreateUtxos={onOpenCreateUtxos}
                onPrepareSlots={prepareSlotsAndCreate}
                blindedNeedsBtc={blindedNeedsBtc}
                btcConfirming={btcConfirming}
                preparingSlots={preparingSlots}
                prepareSlotsError={prepareSlotsError}
                assetNote={
                  isNewRgbAsset && rgbReceiveUsdt && !newAssetId
                    ? t("usdtHome.firstReceiveNote")
                    : undefined
                }
                onAddBtc={onAddRgbBtc}
                loading={loading}
                onGenerate={generateInvoice}
              />
            ) : (
              <RgbGeneratedInvoice
                invoice={address}
                assetTicker={isNewRgbAsset && !rgbReceiveUsdt ? undefined : selectedAsset?.ticker}
                assetId={isNewRgbAsset ? (newAssetId ?? "") : selectedAssetId}
                amount={amount}
                unitLabel={getUnitLabel()}
                minConfirmations={rgbMinConfirmations}
                usePrivacy={usePrivacy}
                rgbNetwork={accountNetworks.RGB_L1.network}
                expiresAt={rgbInvoiceExpiresAt}
                expirySeconds={rgbExpirySeconds}
                copied={copied}
                copyToClipboard={copyToClipboard}
                loading={loading}
                // Back to the form with every setting intact, so "change the
                // amount / expiry and re-share" is one round trip.
                onEditSettings={() => {
                  setAddress("");
                  setRecipientId("");
                }}
                onRegenerate={generateInvoice}
              />
            )}
          </RgbReceiveRequests>
        ) : !address ? (
          <DepositPreGeneration
            selectedAsset={selectedAsset}
            isBtc={isBtc}
            network={network}
            net={net}
            selectedAccount={selectedAccount as DepositAccountId}
            currentMethod={currentMethod}
            channelsLoading={channelsLoading}
            showChannelWarning={showChannelWarning}
            showLiquidityWarning={showLiquidityWarning}
            isAutoGenerate={isAutoGenerate}
            loading={loading}
            usePrivacy={usePrivacy}
            setUsePrivacy={setUsePrivacy}
            amount={amount}
            handleAmountChange={handleAmountChange}
            getUnitLabel={getUnitLabel}
            generateInvoice={generateInvoice}
            needsColorableUtxos={needsColorableUtxos}
            onOpenCreateUtxos={onOpenCreateUtxos}
            showReceiveSummary={!isNewRgbAsset}
            isNewRgbAsset={isNewRgbAsset}
            newAssetId={newAssetId}
            setNewAssetId={setNewAssetId}
            colorableUtxoCount={colorableUtxoCount}
          />
        ) : shouldUseStaticReceivePanel(network) ? (
          <StaticGeneratedReceive
            network={network}
            address={address}
            addressLabel={addressLabel}
            recipientId={recipientId}
            copied={copied}
            copyToClipboard={copyToClipboard}
            isSparkAmountBound={network === "spark" && isBtc && Boolean(amount)}
          />
        ) : (
          <DepositGeneratedView
            qrLogoSrc={qrNetworkLogo(
              isLiquidReceive ? "liquid" : network === "onchain" && !isBtc ? "rgb" : network,
            )}
            network={network}
            net={net}
            isBtc={isBtc}
            address={address}
            addressLabel={addressLabel}
            recipientId={recipientId}
            arkSubMode={arkSubMode}
            invoiceStatus={invoiceStatus}
            isInvoicePending={isInvoicePending}
            isInvoicePaid={isInvoicePaid}
            isInvoiceFailedOrExpired={isInvoiceFailedOrExpired}
            amount={amount}
            handleAmountChange={handleAmountChange}
            loading={loading}
            copied={copied}
            copyToClipboard={copyToClipboard}
            getUnitLabel={getUnitLabel}
            selectedAsset={selectedAsset}
            maxDepositAmount={maxDepositAmount}
            setAddress={setAddress}
            setRecipientId={setRecipientId}
            setAmount={setAmount}
            setInvoiceStatus={setInvoiceStatus}
            handleDone={handleDone}
            onRegenerate={generateInvoice}
            showQrNetworkBadge={false}
            // Regeneration is unreliable for RGB on-chain deposits. Keep it
            // disabled here while preserving the control in BtcUnifiedReceive.
            showRegenerate={false}
          />
        )}
      </ScrollArea>
    </div>
  );
}
