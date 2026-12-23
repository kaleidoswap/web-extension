/**
 * MakerV2Settings — the maker-rs v2 venue's URL and attribution key.
 *
 * This is the maker a wallet uses when RGB Lightning is off. The RGB maker
 * (Experimental → RGB Lightning Node) speaks `/api/v1/market/*` and swaps RGB
 * assets over a channel with the maker; this one speaks the maker-rs
 * `/v2` API and swaps Bitcoin and Liquid with no channel and no RLN node.
 *
 * The optional key attributes swaps to an organization. It cannot authorize
 * claims, refunds or fund transfers. The popup displays only the public key
 * identifier and its environment after the user saves the key.
 */

import { useCallback, useEffect, useState } from "react";
import { Spinner } from "@/components/shared/spinner";
import { Button, Input, Label, cn, useToast } from "kaleido-ui";

import {
  getMakerV2State,
  recoverMakerV2Swaps,
  setMakerV2Config,
  type MakerV2State,
} from "@/lib/runtime/background-api-protocol";
import { mutinynetMakerLane, NEXT_MAKER_URL } from "@/lib/swap/maker-endpoints";
import { log } from "@/lib/log";

const settingsLog = log.scope("MakerV2Settings");

export function MakerV2Settings() {
  const { toast } = useToast();
  const [state, setState] = useState<MakerV2State | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [makerUrl, setMakerUrl] = useState("");
  const lane = mutinynetMakerLane(makerUrl.trim());
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [recovering, setRecovering] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await getMakerV2State();
      setState(next);
      setMakerUrl((current) => current || next.makerUrl || "");
    } catch (err) {
      settingsLog.warn("could not read maker-rs v2 state", err);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // After a restore the swap records are gone from this device; the maker
  // still knows them by the wallet's swap keys.
  const recover = async () => {
    setRecovering(true);
    try {
      const report = await recoverMakerV2Swaps();
      toast({
        title: "Swaps recovered",
        description: `${report.found} found, ${report.recovered.length} restored.`,
      });
    } catch (err) {
      toast({
        title: "Could not recover swaps",
        description: (err as Error)?.message ?? "Unknown error",
        variant: "destructive",
      });
    } finally {
      setRecovering(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const next = await setMakerV2Config({
        makerUrl: makerUrl.trim(),
        // Left blank means "leave the venue unattributed" — the background
        // clears any stored key rather than keeping one the operator can no
        // longer see.
        apiKey: apiKey.trim() || undefined,
      });
      setState(next);
      // Never keep the secret in component state after it is stored.
      setApiKey("");
      toast({
        title: next.attributed ? "Maker saved, swaps will be attributed" : "Maker saved",
        description: next.attributed
          ? `Attributing to ${next.apiKeyId} (${next.apiKeyEnvironment})`
          : "No organization key set — swaps will be anonymous.",
      });
    } catch (err) {
      toast({
        title: "Could not save",
        description: (err as Error)?.message ?? "Unknown error",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3">
      <h2 className="px-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
        KaleidoSwap maker (v2)
      </h2>

      <div className="space-y-4 rounded-3xl border border-white/[0.08] bg-white/[0.03] p-4 shadow-inner">
        <p className="text-xs leading-relaxed text-muted-foreground">
          Bitcoin and Liquid swaps without an RGB Lightning node. Used when RGB Lightning is off;
          RGB asset swaps keep going through the RGB maker.
        </p>

        <div className="space-y-2">
          <Label htmlFor="maker-v2-url">Maker URL</Label>
          <Input
            id="maker-v2-url"
            value={makerUrl}
            onChange={(event) => setMakerUrl(event.target.value)}
            placeholder={NEXT_MAKER_URL}
            autoComplete="off"
            spellCheck={false}
          />
          {lane && (
            <p className="text-xs text-muted-foreground">
              Mutinynet · {lane}
              {lane === "Beta" ? " (BTC only)" : ""}
            </p>
          )}
          {!makerUrl && (
            <button
              type="button"
              className={cn(
                "px-1 text-xxs font-bold uppercase tracking-wider text-primary",
                !loaded && "invisible",
              )}
              onClick={() => setMakerUrl(NEXT_MAKER_URL)}
            >
              Use Mutinynet · Next
            </button>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="maker-v2-key">Organization API key (optional)</Label>
          <Input
            id="maker-v2-key"
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="kld_test_…"
            autoComplete="off"
            spellCheck={false}
          />
          <p className="px-1 text-xxs leading-relaxed text-muted-foreground">
            From the partner portal, complete with its secret half. It marks swaps as your
            organization&apos;s; it cannot move funds. Stored encrypted under your wallet seed.
          </p>
        </div>

        {state?.configured && (
          <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
            <span className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1 text-xxs font-bold uppercase tracking-wider text-white/55">
              {state.attributed ? "Attributed" : "Anonymous"}
            </span>
            {state.apiKeyId && (
              <span className="truncate rounded-full bg-primary/10 px-2.5 py-1 font-mono text-xxs text-primary">
                {state.apiKeyId}
              </span>
            )}
            {state.apiKeyEnvironment && (
              <span className="rounded-full bg-warning/10 px-2.5 py-1 text-xxs font-bold uppercase tracking-wider text-warning">
                {state.apiKeyEnvironment}
              </span>
            )}
          </div>
        )}

        <Button
          onClick={save}
          disabled={saving || !makerUrl.trim()}
          className={cn("w-full", !loaded && "invisible")}
        >
          {saving ? (
            <Spinner size="sm" tone="current" />
          ) : state?.configured ? (
            "Update maker"
          ) : (
            "Save maker"
          )}
        </Button>

        {state?.configured && (
          <div className="flex items-center justify-between gap-3 pt-1">
            <p className="text-xxs leading-relaxed text-muted-foreground">
              After restoring this wallet, fetch its swaps back from the maker.
            </p>
            <Button
              variant="secondary"
              size="sm"
              disabled={recovering}
              onClick={() => void recover()}
            >
              {recovering ? <Spinner size="sm" tone="current" /> : "Recover swaps"}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
