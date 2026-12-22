/**
 * Discoverable Arkade ↔ Lightning entry point for Send and Receive when the
 * active layer is Arkade: amount entry, the solver card's indicative quote
 * (reusing the ark-quote review card), and a friendly paused state when the
 * maker is halted (card 404 / `pricing_unavailable`) instead of raw errors.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, InfoPanel, Input, Label } from "kaleido-ui";

import {
  getArkadeIntentsCard,
  type ArkadeIntentsCardState,
} from "@/lib/runtime/background-api-protocol";
import { corridorRangeMessage, indicativeCorridorQuote } from "@/lib/intents/indicative-quote";
import {
  IntentsDirectionToggle,
  IntentsQuoteCard,
  type IntentsDirection,
} from "./IntentsQuoteCard";
import { formatSats } from "@/lib/intents/format-sats";
import { useArkadeSpendableSats } from "@/hooks/use-arkade-spendable-sats";

export function ArkadeIntentsCorridorPanel({
  initialDirection,
  lockDirection = false,
  balanceSats,
  onReceive,
  onSend,
  initialCard,
}: {
  initialDirection: IntentsDirection;
  /** Hide the direction toggle: the screen already fixed the direction. */
  lockDirection?: boolean;
  /**
   * Spendable Arkade balance, shown next to the minimum. When omitted the
   * panel reads the shared Arkade balance query (same source as Send).
   */
  balanceSats?: number;
  /** LN → Arkade: continue to an invoice for this amount. */
  onReceive?: (amountSats: number) => void;
  /** Arkade → LN: continue to paying an invoice (e.g. focus Send). */
  onSend?: (amountSats: number) => void;
  /** Preloaded card (screenshots/tests); otherwise fetched on mount. */
  initialCard?: ArkadeIntentsCardState;
}) {
  const { t } = useTranslation();
  const [card, setCard] = useState<ArkadeIntentsCardState | null>(initialCard ?? null);
  const [loading, setLoading] = useState(!initialCard);
  const [direction, setDirection] = useState<IntentsDirection>(initialDirection);
  const [amount, setAmount] = useState("");
  const sharedBalanceSats = useArkadeSpendableSats(balanceSats === undefined);
  const arkadeBalanceSats = balanceSats ?? sharedBalanceSats;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setCard(await getArkadeIntentsCard());
    } catch {
      setCard({ status: "unknown" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!initialCard) void load();
  }, [initialCard, load]);

  if (!card && loading) {
    return (
      <div
        className="rounded-2xl bg-card/70 p-4 text-xs text-muted-foreground"
        data-testid="intents-corridor-loading"
      >
        {t("arkadeLive.checkingSolver")}
      </div>
    );
  }
  if (!card || card.status === "none") return null;

  const header = (
    <div className="flex items-center justify-between gap-2">
      <p className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">
        {t("arkadeLive.corridorTitle")}
      </p>
      <Icon name="swap_horiz" size="sm" className="text-muted-foreground" />
    </div>
  );

  if (card.status === "paused" || card.status === "unreachable") {
    return (
      <div className="space-y-3 rounded-2xl bg-card/70 p-4" data-testid="intents-corridor-paused">
        {header}
        <InfoPanel
          tone="warning"
          title={
            card.status === "paused"
              ? t("arkadeLive.solverPaused")
              : t("arkadeLive.solverUnreachable")
          }
        >
          {card.status === "paused"
            ? t("arkadeLive.solverPausedDetail")
            : t("arkadeLive.solverUnreachableDetail")}
        </InfoPanel>
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          disabled={loading}
          onClick={() => void load()}
        >
          <Icon name="refresh" size="sm" />
          {t("paymentsUx.retry")}
        </Button>
      </div>
    );
  }

  const amountSats = Math.trunc(Number(amount) || 0);
  const amountField = (
    <div className="space-y-1.5">
      <Label htmlFor="intents-corridor-amount">
        {direction === "ark_to_ln" ? t("arkadeLive.amountToPay") : t("arkadeLive.amountToReceive")}
      </Label>
      <Input
        id="intents-corridor-amount"
        inputMode="numeric"
        value={amount}
        placeholder={formatSats(10_000)}
        onChange={(event) => setAmount(event.target.value.replace(/[^0-9]/g, ""))}
        data-testid="intents-corridor-amount"
      />
    </div>
  );

  if (card.status === "unknown") {
    // No card to price against (e.g. a solver reached over Nostr): the amount
    // is still needed, and the invoice request itself returns the binding quote.
    return (
      <div className="space-y-3 rounded-2xl bg-card/70 p-4" data-testid="intents-corridor-unknown">
        {header}
        {!lockDirection && <IntentsDirectionToggle value={direction} onChange={setDirection} />}
        {amountField}
        <p className="text-xxs text-muted-foreground">{t("arkadeLive.corridorQuotedOnInvoice")}</p>
        {direction === "ln_to_ark" && onReceive && (
          <Button
            className="w-full"
            disabled={amountSats <= 0}
            onClick={() => onReceive(amountSats)}
            data-testid="intents-corridor-receive"
          >
            <Icon name="bolt" size="sm" />
            {t("arkadeLive.createInvoiceFor", { amount: formatSats(amountSats) })}
          </Button>
        )}
      </div>
    );
  }

  const quote = indicativeCorridorQuote(direction, amountSats, card);
  const outOfRange = quote.ok
    ? null
    : corridorRangeMessage(quote, t as (k: string, o?: Record<string, unknown>) => string);

  return (
    <div className="space-y-3 rounded-2xl bg-card/70 p-4" data-testid="intents-corridor-panel">
      {header}
      {!lockDirection && <IntentsDirectionToggle value={direction} onChange={setDirection} />}
      {amountField}

      {quote.ok ? (
        <>
          <IntentsQuoteCard
            quote={{
              direction,
              amountSats: quote.amountSats,
              minAmountSats: quote.minSats,
              balanceSats: arkadeBalanceSats,
              feeSats: quote.feeSats,
              feeBps: card.feeBps,
              netSats: quote.netSats,
              solverName: "KaleidoSwap",
              canPay: false,
            }}
          />
          <p className="text-xs font-semibold" data-testid="intents-corridor-legs">
            {direction === "ln_to_ark"
              ? t("arkadeLive.payViaLnReceiveOnArk", {
                  pay: formatSats(quote.amountSats),
                  receive: formatSats(quote.netSats),
                })
              : t("arkadeLive.payFromArkReceiveOnLn", {
                  pay: formatSats(quote.amountSats),
                  receive: formatSats(quote.netSats),
                })}
          </p>
          <p className="text-xxs text-muted-foreground">{t("arkadeLive.indicativeNote")}</p>
          {direction === "ln_to_ark" && onReceive && (
            <Button
              className="w-full"
              onClick={() => onReceive(quote.netSats)}
              data-testid="intents-corridor-receive"
            >
              <Icon name="bolt" size="sm" />
              {t("arkadeLive.createInvoiceFor", { amount: formatSats(quote.netSats) })}
            </Button>
          )}
          {direction === "ark_to_ln" &&
            (onSend ? (
              <Button
                className="w-full"
                onClick={() => onSend(quote.netSats)}
                data-testid="intents-corridor-send"
              >
                <Icon name="arrow_outward" size="sm" />
                {t("arkadeLive.payInvoiceFor", { amount: formatSats(quote.netSats) })}
              </Button>
            ) : (
              <p className="text-xxs text-primary">
                {t("arkadeLive.pasteInvoiceHint", { amount: formatSats(quote.netSats) })}
              </p>
            ))}
        </>
      ) : (
        <>
          {outOfRange && (
            <p
              className="text-xs font-semibold text-warning"
              role="alert"
              data-testid="intents-corridor-out-of-range"
            >
              {outOfRange}
            </p>
          )}
          <p className="text-xxs text-muted-foreground" data-testid="intents-corridor-limits">
            {quote.reason === "direction_unavailable"
              ? t("arkadeLive.directionUnavailable")
              : t("arkadeLive.corridorLimits", {
                  min: formatSats(quote.minSats ?? 0),
                  max: formatSats(quote.maxSats ?? 0),
                  fee: (card.feeBps / 100).toFixed(card.feeBps % 100 === 0 ? 0 : 2),
                })}
          </p>
          {outOfRange && (direction === "ln_to_ark" ? onReceive : onSend) && (
            <Button
              className="w-full"
              disabled
              data-testid={
                direction === "ln_to_ark" ? "intents-corridor-receive" : "intents-corridor-send"
              }
            >
              {outOfRange}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
