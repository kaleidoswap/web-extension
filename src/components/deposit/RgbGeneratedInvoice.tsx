import { UsdtContractNote } from "@/components/rgb/UsdtContractNote";
import { RgbInvoiceQr } from "@/components/rgb/RgbInvoiceQr";
import { usdtRgbContractId } from "@/lib/assets/known-assets";
import { Spinner } from "@/components/shared/spinner";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn, CopyIcon, Icon, NETWORK_CONFIG } from "kaleido-ui";

import { formatDuration } from "./duration";
import { NetworkBadgeWrapper } from "@/components/shared/NetworkBadgeWrapper";

function useNowSeconds(enabled: boolean): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, [enabled]);
  return now;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-xxs text-white/40">{label}</span>
      <span className="truncate text-xxs font-bold text-white/80">{value}</span>
    </div>
  );
}

export interface RgbGeneratedInvoiceProps {
  invoice: string;
  /** Ticker of the asset the invoice is bound to, when it is bound to one. */
  assetTicker?: string;
  /** Asset id the invoice was generated for ("" ⇒ any RGB asset). */
  assetId: string;
  /** Formatted amount the invoice requests ("" ⇒ sender chooses). */
  amount: string;
  unitLabel: string;
  minConfirmations: number;
  /** True ⇒ blinded receive; false ⇒ witness receive. */
  usePrivacy: boolean;
  rgbNetwork: string;
  /** Unix seconds the invoice expires at, when the backend reported one. */
  expiresAt: number | null;
  /** Requested lifetime, used as the label when no absolute expiry is known. */
  expirySeconds: number;
  copied: string | null;
  copyToClipboard: (text: string) => Promise<void>;
  loading: boolean;
  /** Return to the form with the current settings intact. */
  onEditSettings: () => void;
  /** Re-run generation with the current settings (used once expired). */
  onRegenerate: () => void | Promise<void>;
}

/**
 * RGB on-chain generated invoice.
 *
 * Beyond the QR + copy affordances, this shows what the invoice actually
 * encodes — asset, amount, receive mode, confirmations and a live expiry
 * countdown — and offers a way back into the form to change any of it. The
 * generic `DepositGeneratedView` shows none of the RGB invoice parameters, so
 * once generated the user had no way to tell (or change) what they had shared.
 */
export function RgbGeneratedInvoice({
  invoice,
  assetTicker,
  assetId,
  amount,
  unitLabel,
  minConfirmations,
  usePrivacy,
  rgbNetwork,
  expiresAt,
  expirySeconds,
  copied,
  copyToClipboard,
  loading,
  onEditSettings,
  onRegenerate,
}: RgbGeneratedInvoiceProps) {
  const { t } = useTranslation();
  const isUsdt = Boolean(assetId) && assetId === usdtRgbContractId(rgbNetwork);
  const now = useNowSeconds(expiresAt !== null);
  const secondsLeft = expiresAt !== null ? expiresAt - now : null;
  const isExpired = secondsLeft !== null && secondsLeft <= 0;
  const isExpiringSoon = secondsLeft !== null && secondsLeft > 0 && secondsLeft < 5 * 60;
  const net = NETWORK_CONFIG.onchain;
  const isInvoiceCopied = copied === invoice;

  return (
    <div className="space-y-2.5 animate-in fade-in zoom-in-95 duration-300">
      <div className="flex flex-col items-center gap-2.5">
        <div
          className={cn(
            "relative flex flex-col items-center rounded-2xl border-2 bg-white p-2 transition-all",
            net.qrBorder,
          )}
          style={net.qrGlow}
        >
          <RgbInvoiceQr invoice={invoice} assetId={assetId} network={rgbNetwork} />
          {isExpired && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-2xl bg-background/85 backdrop-blur-sm">
              <Icon name="schedule" className="text-icon-2xl text-warning" />
              <p className="text-xs font-bold text-warning">{t("rgbUx.invoiceExpired")}</p>
            </div>
          )}
          {loading && !isExpired && (
            <div className="absolute inset-0 flex items-center justify-center rounded-2xl bg-white/80 backdrop-blur-sm">
              <Spinner size="lg" tone="current" className="text-network-bitcoin" />
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={isExpired}
          className={cn(
            "flex items-center gap-1 rounded-full px-2.5 py-1 text-xxs font-bold uppercase tracking-widest transition-all",
            isInvoiceCopied
              ? "bg-primary/10 text-primary"
              : "bg-white/[0.08] text-muted-foreground hover:bg-accent hover:text-white",
            isExpired && "opacity-40",
          )}
          onClick={(event) => {
            event.stopPropagation();
            void copyToClipboard(invoice);
          }}
        >
          <Icon name={isInvoiceCopied ? "check" : "content_copy"} className="text-icon-sm" />
          {isInvoiceCopied ? "Copied" : "Copy RGB invoice"}
        </button>
      </div>

      {isUsdt && <UsdtContractNote contractId={assetId} />}

      {/* What the sender's wallet will read out of this invoice. */}
      <div className="space-y-1.5 rounded-xl bg-white/3 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xxs font-bold uppercase tracking-widest text-white/35">
            Invoice details
          </p>
          <button
            type="button"
            data-testid="rgb-invoice-edit"
            onClick={onEditSettings}
            className="flex items-center gap-1 rounded-full bg-white/5 px-2 py-0.5 text-xxs font-bold text-primary transition-all hover:bg-white/10 active:scale-[0.97]"
          >
            <Icon name="edit" className="text-icon-xxs" />
            Change
          </button>
        </div>
        <SummaryRow
          label="Asset"
          value={assetTicker ?? (assetId ? "Specific asset" : "New RGB asset")}
        />
        <SummaryRow label="Amount" value={amount ? `${amount} ${unitLabel}` : "Sender chooses"} />
        {!isUsdt && (
          <SummaryRow label="Receive mode" value={usePrivacy ? "Blinded (private)" : "Witness"} />
        )}
        <SummaryRow
          label="Confirmations"
          value={minConfirmations === 1 ? "1 block" : `${minConfirmations} blocks`}
        />
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-xxs text-white/40">Expires</span>
          <span
            className={cn(
              "text-xxs font-bold tabular-nums",
              isExpired ? "text-danger" : isExpiringSoon ? "text-warning" : "text-white/80",
            )}
            data-testid="rgb-invoice-expiry"
          >
            {secondsLeft === null
              ? `in ${formatDuration(expirySeconds)}`
              : isExpired
                ? "Expired"
                : `in ${formatDuration(secondsLeft)}`}
          </span>
        </div>
      </div>

      {isExpired && (
        <button
          type="button"
          data-testid="rgb-invoice-regenerate"
          disabled={loading}
          onClick={() => void onRegenerate()}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary/15 px-3 py-2 text-xs font-bold text-primary transition-all hover:bg-primary/25 active:scale-[0.98] disabled:opacity-50"
        >
          <Icon
            name="refresh"
            className={cn("text-icon-sm", loading && "ks-refresh-spin animate-spin")}
          />
          Generate a new invoice
        </button>
      )}

      <div className="space-y-1.5">
        <p className="text-xxs font-bold uppercase tracking-widest text-white/30">
          Share with the sender
        </p>
        <div
          data-testid="deposit-generated-address"
          data-address={invoice}
          data-network="onchain"
          className={cn(
            // items-center, not items-start: the invoice always renders in full,
            // so the badges and the copy affordance centre against a tall block
            // instead of clinging to its first line.
            "group flex cursor-pointer items-center gap-2 rounded-xl bg-white/3 px-2.5 py-2",
            "transition-all hover:bg-white/6 active:scale-[0.98]",
          )}
          style={{ borderLeftWidth: 3, borderLeftColor: net.color }}
          onClick={() => void copyToClipboard(invoice)}
        >
          {/* Both rails at a glance: an RGB asset settling on Bitcoin L1. */}
          <div className="flex flex-shrink-0 flex-col gap-1">
            <NetworkBadgeWrapper network="RGB20" size="sm" />
            <NetworkBadgeWrapper network="L1" size="sm" />
          </div>
          <div className="min-w-0 flex-1">
            <p className={cn("text-xxs font-bold uppercase tracking-widest", net.text)}>
              <span data-testid="deposit-address-label">RGB Invoice</span>
            </p>
            {/* Shown whole and unsliced: an RGB invoice is a URI, not an address
                — the 4-character grouping that helps humans compare addresses
                just shredded it into unreadable fragments. */}
            <p className="mt-0.5 break-all font-mono text-tiny leading-relaxed text-white/70">
              {invoice}
            </p>
          </div>
          <CopyIcon copied={isInvoiceCopied} />
        </div>
      </div>

      <p className="flex items-start gap-1.5 px-1 text-tiny leading-snug text-white/40">
        <Icon name="info" className="mt-[1px] flex-shrink-0 text-icon-xxs" />
        <span>
          Keep this screen or the wallet open until the sender pays — the transfer is only credited
          after{" "}
          {minConfirmations === 0
            ? "it is broadcast"
            : `${minConfirmations} confirmation${minConfirmations === 1 ? "" : "s"}`}
          .
        </span>
      </p>
    </div>
  );
}
