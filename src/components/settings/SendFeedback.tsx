import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, PageHeader, ScrollArea, Switch, useToast } from "kaleido-ui";
import { useWalletStore } from "@/store/wallet-store";
import {
  buildDiagnosticsBlob,
  buildDiagnosticsBlobAsync,
  DIAGNOSTIC_ACCOUNT_OPTIONS,
  diagnosticAccountLabel,
  downloadDiagnostics,
  generateReportId,
  getVersionLabel,
  withDiagnosticsClient,
  type DiagnosticAccountId,
  type DiagnosticsContext,
} from "@/lib/diagnostics";
import {
  loadCrashReportingPref,
  setCrashReportingEnabled,
  watchCrashReportingPref,
  type CrashReportingPref,
} from "@/lib/crash-reporter";
import { getActiveTransport, submitFeedback } from "@/lib/feedback-transport";
import { DEFAULT_PROTOCOL_STATUSES } from "@/lib/wallet/state";

export function SendFeedback() {
  const { t } = useTranslation();
  const goBack = useWalletStore((s) => s.goBack);
  const protocols = useWalletStore((s) => s.protocols);
  const accountNetworks = useWalletStore((s) => s.accountNetworks);
  const walletStatus = useWalletStore((s) => s.walletStatus);
  const { toast } = useToast();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  // Empty means "All / General"; several areas can be picked for one report.
  const [selectedAccounts, setSelectedAccounts] = useState<DiagnosticAccountId[]>([]);
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // One id per visit to this screen: the preview, the attached copy and the
  // downloaded file all carry the same one, which is what makes a support
  // thread traceable to a single export.
  const [reportId] = useState(() => generateReportId());
  const [crashPref, setCrashPref] = useState<CrashReportingPref | null>(null);
  const [savingPref, setSavingPref] = useState(false);
  useEffect(() => watchCrashReportingPref(setCrashPref), []);

  async function toggleCrashReporting(enabled: boolean) {
    setSavingPref(true);
    try {
      setCrashPref(await setCrashReportingEnabled(enabled));
    } catch {
      toast({ title: t("intentsRefund.saveFailed") });
    } finally {
      setSavingPref(false);
    }
  }

  const transport = getActiveTransport();

  const ctx: DiagnosticsContext = useMemo(
    () => ({
      // getVersionLabel() rather than getExtensionVersion(): the build sha is
      // what tells us WHICH 0.2.0 a reporter is on.
      version: getVersionLabel(),
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "unknown",
      walletStatus: walletStatus ?? "unknown",
      // Forward the whole map instead of hand-listing keys, so every account's
      // connection state reaches the report.
      protocols: { ...DEFAULT_PROTOCOL_STATUSES, ...(protocols ?? {}) },
      ...(accountNetworks
        ? {
            accountNetworks: Object.fromEntries(
              Object.entries(accountNetworks).map(([k, v]) => [k, v.network]),
            ),
          }
        : {}),
      ...(selectedAccounts.length > 0 ? { selectedAccounts } : {}),
      reportId,
    }),
    [protocols, accountNetworks, walletStatus, selectedAccounts, reportId],
  );

  const [baseDiagnostics, setDiagnosticsBlob] = useState(() => buildDiagnosticsBlob(ctx));
  const clientId = crashPref?.enabled ? crashPref.clientId : undefined;
  const diagnosticsBlob = withDiagnosticsClient(baseDiagnostics, clientId);

  useEffect(() => {
    let cancelled = false;
    setDiagnosticsBlob(buildDiagnosticsBlob(ctx));
    void buildDiagnosticsBlobAsync(ctx).then((blob) => {
      if (!cancelled) setDiagnosticsBlob(blob);
    });
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  const canSubmit = email.trim().length > 0 && message.trim().length > 0 && !submitting;

  const handleDownloadDiagnostics = () => {
    // Name the file after the report id so a user who sends both the message
    // and the file does not leave support guessing which pairs with which.
    downloadDiagnostics(diagnosticsBlob, `kaleidoswap-diagnostics-${reportId}.txt`);
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    // Another wallet view can turn reporting off between preview and send.
    // Only keep an identifier the user previewed and still has enabled.
    const pref = includeDiagnostics && clientId ? await loadCrashReportingPref() : null;
    const selectedLabel =
      selectedAccounts.length > 0
        ? selectedAccounts.map(diagnosticAccountLabel).join(", ")
        : undefined;
    const result = await submitFeedback({
      name: name.trim() || "Anonymous",
      email: email.trim(),
      message: message.trim(),
      ...(selectedLabel
        ? { subject: `[${selectedLabel}] KaleidoSwap feedback from ${name.trim() || email.trim()}` }
        : {}),
      diagnostics: includeDiagnostics
        ? withDiagnosticsClient(
            baseDiagnostics,
            pref?.enabled && pref.clientId === clientId ? clientId : undefined,
          )
        : undefined,
    });
    setSubmitting(false);

    if (result.ok) {
      toast({
        title: t(transport === "web3forms" ? "feedback.sentTitle" : "feedback.mailOpenedTitle"),
        description: t(
          transport === "web3forms" ? "feedback.sentDescription" : "feedback.mailOpenedDescription",
        ),
      });
      if (transport === "web3forms") {
        setMessage("");
      }
    } else {
      toast({
        title: t("feedback.errorTitle"),
        description: t("feedback.errorDescription"),
        variant: "destructive",
      });
    }
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title={t("feedback.title")} onBack={() => goBack("settings")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          <div className="space-y-3">
            <label className="block">
              <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                {t("feedback.nameLabel")}
              </span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("feedback.namePlaceholder")}
                className="mt-2 w-full rounded-xl bg-card p-4 text-body text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/25"
              />
            </label>

            <label className="block">
              <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                {t("feedback.emailLabel")}
              </span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t("feedback.emailPlaceholder")}
                required
                className="mt-2 w-full rounded-xl bg-card p-4 text-body text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/25"
              />
            </label>

            <label className="block">
              <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                {t("feedback.messageLabel")}
              </span>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={5}
                placeholder={t("feedback.messagePlaceholder")}
                className="mt-2 w-full rounded-xl bg-card p-4 text-body text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/25"
              />
            </label>
            <div className="space-y-2 pt-1">
              <span className="block text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                Account / Network
              </span>
              <div
                className="flex flex-wrap gap-2"
                role="group"
                aria-label="Accounts or networks with the issue"
                data-testid="feedback-account-selector"
              >
                {DIAGNOSTIC_ACCOUNT_OPTIONS.map((option) => {
                  const active =
                    option.id === "all"
                      ? selectedAccounts.length === 0
                      : selectedAccounts.includes(option.id);
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setSelectedAccounts((current) =>
                          option.id === "all"
                            ? []
                            : current.includes(option.id)
                              ? current.filter((id) => id !== option.id)
                              : [...current, option.id],
                        )
                      }
                      className={
                        active
                          ? "rounded-xl border border-primary/50 bg-primary/15 px-3 py-1.5 text-xs font-semibold text-primary transition-colors"
                          : "rounded-xl border border-white/[0.08] bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
                      }
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="rounded-2xl bg-card p-5 space-y-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-body font-bold tracking-wide text-foreground">
                  {t("feedback.diagnosticsTitle")}
                </span>
                <span className="mt-0.5 text-sm font-medium text-muted-foreground">
                  {t("feedback.diagnosticsDescription")}
                </span>
              </div>
              <input
                type="checkbox"
                checked={includeDiagnostics}
                onChange={(e) => setIncludeDiagnostics(e.target.checked)}
                className="size-5 shrink-0 accent-primary"
              />
            </label>
            <div className="space-y-1.5 rounded-xl bg-black/20 px-3.5 py-2.5 text-xs text-muted-foreground">
              <p>
                <span className="font-semibold text-foreground">Included:</span> Version, account
                networks &amp; connection status, recent errors/warnings, and redacted logs for the
                selected account.
              </p>
              <p>
                <span className="font-semibold text-foreground">Never included:</span> Recovery
                phrase, private keys, passwords, balances, or addresses.
              </p>
            </div>
          </div>

          {includeDiagnostics && (
            <div className="rounded-2xl bg-card overflow-hidden">
              <button
                onClick={() => setShowPreview((v) => !v)}
                className="flex w-full items-center justify-between p-4 text-left hover:bg-muted/30 transition-colors"
              >
                <span className="text-sm font-medium text-foreground">
                  {t(showPreview ? "feedback.previewHide" : "feedback.previewShow")}
                </span>
                <Icon
                  name={showPreview ? "expand_less" : "expand_more"}
                  className="text-icon-lg text-muted-foreground"
                />
              </button>
              {showPreview && (
                <pre className="max-h-72 overflow-auto px-4 pb-4 text-xs leading-snug text-muted-foreground whitespace-pre-wrap break-all">
                  {diagnosticsBlob}
                </pre>
              )}
            </div>
          )}

          <Button
            variant="outline"
            size="lg"
            onClick={handleDownloadDiagnostics}
            className="flex w-full items-center justify-center gap-2"
          >
            <Icon name="download" className="text-icon-lg" />
            {t("feedback.download")}
          </Button>

          <Button
            variant="cta"
            size="lg"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="flex w-full items-center justify-center gap-2"
          >
            <Icon name={submitting ? "hourglass_top" : "ios_share"} className="text-icon-lg" />
            {submitting
              ? t("feedback.submitting")
              : t(transport === "web3forms" ? "feedback.submit" : "feedback.submitMailto")}
          </Button>

          <p className="text-xs text-muted-foreground text-center px-2">
            {t(transport === "web3forms" ? "feedback.privacyWeb3forms" : "feedback.privacyMailto")}
          </p>

          <div className="flex items-center justify-between gap-3 rounded-2xl bg-card p-5">
            <div>
              <label htmlFor="crash-reporting" className="text-body font-bold text-foreground">
                {t("preferences.crash.title")}
              </label>
              <p id="crash-reporting-description" className="mt-0.5 text-sm text-muted-foreground">
                {t("preferences.crash.description")}
              </p>
            </div>
            <Switch
              id="crash-reporting"
              aria-label={t("preferences.crash.toggleLabel")}
              aria-describedby="crash-reporting-description"
              checked={crashPref?.enabled === true}
              disabled={!crashPref || savingPref}
              onCheckedChange={toggleCrashReporting}
            />
          </div>
        </main>
      </ScrollArea>
    </div>
  );
}
