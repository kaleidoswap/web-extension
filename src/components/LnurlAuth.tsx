import { useState, useEffect } from "react";
import { Spinner } from "@/components/shared/spinner";
import { Icon, Button, PageHeader } from "kaleido-ui";
import { useWalletStore } from "@/store/wallet-store";
import {
  resolveLnurlAuthMeta,
  performUiLnurlAuth,
  type LnurlAuthResolveResult,
} from "@/lib/runtime/background-api-protocol";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";

type Phase = "loading" | "confirm" | "signing" | "success" | "error";

export function LnurlAuth() {
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const goBack = useWalletStore((s) => s.goBack);
  const setPendingLnurlIntent = useWalletStore((s) => s.setPendingLnurlIntent);

  const [phase, setPhase] = useState<Phase>("loading");
  const [meta, setMeta] = useState<LnurlAuthResolveResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Chrome's site-access prompt can open behind the wallet: show the wait.
  const [busy, setBusy] = useState(false);

  // Capture the LNURL ONCE at mount. It must not be re-derived from the live
  // store, because handleConfirm clears `pendingLnurlIntent` on success — which
  // would flip this to null, re-run the resolve effect, and overwrite the
  // success screen with a spurious "No LNURL-auth data found" error.
  const [lnurl] = useState(() => {
    const intent = useWalletStore.getState().pendingLnurlIntent;
    return intent?.type === "auth" ? intent.lnurl : null;
  });

  useEffect(() => {
    if (!lnurl) {
      setError("No LNURL-auth data found.");
      setPhase("error");
      return;
    }
    resolveLnurlAuthMeta(lnurl)
      .then((result) => {
        setMeta(result);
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

  async function handleConfirm() {
    if (!lnurl || busy) return;
    setBusy(true);
    try {
      // Grant host access for this specific service (scoped, not all-sites) so
      // the background callback can reach it. First await → keeps the click
      // gesture for chrome.permissions.request; no prompt if already granted;
      // throws if the user denies.
      if (meta?.domain) {
        await ensureOriginsPermission([`https://${meta.domain}`]);
      }
      setPhase("signing");
      await performUiLnurlAuth(lnurl);
      setPendingLnurlIntent(null);
      setPhase("success");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <PageHeader title="LNURL Login" onBack={handleCancel} backLabel="Back" />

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
              <Icon name="key" className="text-primary text-icon-3xl" />
            </div>
            <div className="text-center space-y-1">
              <h2 className="font-bold text-lg text-white">{meta.domain}</h2>
              <p className="text-sm text-muted-foreground">
                wants to verify you control this wallet
              </p>
            </div>
            <div className="w-full rounded-xl bg-white/[0.04]">
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-xs text-muted-foreground">Domain</span>
                <span className="text-xs font-mono text-white">{meta.domain}</span>
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-xs text-muted-foreground">Challenge</span>
                <span className="text-xs font-mono text-white/60">{meta.k1.slice(0, 16)}…</span>
              </div>
            </div>
            <div className="w-full rounded-xl bg-warning/8 p-3 flex items-start gap-2">
              <Icon name="info" className="text-warning text-icon-sm flex-shrink-0 mt-0.5" />
              <p className="text-xs text-warning/80 leading-relaxed">
                Proves you control this wallet. No funds will move. A unique per-domain key is used
                — your identity is not linkable across services.
              </p>
            </div>
            <div className="w-full flex gap-3">
              <Button variant="outline" className="flex-1" onClick={handleCancel}>
                Cancel
              </Button>
              <Button className="flex-1" onClick={handleConfirm} disabled={busy}>
                {busy && <Spinner size="sm" tone="current" />}
                Authenticate
              </Button>
            </div>
          </>
        )}

        {phase === "signing" && (
          <>
            <Spinner size="xl" />
            <p className="text-muted-foreground text-sm">Signing…</p>
          </>
        )}

        {phase === "success" && (
          <>
            <div className="size-16 rounded-full bg-primary/10 flex items-center justify-center">
              <Icon name="check_circle" className="text-primary text-icon-5xl" />
            </div>
            <div className="text-center space-y-1">
              <h2 className="font-bold text-lg text-primary">Authenticated</h2>
              <p className="text-sm text-muted-foreground">
                You are now logged in to {meta?.domain ?? "the service"}.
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
              <h2 className="font-bold text-lg text-danger">Authentication failed</h2>
              <p className="text-sm text-muted-foreground break-all">{error}</p>
            </div>
            <div className="w-full flex gap-3">
              <Button variant="outline" className="flex-1" onClick={handleCancel}>
                Close
              </Button>
              {lnurl && phase === "error" && (
                <Button
                  className="flex-1"
                  onClick={() => {
                    setError(null);
                    setPhase("loading");
                    resolveLnurlAuthMeta(lnurl)
                      .then((r) => {
                        setMeta(r);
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
