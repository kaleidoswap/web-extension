/**
 * ArkadeSettings
 *
 * VTXO management for the Arkade account: when the next renewal is due, and
 * delegation, which lets a service renew VTXOs while the wallet is locked.
 * Renewal and delegation failures recorded in the background are shown here.
 * The switch applies at once; only an edited delegator URL needs saving.
 */

import { useEffect, useRef, useState } from "react";
import { Spinner } from "@/components/shared/spinner";
import { useTranslation } from "react-i18next";

/** Minimal shape of react-i18next's `t`. */
type TFunction = (key: string, options?: Record<string, unknown>) => string;
import {
  Button,
  Input,
  Label,
  PageHeader,
  ScrollArea,
  SummaryRows,
  SwitchRow,
  useToast,
} from "kaleido-ui";
import { useWalletStore } from "@/store/wallet-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { DEFAULT_VTXO_THRESHOLD_SECONDS } from "@/lib/config";
import { getArkadeLifecycleSettings } from "@/protocols/arkade/lifecycle-settings";
import {
  getArkDelegateInfo,
  getArkInfo,
  getArkVtxos,
  updateArkadeLifecycleSettings,
} from "@/lib/runtime/background-api-protocol";
import { ARKADE_DELEGATOR_URLS } from "@/lib/config";
import type { GuardFailure, VtxoGuardState } from "@/background/arkade-vtxo-guard";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ConfiguredDelegateInfo {
  configured: true;
  pubkey: string;
  fee: string;
  delegateAddress: string;
}

type DelegateInfoResult = ConfiguredDelegateInfo | { configured: false } | null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function msToRelativeDays(ms: number, t: TFunction): string {
  const days = Math.ceil((ms - Date.now()) / 86_400_000);
  if (days <= 0) return t("arkadeLive.renewalSoon");
  return t("arkadeLive.renewalInDays", { days });
}

function formatAbsoluteDate(ms: number): string {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
}

function getEarliestVtxoExpiry(vtxos: Record<string, unknown>[]): number | null {
  const now = Date.now();
  const expiries = vtxos
    .map((v) => {
      const vs = v.virtualStatus as { batchExpiry?: number } | undefined;
      return typeof v.batchExpiry === "number" ? v.batchExpiry : vs?.batchExpiry;
    })
    .filter((e): e is number => typeof e === "number" && e > now);
  return expiries.length > 0 ? Math.min(...expiries) : null;
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function ArkadeSettings() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const goBack = useWalletStore((s) => s.goBack);
  const arkadeNetwork = useWalletStore(
    (s) => (s.accounts.ARKADE as { network?: string } | undefined)?.network ?? "mainnet",
  ) as "mainnet" | "signet";
  const isSavingRef = useRef(false);

  const [delegationEnabled, setDelegationEnabled] = useState<boolean | null>(null);
  const [delegatorUrl, setDelegatorUrl] = useState<string>(ARKADE_DELEGATOR_URLS["mainnet"]);
  const [savedDelegatorUrl, setSavedDelegatorUrl] = useState<string>(
    ARKADE_DELEGATOR_URLS["mainnet"],
  );
  const [delegateInfo, setDelegateInfo] = useState<DelegateInfoResult>(null);
  const [nextRenewalMs, setNextRenewalMs] = useState<number | null>(null);
  const [sessionDurationMs, setSessionDurationMs] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [guard, setGuard] = useState<VtxoGuardState | null>(null);

  useEffect(() => {
    const read = () =>
      chrome.storage.local.get(STORAGE_KEYS.ARKADE_VTXO_GUARD, (result) =>
        setGuard((result[STORAGE_KEYS.ARKADE_VTXO_GUARD] as VtxoGuardState | undefined) ?? null),
      );
    read();
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes[STORAGE_KEYS.ARKADE_VTXO_GUARD]) read();
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  useEffect(() => {
    chrome.storage.local.get(
      [
        STORAGE_KEYS.ARKADE_VTXO_THRESHOLD,
        STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
        STORAGE_KEYS.ARKADE_DELEGATOR_URL,
      ],
      (result) => {
        const settings = getArkadeLifecycleSettings({
          stored: result,
          protocolConfig: { network: arkadeNetwork },
        });
        setDelegationEnabled(settings.delegationEnabled);
        setDelegatorUrl(settings.delegatorUrl);
        setSavedDelegatorUrl(settings.delegatorUrl);
      },
    );

    getArkDelegateInfo()
      .then((info) => setDelegateInfo(info as DelegateInfoResult))
      .catch(() => setDelegateInfo(null));

    getArkVtxos()
      .then((vtxos) => setNextRenewalMs(getEarliestVtxoExpiry(vtxos)))
      .catch(() => {});

    getArkInfo()
      .then((info) => {
        setSessionDurationMs(Number(info.sessionDuration));
        // Use scheduled session's next end time as fallback for "next renewal"
        // when there are no VTXOs yet.
        if (info.scheduledSession?.nextEndTime) {
          const scheduled = Number(info.scheduledSession.nextEndTime);
          if (scheduled > Date.now()) {
            setNextRenewalMs((prev) => prev ?? scheduled);
          }
        }
      })
      .catch(() => {});
  }, [arkadeNetwork]);

  const save = async (next: { delegationEnabled: boolean; delegatorUrl: string }) => {
    if (isSavingRef.current) return false;
    isSavingRef.current = true;
    setIsSaving(true);
    try {
      const trimmedDelegatorUrl = next.delegatorUrl.trim();
      if (next.delegationEnabled) {
        if (!trimmedDelegatorUrl) {
          throw new Error(t("arkadeLive.delegatorUrlRequired"));
        }
        try {
          new URL(trimmedDelegatorUrl);
        } catch {
          throw new Error(t("arkadeLive.delegatorUrlInvalid"));
        }
      }

      await updateArkadeLifecycleSettings({
        vtxoThresholdSeconds: DEFAULT_VTXO_THRESHOLD_SECONDS,
        delegationEnabled: next.delegationEnabled,
        delegatorUrl: trimmedDelegatorUrl,
      });
      setDelegationEnabled(next.delegationEnabled);
      setDelegatorUrl(trimmedDelegatorUrl);
      setSavedDelegatorUrl(trimmedDelegatorUrl);
      const [latestInfo, vtxos] = await Promise.all([
        getArkDelegateInfo().catch(() => null),
        getArkVtxos().catch(() => []),
      ]);
      setDelegateInfo(latestInfo as DelegateInfoResult);
      setNextRenewalMs(getEarliestVtxoExpiry(vtxos));
      toast({ title: t("arkadeLive.settingsSaved") });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast({ title: t("arkadeLive.saveFailed"), description: msg, variant: "destructive" });
      return false;
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const configuredInfo =
    delegateInfo?.configured === true ? (delegateInfo as ConfiguredDelegateInfo) : null;
  const thresholdDays = Math.round(DEFAULT_VTXO_THRESHOLD_SECONDS / 86400);
  const cycleDays = sessionDurationMs ? Math.round(sessionDurationMs / 86_400_000) : null;
  const urlDirty = delegatorUrl.trim() !== savedDelegatorUrl;
  const guardTotal = guard?.vtxos.length ?? 0;
  const guardDelegated = guard
    ? guard.vtxos.filter((v) => guard.delegated.includes(v.outpoint)).length
    : 0;
  const failureLine = (key: string, failure: GuardFailure | undefined) =>
    failure ? (
      <p className="px-1 text-xxs text-destructive">
        {t(key, { when: formatAbsoluteDate(failure.at), message: failure.message })}
      </p>
    ) : null;

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader
        title={t("arkadeLive.vtxoManagementTitle")}
        onBack={() => goBack("settings-account-arkade")}
      />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          <section className="space-y-2">
            <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
              {t("arkadeLive.renewal")}
            </h2>
            <SummaryRows
              rows={[
                {
                  label: t("arkadeLive.nextRenewal"),
                  value: nextRenewalMs
                    ? `${msToRelativeDays(nextRenewalMs, t as TFunction)} · ${formatAbsoluteDate(nextRenewalMs)}`
                    : "—",
                },
                ...(cycleDays
                  ? [
                      {
                        label: t("arkadeLive.repeatCycle"),
                        value: t("arkadeLive.everyNDays", { count: cycleDays }),
                      },
                    ]
                  : []),
              ]}
            />
            <p className="px-1 text-xxs text-muted-foreground">
              {t("arkadeLive.autoRenewalWithin", { count: thresholdDays })}
            </p>
            {failureLine("arkadeLive.renewalFailedAt", guard?.renewalFailure)}
          </section>

          <section className="space-y-2">
            <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
              {t("arkadeLive.delegation")}
            </h2>
            <div className="rounded-xl bg-white/[0.05] p-4 space-y-4">
              <SwitchRow
                label={t("arkadeLive.enableDelegation")}
                description={t("arkadeLive.delegationHint")}
                checked={delegationEnabled === true}
                disabled={isSaving || delegationEnabled === null}
                onCheckedChange={(checked) =>
                  void save({ delegationEnabled: checked, delegatorUrl: savedDelegatorUrl })
                }
              />

              {delegationEnabled && configuredInfo && (
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="size-2 rounded-full bg-success" />
                  <span className="text-foreground/80">
                    {t("arkadeLive.delegationActiveFee", { fee: configuredInfo.fee })}
                  </span>
                </div>
              )}

              {delegationEnabled && guardTotal > 0 && (
                <p className="text-xs text-foreground/80">
                  {t("arkadeLive.delegatedCount", {
                    delegated: guardDelegated,
                    total: guardTotal,
                  })}
                </p>
              )}

              {delegationEnabled === false && (
                <p className="text-xxs text-warning">{t("arkadeLive.lockedNoRenewalHint")}</p>
              )}

              {delegationEnabled && (
                <div className="space-y-2">
                  <Label
                    htmlFor="arkade-delegator-url"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {t("arkadeLive.delegatorUrl")}
                  </Label>
                  <Input
                    id="arkade-delegator-url"
                    type="url"
                    value={delegatorUrl}
                    onChange={(e) => setDelegatorUrl(e.target.value)}
                    placeholder="https://delegator.example.com"
                    spellCheck={false}
                  />
                  {urlDirty && (
                    <Button
                      variant="surface"
                      className="w-full border border-primary/30"
                      onClick={() => void save({ delegationEnabled, delegatorUrl })}
                      disabled={isSaving}
                    >
                      {isSaving ? (
                        <>
                          <Spinner size="md" tone="current" />
                          {t("arkadeLive.saving")}
                        </>
                      ) : (
                        t("arkadeLive.saveDelegatorUrl")
                      )}
                    </Button>
                  )}
                </div>
              )}
            </div>
            {delegationEnabled &&
              failureLine("arkadeLive.delegationFailedAt", guard?.delegationFailure)}
          </section>
        </main>
      </ScrollArea>
    </div>
  );
}
