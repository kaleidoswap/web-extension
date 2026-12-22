import { useState, useEffect } from "react";
import { Spinner } from "@/components/shared/spinner";
import { Icon, Button, PageHeader } from "kaleido-ui";
import { useWalletStore } from "@/store/wallet-store";
import {
  resolveLnurlWithdrawMeta,
  performUiLnurlWithdraw,
  type LnurlWithdrawResolveResult,
} from "@/lib/runtime/background-api-protocol";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";

type Phase = "loading" | "confirm" | "claiming" | "success" | "error";

function formatSats(sats: number): string {
  if (sats >= 100_000_000) return `${(sats / 100_000_000).toFixed(8)} BTC`;
  return `${sats.toLocaleString()} sats`;
}

export function LnurlWithdraw() {
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const goBack = useWalletStore((s) => s.goBack);
  const setPendingLnurlIntent = useWalletStore((s) => s.setPendingLnurlIntent);

  const [phase, setPhase] = useState<Phase>("loading");
  const [meta, setMeta] = useState<LnurlWithdrawResolveResult | null>(null);
  const [amountSats, setAmountSats] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [receivedSats, setReceivedSats] = useState<number>(0);
  // Chrome's site-access prompt can open behind the wallet; until it is
  // answered the screen must show it is waiting and refuse a second claim.
  const [busy, setBusy] = useState(false);

  // Capture ONCE at mount — handleClaim clears `pendingLnurlIntent` on success,
  // and re-deriving from the live store would flip this to null and overwrite
  // the success screen with a spurious "No LNURL-withdraw data found" error.
  const [lnurl] = useState(() => {
    const intent = useWalletStore.getState().pendingLnurlIntent;
    return intent?.type === "withdraw" ? intent.lnurl : null;
  });

  useEffect(() => {
    if (!lnurl) {
      setError("No LNURL-withdraw data found.");
      setPhase("error");
      return;
    }
    resolveLnurlWithdrawMeta(lnurl)
      .then((result) => {
        setMeta(result);
        setAmountSats(result.maxWithdrawableSats);
        setPhase("confirm");
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setPhase("error");
      });
  }, [lnurl]);

  function handleCancel() {
    setPendingLnurlIntent(null);
    goBack("dashboard");
  }

  async function handleClaim() {
    if (!lnurl || !meta || busy) return;
    setBusy(true);
    try {
      // Scoped host grant for this service (first await → keeps the gesture;
      // no prompt if already granted; throws if denied).
      if (meta.domain) {
        await ensureOriginsPermission([`https://${meta.domain}`]);
      }
      setPhase("claiming");
      const result = await performUiLnurlWithdraw(lnurl, amountSats);
      setReceivedSats(result.amountSats);
      setPendingLnurlIntent(null);
      setPhase("success");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("error");
    } finally {
      setBusy(false);
    }
  }

  const isValidAmount =
    meta && amountSats >= meta.minWithdrawableSats && amountSats <= meta.maxWithdrawableSats;

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <PageHeader title="LNURL Withdraw" onBack={handleCancel} backLabel="Back" />

      <main className="flex-1 flex flex-col items-center justify-center px-6 gap-6">
        {phase === "loading" && (
          <>
            <Spinner size="xl" />
            <p className="text-muted-foreground text-sm">Resolving LNURL…</p>
          </>
        )}

        {phase === "confirm" && meta && (
          <>
            <div className="size-16 rounded-2xl bg-primary/10 flex items-center justify-center">
              <Icon name="download" className="text-primary text-icon-3xl" />
            </div>
            <div className="text-center space-y-1">
              <h2 className="font-bold text-lg text-white">{meta.domain}</h2>
              <p className="text-sm text-muted-foreground">wants to send you Bitcoin</p>
            </div>

            {/* Amount input */}
            <div className="w-full space-y-2">
              <label
                htmlFor="lnurl-withdraw-amount"
                className="text-xxs font-semibold uppercase tracking-widest text-white/35 px-0.5"
              >
                Amount to withdraw
              </label>
              <div className="relative">
                <input
                  id="lnurl-withdraw-amount"
                  type="number"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && isValidAmount) void handleClaim();
                  }}
                  min={meta.minWithdrawableSats}
                  max={meta.maxWithdrawableSats}
                  value={amountSats}
                  onChange={(e) => setAmountSats(Number(e.target.value))}
                  className="w-full bg-white/[0.04] border border-border rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-primary/25 pr-16"
                />
                <span className="absolute right-4 top-1/2 -translate-y-1/2 text-xxs text-muted-foreground">
                  sats
                </span>
              </div>
              <p className="text-xxs text-muted-foreground px-0.5">
                Range: {formatSats(meta.minWithdrawableSats)} –{" "}
                {formatSats(meta.maxWithdrawableSats)}
              </p>
            </div>

            <div className="w-full rounded-xl bg-white/[0.04]">
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-xs text-muted-foreground">From</span>
                <span className="text-xs font-mono text-white">{meta.domain}</span>
              </div>
              {meta.description && (
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-xs text-muted-foreground">Description</span>
                  <span className="text-xs text-white/70 text-right max-w-[60%] truncate">
                    {meta.description}
                  </span>
                </div>
              )}
            </div>

            <div className="w-full flex gap-3">
              <Button variant="outline" className="flex-1" onClick={handleCancel}>
                Cancel
              </Button>
              <Button className="flex-1" onClick={handleClaim} disabled={!isValidAmount || busy}>
                {busy && <Spinner size="sm" tone="current" />}
                Claim {isValidAmount ? formatSats(amountSats) : ""}
              </Button>
            </div>
          </>
        )}

        {phase === "claiming" && (
          <>
            <Spinner size="xl" />
            <p className="text-muted-foreground text-sm">Creating invoice…</p>
          </>
        )}

        {phase === "success" && (
          <>
            <div className="size-16 rounded-full bg-primary/10 flex items-center justify-center">
              <Icon name="check_circle" className="text-primary text-icon-5xl" />
            </div>
            <div className="text-center space-y-1">
              <h2 className="font-bold text-lg text-primary">Withdrawal requested</h2>
              <p className="text-sm text-muted-foreground">
                {formatSats(receivedSats)} incoming — the service will push the payment shortly.
              </p>
            </div>
            <Button className="w-full" onClick={() => setCurrentView("dashboard")}>
              Done
            </Button>
          </>
        )}

        {phase === "error" && (
          <>
            <div className="size-16 rounded-full bg-danger/10 flex items-center justify-center">
              <Icon name="error" className="text-danger text-icon-5xl" />
            </div>
            <div className="text-center space-y-1">
              <h2 className="font-bold text-lg text-danger">Withdrawal failed</h2>
              <p className="text-sm text-muted-foreground break-all">{error}</p>
            </div>
            <div className="w-full flex gap-3">
              <Button variant="outline" className="flex-1" onClick={handleCancel}>
                Close
              </Button>
              {lnurl && (
                <Button
                  className="flex-1"
                  onClick={() => {
                    setError(null);
                    setPhase("loading");
                    resolveLnurlWithdrawMeta(lnurl)
                      .then((r) => {
                        setMeta(r);
                        setAmountSats(r.maxWithdrawableSats);
                        setPhase("confirm");
                      })
                      .catch((e) => {
                        setError(e instanceof Error ? e.message : String(e));
                        setPhase("error");
                      });
                  }}
                >
                  Retry
                </Button>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
