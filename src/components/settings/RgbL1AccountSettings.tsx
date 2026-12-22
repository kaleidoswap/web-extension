import { useEffect, useState } from "react";
import { Button, Icon, InfoPanel, Input, Label, useToast } from "kaleido-ui";
import { confirmAction } from "@/lib/confirm-action";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  isRgbL1InconsistentError,
  rgbL1InconsistentOutputs,
} from "@/lib/wallet/rgb-l1-inconsistency";
import {
  getAccountNetworkLabel,
  SUPPORTED_ACCOUNT_NETWORKS,
  type WalletAccountNetwork,
} from "@/lib/wallet/networks";
import {
  getDefaultRgbL1Indexer,
  getDefaultRgbL1Proxy,
  isLegacyRgbL1Proxy,
  resolveRgbL1TransportEndpoints,
} from "@/lib/config";
import { SettingsShell } from "./SettingsShell";

type RgbL1Network = WalletAccountNetwork;
const RGB_L1_NETWORKS: readonly RgbL1Network[] = SUPPORTED_ACCOUNT_NETWORKS.RGB_L1;

/**
 * Node-less RGB-L1 (rgb-lib WASM) endpoints: indexer and proxies on the network
 * picked on the RGB page.
 */
export function RgbL1AccountSettings() {
  const { toast } = useToast();
  const accounts = useWalletStore((s) => s.accounts);
  const isConnecting = useWalletStore((s) => s.isConnecting);
  const connectRgbL1 = useWalletStore((s) => s.connectRgbL1);
  const handleWalletStateChanged = useWalletStore((s) => s.handleWalletStateChanged);
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const closeNetworkSettings = useWalletStore((s) => s.closeNetworkSettings);

  const account = accounts.RGB_L1;

  const [network, setNetworkState] = useState<RgbL1Network>(account.network);
  const [indexerUrl, setIndexerUrl] = useState(getDefaultRgbL1Indexer(account.network));
  const [transportEndpoints, setTransportEndpoints] = useState(
    getDefaultRgbL1Proxy(account.network),
  );
  const [disconnecting, setDisconnecting] = useState(false);
  // The full error of a connect the consistency check refused, kept on the page
  // (a toast truncates it) for copying and for the repair.
  const [inconsistency, setInconsistency] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const busy = isConnecting || disconnecting || repairing;
  const defaultIndexer = getDefaultRgbL1Indexer(network);
  const defaultTransport = getDefaultRgbL1Proxy(network);
  const customEndpoints =
    indexerUrl.trim() !== defaultIndexer || transportEndpoints.trim() !== defaultTransport;

  // Prefill from persisted config, else keep the network defaults.
  useEffect(() => {
    void chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS).then((stored) => {
      const cfg = (stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>)
        ?.rgbL1;
      if (!cfg) return;
      const net =
        typeof cfg.network === "string" && RGB_L1_NETWORKS.includes(cfg.network as RgbL1Network)
          ? (cfg.network as RgbL1Network)
          : null;
      if (net) setNetworkState(net);
      if (typeof cfg.indexerUrl === "string" && cfg.indexerUrl) setIndexerUrl(cfg.indexerUrl);
      else if (net) setIndexerUrl(getDefaultRgbL1Indexer(net));
      // Show the proxies actually used: stored 0.2 proxies are skipped on connect.
      setTransportEndpoints(
        resolveRgbL1TransportEndpoints(cfg.transportEndpoints, net ?? account.network).join(", "),
      );
    });
    // Read once on open; the network is switched from the RGB page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The form's endpoints once they pass the checks a connect needs, else null. */
  const readEndpoints = async () => {
    const indexer = indexerUrl.trim();
    if (!indexer) {
      toast({
        title: "Indexer URL required",
        description: "Enter an Esplora indexer URL (REST) to connect RGB on-chain.",
        variant: "destructive",
      });
      return null;
    }

    // The Esplora indexer is fetched from the service worker over https — request
    // host permission for its origin first.
    if (/^https?:\/\//i.test(indexer)) {
      try {
        await ensureOriginsPermission([indexer]);
      } catch (error) {
        toast({
          title: "Permission required",
          description:
            error instanceof Error ? error.message : "Host permission is required for the indexer.",
          variant: "destructive",
        });
        return null;
      }
    }

    const endpoints = transportEndpoints
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    if (endpoints.length === 0) {
      toast({
        title: "RGB transport required",
        description: `Enter at least one RGB proxy, such as ${getDefaultRgbL1Proxy(network)}.`,
        variant: "destructive",
      });
      return null;
    }
    if (endpoints.some(isLegacyRgbL1Proxy)) {
      toast({
        title: "Proxy not supported",
        description: `That proxy speaks RGB proxy protocol 0.2, which this wallet no longer uses. Use a 1.0 proxy such as ${getDefaultRgbL1Proxy(network)}.`,
        variant: "destructive",
      });
      return null;
    }
    return { indexer, endpoints };
  };

  const connect = (form: { indexer: string; endpoints: string[] }) =>
    connectRgbL1(form.indexer, {
      network: network as WalletAccountNetwork,
      transportEndpoints: form.endpoints,
    });

  const handleConnect = async () => {
    const form = await readEndpoints();
    if (!form) return;
    try {
      await connect(form);
      setInconsistency(null);
      toast({ title: "Connected!", description: "RGB on-chain (node-less) is ready." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (isRgbL1InconsistentError(error)) {
        setInconsistency(message);
        toast({
          title: "Connection failed",
          description: "This wallet's saved RGB data disagrees with the chain. Details below.",
          variant: "destructive",
        });
        return;
      }
      // rgb-lib-wasm can't deserialize wallet data holding a schema it doesn't
      // ship yet (e.g. a CFA asset received via the RGB Lightning node while
      // the in-browser engine only knows Nia/Ifa). Raw serde errors are
      // meaningless to users — name the real condition.
      const schemaMismatch = /unknown variant/.test(message) && /WalletData/i.test(message);
      toast({
        title: "Connection failed",
        description: schemaMismatch
          ? "This wallet holds an RGB asset type (CFA) the in-browser engine doesn't support yet. Use the RGB Lightning node connection for now."
          : message || "Could not reach the indexer. Check the URL and network.",
        variant: "destructive",
      });
    }
  };

  const copyInconsistency = async () => {
    if (!inconsistency) return;
    try {
      await navigator.clipboard.writeText(inconsistency);
      toast({ title: "Copied" });
    } catch {
      toast({ title: "Could not copy", variant: "destructive" });
    }
  };

  // Rescan and save with the check skipped, then connect normally: the check
  // itself decides whether the repair worked.
  const handleRepair = async () => {
    const confirmed = await confirmAction(
      "Repair rescans the chain and marks the outputs listed on this page as spent in this wallet's saved data. Only repair if no other device or app uses this wallet's seed for RGB: if one does, the check may be protecting assets it moved.",
      { title: "Repair the RGB wallet data?", confirmLabel: "Repair", keepLabel: "Cancel" },
    );
    if (!confirmed) return;
    const form = await readEndpoints();
    if (!form) return;
    setRepairing(true);
    try {
      await backgroundApi.repairRgbL1Store({
        network,
        indexerUrl: form.indexer,
        transportEndpoints: form.endpoints,
        spentOutputs: rgbL1InconsistentOutputs(inconsistency ?? "").filter((o) => o.includes(":")),
      });
      await connect(form);
      setInconsistency(null);
      toast({ title: "Repaired", description: "RGB on-chain (node-less) is connected again." });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error("[RGB-L1] repair failed:", error);
      const stillInconsistent = isRgbL1InconsistentError(error);
      if (stillInconsistent) setInconsistency(message);
      toast({
        title: "Repair did not fix it",
        description: stillInconsistent
          ? "The saved data still disagrees with the chain. Copy the details and send them to support."
          : message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setRepairing(false);
    }
  };

  const handleDisconnect = async () => {
    if (
      !(await confirmAction("Disconnect RGB? Your funds stay safe — you can reconnect anytime."))
    ) {
      return;
    }
    setDisconnecting(true);
    try {
      const result = await backgroundApi.disconnectProtocol("RGB_L1");
      if (result.state) handleWalletStateChanged(result.state);
      toast({ title: "Disconnected", description: "RGB on-chain account disconnected." });
    } catch (error) {
      log.error("[RGB-L1] disconnect failed:", error);
      toast({
        title: "Disconnect failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <SettingsShell
      accountId="RGB"
      title="Node-less"
      subtitle="Endpoints for on-chain RGB + BTC on this device. Change the network on the RGB page."
      onBack={() => closeNetworkSettings("settings-account-rgb")}
    >
      <button
        type="button"
        onClick={() => setCurrentView("settings-account-rgb")}
        className="flex w-full items-center justify-between rounded-xl border border-white/[0.08] bg-card/80 p-3 text-left text-sm transition-colors hover:bg-accent/50 focus-visible:outline-primary"
      >
        <span className="text-muted-foreground">Network</span>
        <span className="flex items-center gap-1 font-semibold text-foreground">
          {getAccountNetworkLabel(network, "RGB_L1")}
          <Icon
            name="chevron_right"
            size="sm"
            aria-hidden="true"
            className="text-muted-foreground"
          />
        </span>
      </button>

      <div className="rounded-xl bg-card/70 p-3 text-sm">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">Status</span>
          <span
            className={account.connected ? "font-semibold text-success" : "text-muted-foreground"}
          >
            {account.connected
              ? "Connected"
              : account.configured
                ? "Configured (offline)"
                : "Not set up"}
          </span>
        </div>
      </div>

      {inconsistency && (
        <InconsistencyPanel
          message={inconsistency}
          repairing={repairing}
          disabled={busy}
          onCopy={() => void copyInconsistency()}
          onRepair={() => void handleRepair()}
        />
      )}

      <div className="space-y-2">
        <Label htmlFor="rgb-l1-indexer">Indexer URL</Label>
        <Input
          id="rgb-l1-indexer"
          disabled={busy}
          value={indexerUrl}
          onChange={(e) => setIndexerUrl(e.target.value)}
          placeholder={defaultIndexer}
          autoComplete="off"
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          Esplora REST endpoint.
          {network === "mainnet" && " On mainnet, point this at your own Esplora for privacy."}
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="rgb-l1-transport">RGB transport endpoints</Label>
        <Input
          id="rgb-l1-transport"
          disabled={busy}
          value={transportEndpoints}
          onChange={(e) => setTransportEndpoints(e.target.value)}
          placeholder="rpcs://proxy.kaleidoswap.com/0.4/json-rpc"
          autoComplete="off"
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          Comma-separated RGB proxies that relay consignments.
        </p>
      </div>

      {customEndpoints && (
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setIndexerUrl(defaultIndexer);
            setTransportEndpoints(defaultTransport);
          }}
        >
          <Icon name="restore" size="sm" />
          Use default endpoints
        </Button>
      )}

      {isConnecting && (
        <p role="status" className="text-xs text-white/80">
          Connecting… A first scan can take over a minute.
        </p>
      )}
      <div className="flex flex-col gap-2">
        <Button onClick={handleConnect} disabled={busy}>
          {isConnecting ? "Connecting…" : account.connected ? "Reconnect" : "Connect"}
        </Button>
        {account.connected && (
          <Button
            variant="danger-subtle"
            onClick={handleDisconnect}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2"
          >
            <Icon name="power_settings_new" className="text-icon-lg" />
            {disconnecting ? "Disconnecting…" : "Disconnect"}
          </Button>
        )}
      </div>
    </SettingsShell>
  );
}

export default RgbL1AccountSettings;

/** A connect the consistency check refused: what it found, and the way out. */
function InconsistencyPanel({
  message,
  repairing,
  disabled,
  onCopy,
  onRepair,
}: {
  message: string;
  repairing: boolean;
  disabled: boolean;
  onCopy: () => void;
  onRepair: () => void;
}) {
  const outputs = rgbL1InconsistentOutputs(message);
  return (
    <InfoPanel tone="danger" icon="error">
      <div data-testid="rgb-l1-inconsistency" className="space-y-2 text-xs leading-relaxed">
        <p className="font-semibold">The saved RGB data disagrees with the chain</p>
        <p>
          It lists these outputs as unspent, but the chain shows them spent, so the wallet stays
          offline to protect your assets.
        </p>
        {outputs.length > 0 && (
          <ul className="space-y-1 font-mono text-xxs break-all">
            {outputs.map((output) => (
              <li key={output}>{output}</li>
            ))}
          </ul>
        )}
        <details>
          <summary className="cursor-pointer">Full error</summary>
          <p className="mt-1 font-mono text-xxs break-all whitespace-pre-wrap">{message}</p>
        </details>
        <div className="flex gap-2 pt-1">
          <Button type="button" variant="outline" className="flex-1" onClick={onCopy}>
            <Icon name="content_copy" size="sm" />
            Copy details
          </Button>
          <Button
            type="button"
            data-testid="rgb-l1-repair"
            className="flex-1"
            disabled={disabled}
            onClick={onRepair}
          >
            {repairing ? "Repairing…" : "Repair"}
          </Button>
        </div>
      </div>
    </InfoPanel>
  );
}
