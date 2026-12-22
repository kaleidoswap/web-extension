/**
 * ArkadeIntentsSettings
 *
 * The switch for Arkade's Lightning rail: paying invoices from the Arkade
 * balance and receiving Lightning into it both go through an Intents solver,
 * and nothing else. On unless the user turns it off. The solver is the one the
 * wallet's network has (ours on signet, Ark Labs' on mainnet); with several,
 * each swap goes to the best quote. They are shown, not chosen. What a solver
 * that goes quiet costs sits above the switch.
 *
 * Everything here reads and writes background state (`ARK_INTENTS_GET_STATE` /
 * `ARK_INTENTS_SET_CONFIG`); the section owns no protocol logic. Turning the
 * switch on is what initializes the venue and arms the watch alarm.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  InfoPanel,
  PageHeader,
  ScrollArea,
  SummaryRows,
  SwitchRow,
  ToneBadge,
  useToast,
} from "kaleido-ui";
import {
  getArkadeIntentsState,
  setArkadeIntentsState,
  type ArkadeIntentsState,
} from "@/lib/runtime/background-api-protocol";
import { ArkadeIntentsRefunds } from "./ArkadeIntentsRefunds";
import { useWalletStore } from "@/store/wallet-store";
import { log } from "@/lib/log";

/** The host is what identifies a solver; the scheme only crowds the row. */
function endpointHost(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * The corridor's own settings page. Delegation (Arkade Settings) is about who
 * renews your VTXOs; this is about who swaps them for Lightning.
 */
export function ArkadeIntentsPage() {
  const goBack = useWalletStore((s) => s.goBack);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground">
      <PageHeader title="Arkade Intents" onBack={() => goBack("settings-account-arkade")} />
      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          <ArkadeIntentsRefunds />
          <ArkadeIntentsSettings />
        </main>
      </ScrollArea>
    </div>
  );
}

export function ArkadeIntentsSettings() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [state, setState] = useState<ArkadeIntentsState | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setState(await getArkadeIntentsState());
    } catch (error) {
      log.warn("[ArkadeIntentsSettings] Could not read state:", error);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      setBusy(true);
      try {
        setState(await setArkadeIntentsState({ enabled }));
        toast({ title: enabled ? t("arkadeLive.enabledToast") : t("arkadeLive.disabledToast") });
      } catch (error) {
        // The switch stays where the background says it is, so a failed
        // enable can never look enabled.
        toast({
          title: t("arkadeLive.couldNotUpdate"),
          description: error instanceof Error ? error.message : String(error),
          variant: "destructive",
        });
        await refresh();
      } finally {
        setBusy(false);
      }
    },
    [refresh, toast, t],
  );

  const enabled = state?.config.enabled === true;
  const onSignet = state?.network === "signet";
  const noSolver = state?.effectiveProvider === "none";
  // One status: off, no solver on this network, waiting for the Arkade wallet
  // (locked, or the worker restarted before the alarm re-armed it), or live.
  const status = !enabled
    ? "off"
    : noSolver
      ? "none"
      : state?.initialized
        ? "connected"
        : "starting";
  const statusBadge = {
    off: { tone: "muted" as const, text: t("arkadeLive.statusOff") },
    none: { tone: "warning" as const, text: t("arkadeLive.noSolver") },
    starting: { tone: "warning" as const, text: t("arkadeLive.statusWaitingArkade") },
    connected: { tone: "success" as const, text: t("arkadeLive.statusConnected") },
  }[status];
  const solvers = state?.solvers ?? [];

  return (
    <div className="space-y-3" data-testid="arkade-intents-settings">
      <div className="space-y-3 rounded-2xl bg-card/70 p-4">
        <div className="flex flex-wrap items-center gap-2 whitespace-nowrap">
          {state?.network && (
            <span data-testid="arkade-intents-network" data-network={state.network}>
              <ToneBadge tone={onSignet ? "muted" : "warning"}>
                {onSignet ? t("arkadeLive.networkSignet") : t("arkadeLive.networkMainnet")}
              </ToneBadge>
            </span>
          )}
          {/* The testid lives on the wrapper: ToneBadge takes only tone +
              children, so a data-* prop on it never reaches the DOM. */}
          {state && (
            <span data-testid="arkade-intents-status" data-status={status}>
              <ToneBadge tone={statusBadge.tone}>{statusBadge.text}</ToneBadge>
            </span>
          )}
        </div>

        {/* The cost of being wrong, before the control that incurs it. */}
        <span data-testid="arkade-intents-warning">
          <InfoPanel tone="warning">{t("arkadeLive.refundWarning")}</InfoPanel>
        </span>

        <SwitchRow
          label={t("arkadeLive.lnArkadeToggle")}
          description={t("arkadeLive.lnArkadeToggleHint")}
          checked={enabled}
          disabled={busy || state === null}
          onCheckedChange={(checked) => void setEnabled(checked)}
        />

        {state && (
          <div className="space-y-1.5" data-testid="arkade-intents-solvers">
            <p className="px-1 text-xxs font-bold uppercase tracking-wider text-muted-foreground">
              {t("arkadeLive.solvers")}
            </p>
            <SummaryRows
              rows={
                solvers.length === 0
                  ? [{ label: t("arkadeLive.noSolver"), value: "—" }]
                  : solvers.map((solver) => ({
                      label: solver.thirdParty
                        ? `${solver.name} (${t("arkadeLive.thirdPartyTag")})`
                        : solver.name,
                      value: endpointHost(solver.endpoint) ?? "—",
                      mono: true,
                    }))
              }
            />
          </div>
        )}

        {enabled && !noSolver && (
          <p className="text-xxs text-muted-foreground">
            {solvers.length > 1 && `${t("arkadeLive.solversBestQuoteHint")} `}
            {t("arkadeLive.intentsHowItWorks")}
          </p>
        )}
      </div>
    </div>
  );
}
