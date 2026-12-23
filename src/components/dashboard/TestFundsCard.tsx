import { useEffect, useState } from "react";
import { AlertBanner } from "kaleido-ui";
import { useTranslation } from "react-i18next";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  isAlreadyFundedError,
  testFundsClaimed,
  testFundsTargets,
  type TestFaucetDripResult,
} from "@/lib/test-faucet";
import { useWalletStore } from "@/store/wallet-store";

type State =
  | { kind: "loading" }
  | { kind: "hidden" }
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done"; sent: string[]; failed: string[] }
  | { kind: "error"; message: string; claimed: boolean };

function summarize(r: TestFaucetDripResult): { sent: string[]; failed: string[] } {
  const sent: string[] = [];
  const failed: string[] = [];
  for (const p of r.rgb) {
    if (p.error) failed.push(p.error);
    else if (p.ticker) sent.push(p.ticker);
  }
  for (const [part, label] of [
    [r.btc, "BTC"],
    [r.liquid, "L-BTC"],
  ] as const) {
    if (!part) continue;
    if (part.error) failed.push(part.error);
    else sent.push(label);
  }
  return { sent, failed };
}

/** One click to fill a test-network wallet from the KaleidoSwap test faucet. */
export function TestFundsCard() {
  const { t } = useTranslation();
  const accounts = useWalletStore((s) => s.accounts);
  const accountNetworks = useWalletStore((s) => s.accountNetworks);
  const [state, setState] = useState<State>({ kind: "loading" });

  // Shown only until the faucet has funded this wallet.
  useEffect(() => {
    let cancelled = false;
    chrome.storage.local
      .get(STORAGE_KEYS.TEST_FUNDS_LAST_DRIP)
      .then((r) => r[STORAGE_KEYS.TEST_FUNDS_LAST_DRIP])
      .catch(() => undefined)
      .then((last) => {
        if (cancelled) return;
        setState((s) =>
          s.kind === "loading" ? { kind: testFundsClaimed(last) ? "hidden" : "idle" } : s,
        );
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const targets = testFundsTargets({
    rgbL1Network: accountNetworks.RGB_L1.network,
    rgbL1Connected: accounts.RGB_L1.connected,
    liquidNetwork: accountNetworks.LIQUID.network,
    liquidConnected: accounts.LIQUID.connected,
  });
  if (!targets.rgb && !targets.liquid) return null;
  if (state.kind === "loading" || state.kind === "hidden") return null;

  const run = async () => {
    setState({ kind: "busy" });
    try {
      const result = await backgroundApi.requestTestFunds(targets);
      setState({ kind: "done", ...summarize(result) });
    } catch (e) {
      setState({
        kind: "error",
        message: e instanceof Error ? e.message : String(e),
        claimed: isAlreadyFundedError(e),
      });
    }
  };

  return (
    <div className="px-3 pt-1" role="status" aria-live="polite" data-testid="test-funds-card">
      <AlertBanner variant="info" icon="science" className="items-start">
        <div className="min-w-0">
          <p className="text-xs font-bold">{t("testFunds.title")}</p>
          <p className="mt-0.5 text-xxs leading-snug text-white/70">
            {state.kind === "done"
              ? state.sent.length > 0
                ? t("testFunds.sent", { assets: state.sent.join(", ") })
                : t("testFunds.nothingSent")
              : state.kind === "error"
                ? state.message
                : t("testFunds.hint")}
          </p>
          {state.kind === "done" && state.failed.length > 0 && (
            <p className="mt-0.5 text-xxs leading-snug text-warning">{state.failed.join(" · ")}</p>
          )}
          {state.kind !== "done" && !(state.kind === "error" && state.claimed) && (
            <button
              type="button"
              onClick={run}
              disabled={state.kind === "busy"}
              data-testid="test-funds-button"
              className="mt-2 rounded-full bg-white/10 px-3 py-1 text-xxs font-bold text-white hover:bg-white/15 disabled:opacity-60"
            >
              {state.kind === "busy" ? t("testFunds.busy") : t("testFunds.action")}
            </button>
          )}
        </div>
      </AlertBanner>
    </div>
  );
}
