import { useEffect, useState } from "react";
import {
  AccountStatusPills,
  Button,
  Icon,
  Input,
  Label,
  PageHeader,
  cn,
  useToast,
  ScrollArea,
} from "kaleido-ui";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  getAccountNetworkLabel,
  SUPPORTED_ACCOUNT_NETWORKS,
  type BaseAccountNetwork,
} from "@/lib/wallet/networks";
import {
  DEFAULT_LIQUID_NETWORK,
  DEFAULT_LIQUID_WATERFALLS,
  getDefaultLiquidEsplora,
  getDefaultLiquidWaterfalls,
  resolveLiquidSync,
} from "@/lib/config";
import { confirmAction } from "@/lib/confirm-action";
import { useTranslation } from "react-i18next";
import { IssueAssetForm } from "./IssueAssetForm";

// Liquid has mainnet + testnet (no signet/regtest in the UI). Keys derive from
// the master mnemonic in the SW; only the network + Esplora endpoint persist.
type LiquidNetwork = "mainnet" | "testnet";
const LIQUID_NETWORKS = SUPPORTED_ACCOUNT_NETWORKS.LIQUID as readonly LiquidNetwork[];

/**
 * Node-less Liquid (lwk WASM) settings.
 */
export function LiquidAccountSettings() {
  const { toast } = useToast();
  const accounts = useWalletStore((s) => s.accounts);
  const isConnecting = useWalletStore((s) => s.isConnecting);
  const connectLiquid = useWalletStore((s) => s.connectLiquid);
  const handleWalletStateChanged = useWalletStore((s) => s.handleWalletStateChanged);
  const closeNetworkSettings = useWalletStore((s) => s.closeNetworkSettings);

  const account = accounts.LIQUID;
  const { t } = useTranslation();
  // Issuance needs a signer that can issue; ask once the account is connected.
  const [canIssue, setCanIssue] = useState(false);
  useEffect(() => {
    if (!account.connected) {
      setCanIssue(false);
      return;
    }
    let cancelled = false;
    backgroundApi
      .canIssueLiquidAsset()
      .then((result) => !cancelled && setCanIssue(Boolean(result?.supported)))
      .catch(() => !cancelled && setCanIssue(false));
    return () => {
      cancelled = true;
    };
  }, [account.connected]);

  const [network, setNetworkState] = useState<LiquidNetwork>(() =>
    LIQUID_NETWORKS.includes(account.network as LiquidNetwork)
      ? (account.network as LiquidNetwork)
      : DEFAULT_LIQUID_NETWORK,
  );
  const [loaded, setLoaded] = useState(false);
  const [waterfalls, setWaterfalls] = useState(DEFAULT_LIQUID_WATERFALLS);
  const [allowDefaultEsploraFallback, setAllowDefaultEsploraFallback] = useState(false);
  const [esploraUrl, setEsploraUrl] = useState(getDefaultLiquidWaterfalls(DEFAULT_LIQUID_NETWORK));
  const [disconnecting, setDisconnecting] = useState(false);

  // Seeds the (editable) endpoint for a network + quick-sync choice.
  const defaultEndpoint = (net: LiquidNetwork, quick: boolean) =>
    quick ? getDefaultLiquidWaterfalls(net) : getDefaultLiquidEsplora(net);

  // Prefill from persisted config, else keep the quick-sync defaults.
  useEffect(() => {
    void chrome.storage.local
      .get(STORAGE_KEYS.PROTOCOLS)
      .then((stored) => {
        const cfg = (stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>)
          ?.liquid;
        if (!cfg) return;
        const net =
          typeof cfg.network === "string" && LIQUID_NETWORKS.includes(cfg.network as LiquidNetwork)
            ? (cfg.network as LiquidNetwork)
            : DEFAULT_LIQUID_NETWORK;
        const sync = resolveLiquidSync(net, {
          esploraUrl: typeof cfg.esploraUrl === "string" ? cfg.esploraUrl : undefined,
          waterfalls: typeof cfg.waterfalls === "boolean" ? cfg.waterfalls : undefined,
        });
        setNetworkState(net);
        setWaterfalls(sync.waterfalls);
        setAllowDefaultEsploraFallback(sync.waterfalls && cfg.allowDefaultEsploraFallback === true);
        setEsploraUrl(sync.esploraUrl);
      })
      .finally(() => setLoaded(true));
  }, []);

  // Switching network re-seeds the (editable) endpoint default.
  const selectNetwork = (net: LiquidNetwork) => {
    setNetworkState(net);
    setEsploraUrl(defaultEndpoint(net, waterfalls));
  };

  // Toggling quick sync swaps the endpoint to that mode's default for the network.
  const selectWaterfalls = (quick: boolean) => {
    setWaterfalls(quick);
    if (!quick) setAllowDefaultEsploraFallback(false);
    setEsploraUrl(defaultEndpoint(network, quick));
  };

  const handleConnect = async () => {
    const esplora = esploraUrl.trim();
    if (!esplora) {
      toast({
        title: "Esplora URL required",
        description: "Enter an Esplora REST endpoint to connect Liquid.",
        variant: "destructive",
      });
      return;
    }

    // The Esplora endpoint is fetched from the service worker over https —
    // request host permission for its origin first.
    if (/^https?:\/\//i.test(esplora)) {
      try {
        await ensureOriginsPermission([esplora]);
      } catch (error) {
        toast({
          title: "Permission required",
          description:
            error instanceof Error
              ? error.message
              : "Host permission is required for the Esplora endpoint.",
          variant: "destructive",
        });
        return;
      }
    }

    try {
      await connectLiquid(esplora, {
        network: network as BaseAccountNetwork,
        waterfalls,
        allowDefaultEsploraFallback: waterfalls && allowDefaultEsploraFallback,
      });
      toast({ title: "Connected!", description: "Liquid (L-BTC + assets) is ready." });
    } catch (error) {
      toast({
        title: "Connection failed",
        description:
          error instanceof Error
            ? error.message
            : "Could not reach the Esplora endpoint. Check the URL and network.",
        variant: "destructive",
      });
    }
  };

  const handleDisconnect = async () => {
    if (
      !(await confirmAction("Disconnect Liquid? Your funds stay safe — you can reconnect anytime."))
    ) {
      return;
    }
    setDisconnecting(true);
    try {
      const result = await backgroundApi.disconnectProtocol("LIQUID");
      if (result.state) handleWalletStateChanged(result.state);
      toast({ title: "Disconnected", description: "Liquid account disconnected." });
    } catch (error) {
      log.error("[Liquid] disconnect failed:", error);
      toast({
        title: "Disconnect failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const pending = !loaded && "invisible";
  const status: "ready" | "offline" | "optional" = account.connected
    ? "ready"
    : account.configured
      ? "offline"
      : "optional";

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground">
      <PageHeader title="Liquid" onBack={() => closeNetworkSettings("settings")} />

      <ScrollArea
        className="flex-1"
        viewportAs="main"
        viewportClassName="space-y-6 overflow-x-hidden px-5 pb-28 pt-2"
      >
        <AccountStatusPills status={status} network={network} />

        <div className={cn("space-y-2", pending)}>
          <Label>Network</Label>
          <div className="flex gap-2">
            {LIQUID_NETWORKS.map((net) => (
              <button
                key={net}
                type="button"
                onClick={() => selectNetwork(net)}
                className={cn(
                  "flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors",
                  network === net
                    ? "border-network-liquid/40 bg-network-liquid/10 text-network-liquid"
                    : "border-border text-muted-foreground hover:border-network-liquid/25",
                )}
              >
                {getAccountNetworkLabel(net)}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Switching resets the endpoint below.</p>
        </div>

        <div className={cn("space-y-2", pending)}>
          <Label>Sync speed</Label>
          <div className="flex gap-2">
            {(
              [
                { quick: true, label: "Quick sync" },
                { quick: false, label: "Standard" },
              ] as const
            ).map((opt) => (
              <button
                key={String(opt.quick)}
                type="button"
                onClick={() => selectWaterfalls(opt.quick)}
                className={cn(
                  "flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors",
                  waterfalls === opt.quick
                    ? "border-network-liquid/40 bg-network-liquid/10 text-network-liquid"
                    : "border-border text-muted-foreground hover:border-network-liquid/25",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {waterfalls
              ? "Fast, but your wallet descriptor is shared with the server below."
              : "Private, but a cold load takes 10–15 seconds."}
          </p>
          {waterfalls && (
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2">
              <input
                type="checkbox"
                checked={allowDefaultEsploraFallback}
                onChange={(event) => setAllowDefaultEsploraFallback(event.target.checked)}
                className="mt-0.5 size-4 accent-network-liquid"
              />
              <span className="text-xs text-muted-foreground">
                <span className="font-semibold text-foreground">Retry through public Esplora</span>
                <span className="mt-0.5 block">
                  On failure, retry once through the public Esplora, which can observe your wallet
                  scripts.
                </span>
              </span>
            </label>
          )}
        </div>

        <div className={cn("space-y-2", pending)}>
          <Label htmlFor="liquid-esplora">{waterfalls ? "Waterfalls URL" : "Esplora URL"}</Label>
          <Input
            id="liquid-esplora"
            value={esploraUrl}
            onChange={(e) => setEsploraUrl(e.target.value)}
            placeholder={defaultEndpoint(network, waterfalls)}
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            {waterfalls
              ? "Point this at your own server to keep the speed without the exposure."
              : "Point this at your own Esplora for privacy."}
          </p>
        </div>

        {account.connected && canIssue && (
          <div className="space-y-2">
            <Label>Assets</Label>
            <IssueAssetForm
              network="liquid"
              testId="liquid-settings-issue-asset"
              note={t("networkDashboard.issue.liquidNote")}
              onIssue={async ({ domain, ...params }) => {
                const result = await backgroundApi.issueLiquidAsset({
                  ...params,
                  domain: domain ?? "",
                });
                return { assetId: result.assetId };
              }}
            />
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Button onClick={handleConnect} disabled={!loaded || isConnecting || disconnecting}>
            {isConnecting ? "Connecting…" : account.connected ? "Reconnect" : "Connect"}
          </Button>
          {account.connected && (
            <Button
              variant="danger-subtle"
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="flex w-full items-center justify-center gap-2"
            >
              <Icon name="power_settings_new" className="text-icon-lg" />
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </Button>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

export default LiquidAccountSettings;
