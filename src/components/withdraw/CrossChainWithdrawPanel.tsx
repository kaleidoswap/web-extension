/**
 * Cross-chain Withdraw panel (Spark USDB/BTC → USDT/USDC on EVM/Solana).
 *
 * Rendered inside the Withdraw screen when the pasted destination is an
 * EVM/Solana address. Owns the source-asset + amount + destination-route
 * selection, shows a live estimate, then drives the one-tap withdraw
 * (quote → internal Spark send → submit → track) via useCrossChainWithdraw.
 */
import { useState } from "react";
import { Spinner } from "@/components/shared/spinner";
import { cn, Icon } from "kaleido-ui";
import { useBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { isFiatValuedNetwork } from "@/lib/portfolio/fiat-valuation";
import { useWalletStore } from "@/store/wallet-store";
import { toSafeSparkSendAmount, useCrossChainWithdraw } from "@/hooks/use-crosschain-withdraw";
import { OrchestraOrderTracker } from "@/components/shared/OrchestraOrderTracker";
import { OrchestraRoutePath } from "@/components/shared/OrchestraRoutePath";
import {
  assetIconUrl,
  chainIconUrl,
  chainLabel,
  formatSmallUnits,
  describeOrchestraFee,
  routeHops,
} from "@/lib/bridge/orchestra-ui";
import type { CrossChainFamily, CrossChainSourceKey } from "@/lib/transfers/crosschain";

export interface CrossChainWithdrawPanelProps {
  /** Normalized recipient address on the destination chain. */
  address: string;
  family: CrossChainFamily;
  /** Called when the flow is finished/closed — return to the dashboard. */
  onDone: () => void;
}

const SOURCE_LABEL: Record<CrossChainSourceKey, string> = {
  USDB: "USDB",
  BTC: "BTC",
};

/** Middle-ellipsize a long address for the compact recipient row. */
function truncateAddress(addr: string): string {
  return addr.length > 20 ? `${addr.slice(0, 10)}…${addr.slice(-8)}` : addr;
}

export function CrossChainWithdrawPanel({ address, family, onDone }: CrossChainWithdrawPanelProps) {
  const cc = useCrossChainWithdraw({ recipientAddress: address, family });
  const sparkFiatValued = useWalletStore((s) => isFiatValuedNetwork(s.accounts.SPARK.network));
  const { formatFiatValue } = useBitcoinFormat({ fiat: sparkFiatValued });
  // The recipient is seeded from the destination field the user already pasted
  // into, so by default it renders as a compact row instead of a second input.
  // It expands to an editable field on tap — or automatically when the address
  // stops matching the selected chain's family (e.g. after switching to Solana).
  const [editingRecipient, setEditingRecipient] = useState(false);

  // ---- Tracking view ----
  if (cc.step === "tracking" && cc.order) {
    return (
      <OrchestraOrderTracker
        order={cc.order}
        from={{
          ticker: SOURCE_LABEL[cc.sourceKey],
          assetIconUrl: assetIconUrl(SOURCE_LABEL[cc.sourceKey]),
          chainIconUrl: chainIconUrl("spark"),
        }}
        to={{
          ticker: cc.destToken,
          assetIconUrl: assetIconUrl(cc.destToken),
          chainIconUrl: chainIconUrl(cc.destChain),
        }}
        completionTitle="Withdrawal Complete!"
        completionSubtitle={`${cc.destToken} delivered to ${chainLabel(cc.destChain)}`}
        receivedText={
          cc.order.amountOut
            ? `${formatSmallUnits(cc.order.amountOut, cc.destDecimals)} ${cc.destToken}`
            : undefined
        }
        stuck={cc.stuck}
        pollError={cc.pollError}
        onRefreshBalance={cc.refetchBalance}
        onDone={onDone}
      />
    );
  }

  // ---- Processing view (quote → send → submit in flight) ----
  if (cc.step === "processing") {
    return (
      <div className="flex flex-col items-center justify-center gap-4 py-20">
        <Spinner size="xl" />
        <p className="text-sm text-white/60">Submitting withdrawal…</p>
        <p className="text-xs text-white/30 text-center px-6">
          Creating a quote and sending from your Spark wallet. Don&apos;t close the popup.
        </p>
      </div>
    );
  }

  // ---- Configure / review views ----
  // Source amounts are rendered in the wallet's BTC unit (sats by default), not
  // hardcoded whole BTC.
  const spendableHuman = cc.formatSourceAmount(cc.sourceSpendableRawString);
  const estimateOutHuman = cc.estimate
    ? formatSmallUnits(cc.estimate.estimatedOut, cc.destDecimals)
    : null;
  // In "receive" mode the estimate summary shows the source cost instead.
  const requiredSourceHuman =
    cc.requiredSourceRaw !== "0" ? cc.formatSourceAmount(cc.requiredSourceRaw) : null;
  const isReceiveMode = cc.amountMode === "receive";
  /** What actually leaves the Spark wallet, in source smallest units. */
  const sendingRaw = isReceiveMode ? cc.requiredSourceRaw : cc.amountRaw;
  const hasSendingAmount = sendingRaw !== "0";
  // The fee Orchestra actually quoted (a real amount in its own fee asset), and
  // the hop path the swap takes — both straight from the live estimate.
  // The fee is quoted in the stablecoin the swap routes through, which is often
  // neither side of the user's trade — pass both legs so the share shown is
  // computed from real amounts instead of the API's floor-capped feeBps.
  const fee = describeOrchestraFee(cc.estimate, {
    sourceAmountRaw: hasSendingAmount ? sendingRaw : undefined,
    sourceAsset: SOURCE_LABEL[cc.sourceKey],
    destAmountRaw: cc.estimate?.estimatedOut,
    destAsset: cc.destToken,
  });
  const hops = routeHops(cc.estimate?.route);

  // ---- Review view (explicit confirmation before funds move) ----
  if (cc.step === "review") {
    return (
      <div className="space-y-4">
        <div className="rounded-xl bg-primary/10 p-3 flex items-center gap-2.5">
          <Icon name="receipt_long" className="text-primary text-lg" />
          <p className="text-xs text-primary font-medium">Review withdrawal</p>
        </div>

        <div className="bg-card/70 rounded-xl p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <span className="text-xs text-muted-foreground">You send</span>
            <span className="flex items-center gap-1.5 text-sm font-semibold text-white text-right">
              {assetIconUrl(SOURCE_LABEL[cc.sourceKey]) && (
                <img
                  src={assetIconUrl(SOURCE_LABEL[cc.sourceKey])}
                  alt=""
                  className="size-4 rounded-full"
                />
              )}
              {isReceiveMode && hasSendingAmount ? "~" : ""}
              {hasSendingAmount ? cc.formatSourceAmount(sendingRaw) : "—"}
            </span>
          </div>
          <div className="flex items-start justify-between gap-3">
            <span className="text-xs text-muted-foreground">You receive</span>
            <span className="flex items-center gap-1.5 text-sm font-semibold text-primary text-right">
              {assetIconUrl(cc.destToken) && (
                <img src={assetIconUrl(cc.destToken)} alt="" className="size-4 rounded-full" />
              )}
              {isReceiveMode ? "" : "~"}
              {isReceiveMode
                ? `${formatSmallUnits(cc.amountRaw, cc.destDecimals)} ${cc.destToken}`
                : estimateOutHuman
                  ? `${estimateOutHuman} ${cc.destToken}`
                  : "—"}
            </span>
          </div>
          {fee && (
            <div className="flex items-start justify-between gap-2">
              {/* Real quoted fee: absolute amount in the asset it is charged in,
                  plus a share derived from this swap's own amounts. */}
              <span className="text-xs text-muted-foreground">Bridge fee (est.)</span>
              <span className="flex flex-col items-end leading-tight">
                <span className="text-xs text-white/60 tabular-nums">{fee.text}</span>
                {fee.note && <span className="text-xxs text-white/35">{fee.note}</span>}
              </span>
            </div>
          )}
          {hops.length > 1 && (
            <div className="flex items-start justify-between gap-2">
              <span className="shrink-0 text-xs text-muted-foreground">Route</span>
              <OrchestraRoutePath hops={hops} sourceChain="spark" destChain={cc.destChain} />
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Network</span>
            <span className="flex items-center gap-1.5 text-xs text-white/80">
              <img src={chainIconUrl(cc.destChain)} alt="" className="size-3.5 rounded-full" />
              {chainLabel(cc.destChain)}
            </span>
          </div>
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground">Recipient</span>
            <p className="break-all font-mono text-xxs text-white/80">{cc.recipientAddress}</p>
          </div>
        </div>

        <p className="text-xxs text-white/40 leading-snug">
          Amounts are estimates until the bridge quote is locked in. Cross-chain withdrawals can
          take a few minutes and cannot be reversed — check the recipient address and network.
        </p>

        {cc.error && <p className="text-xs text-danger">{cc.error}</p>}

        <div className="flex gap-2">
          <button
            onClick={cc.cancelReview}
            className="flex-1 py-3.5 rounded-xl font-semibold text-sm bg-white/8 text-white/80 hover:bg-white/15 transition-colors"
          >
            Back
          </button>
          <button
            onClick={() => void cc.submitWithdraw()}
            disabled={!cc.canSubmit}
            className="flex-1 py-3.5 rounded-xl font-semibold text-sm bg-primary text-background hover:bg-primary/90 active:scale-[0.98] transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Confirm &amp; send
          </button>
        </div>
      </div>
    );
  }

  // Editable-either-side swap card: the pinned side holds the input, the other
  // side displays the live estimate and can be tapped to pin it instead.
  const pinSend = () => {
    cc.setAmountMode("send");
    // Clear rather than carry the number over — "1000" means sats on one side
    // and whole USDT on the other, and silently reinterpreting it is how a
    // wrong-magnitude withdrawal happens.
    cc.setAmount("");
  };
  const pinReceive = () => {
    if (!cc.receiveModeSupported) return;
    cc.setAmountMode("receive");
    cc.setAmount("");
  };

  // Approximate USD value of what leaves the wallet — BTC via the live price,
  // USDB at its $1 peg. Gives the sats amount immediate fiat context.
  let safeSendingAmount: number | null = null;
  if (hasSendingAmount) {
    try {
      safeSendingAmount = toSafeSparkSendAmount(sendingRaw, cc.sourceKey);
    } catch {
      // The exact raw amount is still shown in the form/review. A fiat hint is
      // optional and must not introduce a lossy conversion for unsupported sizes.
    }
  }
  const sendFiatHint =
    safeSendingAmount !== null && sparkFiatValued
      ? cc.sourceKey === "BTC"
        ? formatFiatValue(safeSendingAmount)
        : `~$${(safeSendingAmount / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })}`
      : "";

  const recipientNeedsInput = editingRecipient || !cc.recipientAddress || !cc.recipientValid;

  const amountInput = (
    <input
      type="text"
      inputMode="decimal"
      autoFocus={false}
      value={cc.amount}
      onChange={(e) =>
        cc.setAmount(
          // A sats-denominated field has no fractional part to enter —
          // dropping "." keeps "0.5" from silently truncating to 0.
          e.target.value.replace(cc.amountInputDecimals === 0 ? /[^0-9]/g : /[^0-9.]/g, ""),
        )
      }
      placeholder={cc.amountInputDecimals === 0 ? "0" : "0.00"}
      className="min-w-0 flex-1 bg-transparent text-3xl font-semibold text-white placeholder:text-white/20 focus:outline-none"
    />
  );

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="rounded-xl bg-primary/10 p-3 flex items-center gap-2.5">
        <Icon name="swap_horiz" className="text-primary text-lg" />
        <p className="text-xs text-primary font-medium">
          Cross-chain withdrawal · {cc.family === "evm" ? "EVM" : "Solana"}
        </p>
      </div>

      {/* ---- You send (Spark) ---- */}
      <div className="rounded-2xl bg-card/70 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xxs font-semibold uppercase tracking-wider text-white/35">
            You send · Spark
          </span>
          {/* Source asset picker, inline where the amount it denominates lives */}
          <div className="flex gap-1.5">
            {(["USDB", "BTC"] as CrossChainSourceKey[]).map((key) => (
              <button
                key={key}
                onClick={() => cc.setSourceKey(key)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                  cc.sourceKey === key
                    ? "border-primary/60 bg-primary/10 text-white"
                    : "border-white/8 bg-black/20 text-white/60 hover:text-white",
                )}
              >
                {assetIconUrl(key) && (
                  <img src={assetIconUrl(key)} alt="" className="size-3.5 rounded-full" />
                )}
                {key}
              </button>
            ))}
          </div>
        </div>

        {!isReceiveMode ? (
          <div className="flex items-baseline gap-2">
            {amountInput}
            <span className="text-sm text-white/50">{cc.sourceUnitLabel}</span>
          </div>
        ) : (
          // Derived side: the source cost the estimate quotes for the pinned
          // receive amount. Tapping it pins the send side again.
          <button onClick={pinSend} className="group flex w-full items-baseline gap-2 text-left">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-3xl font-semibold",
                cc.estimateLoading
                  ? "animate-pulse text-white/30"
                  : requiredSourceHuman
                    ? "text-white"
                    : "text-white/20",
              )}
            >
              {requiredSourceHuman ? `~${requiredSourceHuman}` : cc.amountRaw === "0" ? "0" : "—"}
            </span>
            <Icon
              name="edit"
              className="text-sm text-white/25 transition-colors group-hover:text-white/60"
            />
          </button>
        )}

        <div className="flex items-center justify-between text-xxs text-white/40">
          <span>{sendFiatHint}</span>
          <span className="flex items-center gap-2">
            <span className={cn(cc.exceedsBalance && "text-danger")}>
              Available: {spendableHuman}
            </span>
            {!isReceiveMode && (
              <button
                onClick={() => cc.setAmount(cc.maxAmountInputValue)}
                className="font-semibold text-primary hover:text-primary/80"
              >
                Max
              </button>
            )}
          </span>
        </div>
      </div>

      {/* Direction divider */}
      <div className="flex justify-center -my-1.5">
        <div className="flex size-7 items-center justify-center rounded-full bg-card ring-4 ring-background">
          <Icon name="arrow_downward" className="text-sm text-white/40" />
        </div>
      </div>

      {/* ---- You receive (destination) ---- */}
      <div className="rounded-2xl bg-card/70 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xxs font-semibold uppercase tracking-wider text-white/35">
            {isReceiveMode ? "You receive exactly" : "You receive (est.)"}
          </span>
          <div className="flex gap-1.5">
            {cc.availableTokens.map((t) => (
              <button
                key={t}
                onClick={() => cc.setDestToken(t)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                  cc.destToken === t
                    ? "border-primary/60 bg-primary/10 text-white"
                    : "border-white/8 bg-black/20 text-white/60 hover:text-white",
                )}
              >
                {assetIconUrl(t) && (
                  <img src={assetIconUrl(t)} alt="" className="size-3.5 rounded-full" />
                )}
                {t}
              </button>
            ))}
          </div>
        </div>

        {isReceiveMode ? (
          <div className="flex items-baseline gap-2">
            {amountInput}
            <span className="text-sm text-white/50">{cc.destToken}</span>
          </div>
        ) : (
          // Derived side: the live estimate. Tapping it pins the receive amount
          // (exact-out) where the route supports it.
          <button
            onClick={pinReceive}
            disabled={!cc.receiveModeSupported}
            className="group flex w-full items-baseline gap-2 text-left disabled:cursor-default"
          >
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-3xl font-semibold",
                cc.estimateLoading
                  ? "animate-pulse text-white/30"
                  : estimateOutHuman
                    ? "text-primary"
                    : "text-white/20",
              )}
            >
              {estimateOutHuman ? `~${estimateOutHuman}` : "0.00"}
            </span>
            <span className="text-sm text-white/50">{cc.destToken}</span>
            {cc.receiveModeSupported && (
              <Icon
                name="edit"
                className="text-sm text-white/25 transition-colors group-hover:text-white/60"
              />
            )}
          </button>
        )}

        {/* Destination network — the receive side's home */}
        <div className="flex flex-wrap gap-1.5 border-t border-white/8 pt-3">
          {cc.availableChains.map((c) => (
            <button
              key={c.chain}
              onClick={() => cc.setDestChain(c.chain)}
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                cc.destChain === c.chain
                  ? "border-primary/60 bg-primary/10 text-white"
                  : "border-white/8 bg-black/20 text-white/60 hover:text-white",
              )}
            >
              <img src={chainIconUrl(c.chain)} alt="" className="size-3.5 rounded-full" />
              {c.label}
            </button>
          ))}
        </div>

        {fee && (
          <div className="flex items-start justify-between gap-2 text-xxs">
            <span className="text-white/40">Fee (est.)</span>
            <span className="flex flex-col items-end leading-tight">
              <span className="text-white/60 tabular-nums">{fee.text}</span>
              {fee.note && <span className="text-white/30">{fee.note}</span>}
            </span>
          </div>
        )}
      </div>

      {/* ---- Recipient ---- */}
      {recipientNeedsInput ? (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">
            Recipient address ({cc.family === "evm" ? "EVM" : "Solana"})
          </p>
          <input
            type="text"
            value={cc.recipientAddress}
            onChange={(e) => cc.setRecipientAddress(e.target.value.trim())}
            onBlur={() => {
              if (cc.recipientValid) setEditingRecipient(false);
            }}
            placeholder={cc.family === "evm" ? "0x…" : "Solana address"}
            className={cn(
              "w-full rounded-xl border bg-card/70 px-3 py-2.5 text-sm font-mono text-white placeholder:text-white/20 focus:outline-none",
              cc.recipientAddress && !cc.recipientValid
                ? "border-danger/60"
                : "border-white/8 focus:border-primary/60",
            )}
          />
          {cc.recipientAddress && !cc.recipientValid && (
            <p className="text-xxs text-danger">
              Not a valid {cc.family === "evm" ? "EVM (checksummed)" : "Solana"} address.
            </p>
          )}
        </div>
      ) : (
        // The address was already pasted into the destination field above, so
        // repeat it compactly instead of as a second full-width input.
        <button
          onClick={() => setEditingRecipient(true)}
          className="flex w-full items-center justify-between gap-2 rounded-xl bg-card/70 px-3 py-2.5 transition-colors hover:bg-card"
        >
          <span className="shrink-0 text-xs text-muted-foreground">To</span>
          <span className="min-w-0 truncate font-mono text-xs text-white/80">
            {truncateAddress(cc.recipientAddress)}
          </span>
          <Icon name="edit" className="shrink-0 text-sm text-white/40" />
        </button>
      )}

      {/* Warnings */}
      {!cc.isSparkConnected && (
        <p className="text-xs text-warning">Spark wallet must be connected to withdraw.</p>
      )}
      {cc.exceedsBalance && (
        <p className="text-xs text-danger">
          Amount exceeds your available {SOURCE_LABEL[cc.sourceKey]} balance.
        </p>
      )}
      {cc.error && <p className="text-xs text-danger">{cc.error}</p>}

      {/* Submit */}
      <button
        onClick={cc.beginReview}
        disabled={!cc.canSubmit}
        className={cn(
          "w-full py-3.5 rounded-xl font-semibold text-sm transition-all active:scale-[0.98]",
          cc.canSubmit
            ? "bg-primary text-background hover:bg-primary/90"
            : "bg-white/5 text-white/30 cursor-not-allowed",
        )}
      >
        {cc.hasPendingSubmit
          ? "Retry submit (funds already sent)"
          : cc.exceedsBalance
            ? "Insufficient balance"
            : `Review ${cc.destToken} withdrawal to ${chainLabel(cc.destChain)}`}
      </button>
    </div>
  );
}
