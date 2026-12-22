import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Label, PageHeader, QrCode, ScrollArea } from "kaleido-ui";
import {
  disconnectPhoneCompanion,
  getPhoneCompanion,
  getPhonePayment,
  payPhoneInvoice,
  startPhonePairing,
} from "@/lib/runtime/phone-companion";
import { confirmAction } from "@/lib/confirm-action";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { useWalletStore } from "@/store/wallet-store";

import { i18n as appI18n } from "@/i18n";
import { phoneWalletScreenEn } from "@/i18n/locales/phone-wallet-en";

appI18n.addResourceBundle("en", "translation", { phoneWallet: phoneWalletScreenEn }, true, true);

type Connection = Awaited<ReturnType<typeof getPhoneCompanion>>;
type Payment = Awaited<ReturnType<typeof getPhonePayment>>;

export default function PhoneCompanion() {
  const { t, i18n } = useTranslation();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [payment, setPayment] = useState<Payment>(null);
  const [invoice, setInvoice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [canPay, setCanPay] = useState(false);
  // A stale relay read must not overwrite a more recent action, or a new screen.
  const revision = useRef(0);

  const invalidateReads = useCallback(() => {
    ++revision.current;
  }, []);

  const refresh = useCallback(async () => {
    const current = ++revision.current;
    setChecking(true);
    try {
      const account = await getPhoneCompanion();
      if (current !== revision.current) return;
      setConnection(account);
      if (account.status === "connected") {
        const latest = await getPhonePayment();
        if (current !== revision.current) return;
        setPayment(latest);
        setCanPay(latest?.status !== "pending");
      } else {
        setCanPay(false);
        setPayment(null);
      }
      setError("");
    } catch {
      if (current !== revision.current) return;
      setCanPay(false);
      setError(t("phoneWallet.unavailable"));
    } finally {
      if (current === revision.current) setChecking(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
    // Another popup or tab may disconnect this browser while this view is open.
    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (
        area === "local" &&
        changes[STORAGE_KEYS.PHONE_COMPANION] &&
        !changes[STORAGE_KEYS.PHONE_COMPANION].newValue
      ) {
        void refresh();
      }
    };
    globalThis.chrome?.storage?.onChanged?.addListener(onStorageChange);
    return () => {
      invalidateReads();
      globalThis.chrome?.storage?.onChanged?.removeListener(onStorageChange);
    };
  }, [invalidateReads, refresh]);

  // Never send from a timer. Reopening the popup only reads the existing request.
  useEffect(() => {
    if (busy || checking) return;
    if (connection?.status !== "pairing" && payment?.status !== "pending") return;
    const timer = window.setTimeout(
      () => void refresh(),
      connection?.status === "pairing" ? 2000 : 5000,
    );
    return () => window.clearTimeout(timer);
  }, [busy, checking, connection?.status, payment?.status, refresh]);

  const pair = async () => {
    if (busy) return;
    ++revision.current;
    setBusy(true);
    setError("");
    try {
      await startPhonePairing();
      await refresh();
    } catch {
      setError(t("phoneWallet.pairFailed"));
    } finally {
      setChecking(false);
      setBusy(false);
    }
  };

  const leave = async () => {
    if (busy) return;
    if (
      connection?.status === "connected" &&
      !(await confirmAction(t("phoneWallet.forgetPrompt"), {
        confirmLabel: t("phoneWallet.disconnect"),
      }))
    )
      return;
    ++revision.current;
    setBusy(true);
    try {
      if (connection?.status !== "disconnected") await disconnectPhoneCompanion();
      useWalletStore.setState({ currentView: "onboarding", onboardingStep: "welcome" });
    } catch {
      setError(t("phoneWallet.unavailable"));
      setChecking(false);
      setBusy(false);
    }
  };

  const send = async () => {
    if (busy || !canPay || !invoice.trim()) return;
    const current = ++revision.current;
    setBusy(true);
    setChecking(false);
    setCanPay(false);
    setError("");
    setPayment({ status: "pending" });
    try {
      const result = await payPhoneInvoice(invoice.trim());
      if (current !== revision.current) return;
      setPayment(result);
      setCanPay(result.status !== "pending");
      if (result.status === "succeeded") setInvoice("");
    } catch (cause) {
      if (current !== revision.current) return;
      // The request may have reached the phone. Read its record before enabling another send.
      await refresh();
      setError(cause instanceof Error ? cause.message : t("phoneWallet.unavailable"));
    } finally {
      setBusy(false);
    }
  };

  const paired = connection?.status === "connected";
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <PageHeader
        title={t(paired ? "phoneWallet.title" : "phoneWallet.connect")}
        onBack={connection && !paired && !busy ? () => void leave() : undefined}
      />
      <ScrollArea
        className="min-h-0 flex-1"
        viewportClassName="mx-auto flex w-full max-w-md flex-col gap-5 px-5 py-6"
      >
        {connection?.status === "disconnected" && (
          <>
            <p className="text-sm text-muted-foreground">{t("phoneWallet.pairIntro")}</p>
            <Button variant="cta" size="cta-lg" disabled={busy} onClick={() => void pair()}>
              {t("phoneWallet.showCode")}
            </Button>
          </>
        )}
        {connection?.status === "pairing" && (
          <>
            <p className="text-sm">{t("phoneWallet.scan")}</p>
            {/* Dark modules need a light card: on the dark page the code is unreadable. */}
            <div className="self-center rounded-2xl bg-white p-4" data-testid="phone-pairing-qr">
              <QrCode value={connection.invitation} size={220} />
            </div>
            <p className="text-center text-sm text-muted-foreground">
              {t("phoneWallet.expires", {
                time: new Date(connection.expiresAt).toLocaleTimeString(i18n.language, {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              })}
            </p>
          </>
        )}
        {connection?.status === "connected" && (
          <>
            <p className="text-sm text-muted-foreground">
              {connection.name} · {connection.network}
            </p>
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <Label htmlFor="phone-invoice">{t("phoneWallet.invoice")}</Label>
              <Input
                id="phone-invoice"
                autoComplete="off"
                spellCheck={false}
                value={invoice}
                disabled={busy || payment?.status === "pending"}
                onChange={(event) => setInvoice(event.target.value)}
              />
              <p className="text-sm text-muted-foreground">{t("phoneWallet.invoiceHint")}</p>
              <Button
                type="submit"
                variant="cta"
                size="cta-lg"
                disabled={!canPay || busy || !invoice.trim()}
              >
                {t("phoneWallet.approve")}
              </Button>
            </form>
            {payment && (
              <section aria-live="polite" className="space-y-2 rounded-xl bg-card p-4">
                <p className="font-semibold">
                  {t(
                    payment.status === "pending"
                      ? "phoneWallet.pending"
                      : payment.status === "succeeded"
                        ? "phoneWallet.sent"
                        : "paymentsUx.paymentFailed",
                  )}
                </p>
                {payment.message && (
                  <p className="break-words text-sm text-muted-foreground">{payment.message}</p>
                )}
                {payment.txid && (
                  <p className="break-all font-mono text-xs" aria-label={t("rgbUx.txid")}>
                    {payment.txid}
                  </p>
                )}
              </section>
            )}
            <Button variant="link" disabled={busy} onClick={() => void leave()}>
              {t("phoneWallet.disconnect")}
            </Button>
          </>
        )}
        {!connection && !error && <p role="status">{t("phoneWallet.loading")}</p>}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {(error || payment?.status === "pending") && (
          <Button variant="surface" disabled={checking || busy} onClick={() => void refresh()}>
            {t("phoneWallet.check")}
          </Button>
        )}
      </ScrollArea>
    </div>
  );
}
