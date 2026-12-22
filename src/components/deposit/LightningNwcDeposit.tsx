import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { useRef, useState } from "react";
import { Button, Icon, QrCode } from "kaleido-ui";

import { useBoundedPolling } from "@/hooks/use-bounded-polling";
import { useBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { parseLightningNwcSats } from "@/lib/transfers/lightning-nwc";

interface LightningNwcDepositProps {
  balanceSats?: string;
  onSettled?: () => void;
}

export function LightningNwcDeposit({ balanceSats, onSettled }: LightningNwcDepositProps) {
  const [amount, setAmount] = useState("");
  const [invoice, setInvoice] = useState<backgroundApi.LightningNwcCreatedInvoiceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [verificationTimedOut, setVerificationTimedOut] = useState(false);
  const creatingRef = useRef(false);
  const { format: formatBtcAmount } = useBitcoinFormat();
  const translateError = useTranslateCaughtError();

  const formattedBalance =
    balanceSats !== undefined && /^\d+$/.test(balanceSats)
      ? formatBtcAmount(BigInt(balanceSats))
      : balanceSats !== undefined
        ? `${balanceSats} sats`
        : undefined;
  const shouldPollInvoice =
    invoice !== null &&
    !verificationTimedOut &&
    (invoice.status === "unpaid" || invoice.status === "unknown");

  useBoundedPolling({
    enabled: shouldPollInvoice,
    scopeKey: invoice?.paymentHash,
    intervalMs: 3_000,
    maxAttempts: 100,
    onTimeout: () => setVerificationTimedOut(true),
    task: async (signal) => {
      if (!invoice) return "stop";
      try {
        const next = await backgroundApi.lightningNwcLookupInvoice(invoice.paymentHash);
        if (signal.aborted) return "stop";
        setInvoice((current) => (current ? { ...current, ...next } : current));
        if (next.status === "paid") {
          onSettled?.();
          return "stop";
        }
        if (next.status !== "unpaid" && next.status !== "unknown") return "stop";
      } catch {
        // A transient status read never changes an unpaid invoice into success.
      }
      return "continue";
    },
  });

  const createInvoice = async () => {
    if (creatingRef.current) return;
    let amountSats: number;
    try {
      amountSats = parseLightningNwcSats(amount);
    } catch (caught) {
      setError(translateError(caught, "Enter a valid amount"));
      return;
    }

    creatingRef.current = true;
    setCreating(true);
    setError(null);
    setCopied(false);
    try {
      const created = await backgroundApi.lightningNwcCreateInvoice({
        amountSats,
        description: "KaleidoSwap deposit",
        expirySeconds: 3_600,
        requestId: crypto.randomUUID(),
      });
      setInvoice(created);
      setVerificationTimedOut(false);
    } catch (caught) {
      setError(translateError(caught, "Could not create Lightning invoice"));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  if (invoice) {
    const paid = invoice.status === "paid";
    const terminalFailure =
      invoice.status === "expired" ||
      invoice.status === "cancelled" ||
      invoice.status === "not-found";
    return (
      <section className="mx-auto flex w-full max-w-sm flex-col items-center gap-4 py-2">
        <div className="relative rounded-2xl bg-white p-3">
          <QrCode value={invoice.bolt11} size={188} logoSrc={qrNetworkLogo("lightning")} />
          {paid && (
            <div className="absolute inset-0 flex items-center justify-center rounded-2xl bg-background/85">
              <Icon name="check_circle" className="text-icon-4xl text-success" />
            </div>
          )}
        </div>
        <div className="w-full rounded-2xl bg-card p-4 text-center">
          <p className="text-xs font-bold uppercase tracking-wider text-primary">Lightning</p>
          <p className="mt-1 text-lg font-black text-white">{invoice.amountSats ?? amount} sats</p>
          <p
            className={`mt-1 text-xs ${
              paid || verificationTimedOut
                ? paid
                  ? "text-success"
                  : "text-warning"
                : terminalFailure
                  ? "text-danger"
                  : "text-muted-foreground"
            }`}
          >
            {paid
              ? "Deposit received"
              : verificationTimedOut
                ? "Payment not verified"
                : terminalFailure
                  ? invoice.status === "not-found"
                    ? "Invoice not found"
                    : invoice.status === "cancelled"
                      ? "Invoice cancelled"
                      : "Invoice expired"
                  : "Waiting for payment"}
          </p>
          {verificationTimedOut && (
            <p className="mt-2 text-xs leading-relaxed text-warning">
              This invoice may still settle. Check Activity before creating or paying another
              invoice.
            </p>
          )}
        </div>
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          onClick={() => {
            void navigator.clipboard.writeText(invoice.bolt11).then(() => setCopied(true));
          }}
        >
          <Icon name={copied ? "check" : "content_copy"} />
          {copied ? "Copied" : "Copy BOLT11 invoice"}
        </Button>
        {!paid && (
          <button
            type="button"
            className="text-xs font-semibold text-muted-foreground hover:text-white"
            onClick={() => {
              setInvoice(null);
              setError(null);
              setVerificationTimedOut(false);
            }}
          >
            Create another invoice
          </button>
        )}
      </section>
    );
  }

  return (
    <section
      data-testid="lightning-nwc-deposit-form"
      className="mx-auto w-full max-w-sm space-y-4 rounded-2xl bg-card p-5"
    >
      <div>
        <p className="text-xs font-bold uppercase tracking-wider text-primary">Lightning</p>
        {formattedBalance !== undefined && (
          <p className="mt-2 font-mono text-xs text-white/70">Balance: {formattedBalance}</p>
        )}
      </div>
      <label className="block space-y-1.5">
        <span className="text-xxs font-bold uppercase tracking-widest text-white/40">
          Amount (whole sats)
        </span>
        <input
          type="text"
          inputMode="numeric"
          value={amount}
          onChange={(event) => {
            setAmount(event.target.value);
            setError(null);
          }}
          placeholder="1000"
          className="lightning-nwc-amount-input w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 font-mono text-sm text-white outline-none focus:border-primary/40"
        />
      </label>
      {error && <p className="rounded-lg bg-danger/10 p-2 text-xs text-danger">{error}</p>}
      <Button
        type="button"
        variant="cta"
        className="w-full"
        disabled={creating || amount.length === 0}
        onClick={() => void createInvoice()}
      >
        {creating ? "Creating invoice…" : "Create Lightning invoice"}
      </Button>
    </section>
  );
}
