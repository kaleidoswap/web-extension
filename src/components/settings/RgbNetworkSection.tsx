import { useEffect, useState } from "react";
import { Button, Icon, Input, Label, cn, useToast } from "kaleido-ui";
import { usdtRgbContractId } from "@/lib/assets/known-assets";
import { getDefaultRgbL1Indexer, getDefaultRgbL1Proxy, isLegacyRgbL1Proxy } from "@/lib/config";
import { confirmAction } from "@/lib/confirm-action";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";
import {
  acceptRgbMainnetRisk,
  readRgbMainnetAck,
  RGB_MAINNET_RISK_TEXT,
  RGB_MAINNET_RISK_TITLE,
} from "@/lib/wallet/rgb-mainnet";
import { isRgbL1InconsistentError } from "@/lib/wallet/rgb-l1-inconsistency";
import {
  getAccountNetworkLabel,
  SUPPORTED_ACCOUNT_NETWORKS,
  type WalletAccountNetwork,
} from "@/lib/wallet/networks";
import { endpointHost, useRgbL1Endpoints } from "@/hooks/use-rgb-l1-endpoints";
import { useWalletStore } from "@/store/wallet-store";

// Put Mainnet first, followed by test networks in a single direct 1-tap row.
const ORDERED_RGB_L1_NETWORKS: readonly WalletAccountNetwork[] = [
  ...SUPPORTED_ACCOUNT_NETWORKS.RGB_L1.filter((network) => network === "mainnet"),
  ...SUPPORTED_ACCOUNT_NETWORKS.RGB_L1.filter((network) => network !== "mainnet"),
];

/**
 * Collapsible RGB network section:
 * - Collapsed by default into a single compact row (Network · Active network pill).
 * - Expands to a direct 1-level network selector (Mainnet + all test networks),
 *   network rules, and inline editable Indexer / RGB proxy fields.
 */
export function RgbNetworkSection() {
  const { toast } = useToast();
  const account = useWalletStore((s) => s.accounts.RGB_L1);
  const isConnecting = useWalletStore((s) => s.isConnecting);
  const connectRgbL1 = useWalletStore((s) => s.connectRgbL1);
  const setCurrentView = useWalletStore((s) => s.setCurrentView);

  const [draft, setDraft] = useState<WalletAccountNetwork>(account.network);
  const [expanded, setExpanded] = useState(false);
  const [showEndpoints, setShowEndpoints] = useState(false);

  const { data: activeEndpoints } = useRgbL1Endpoints(account.network);

  const [indexerUrl, setIndexerUrl] = useState(getDefaultRgbL1Indexer(account.network));
  const [transportEndpoints, setTransportEndpoints] = useState(
    getDefaultRgbL1Proxy(account.network),
  );

  useEffect(() => {
    setDraft(account.network);
  }, [account.network]);

  // Keep inline endpoint fields synced with the drafted network (or active stored endpoints).
  useEffect(() => {
    if (draft === account.network && activeEndpoints) {
      setIndexerUrl(activeEndpoints.indexer);
      setTransportEndpoints(activeEndpoints.proxies.join(", "));
    } else {
      setIndexerUrl(getDefaultRgbL1Indexer(draft));
      setTransportEndpoints(getDefaultRgbL1Proxy(draft));
    }
  }, [draft, account.network, activeEndpoints]);

  const onCurrent = account.configured && draft === account.network;
  const label = getAccountNetworkLabel(draft, "RGB_L1");
  const activeLabel = getAccountNetworkLabel(account.network, "RGB_L1");

  const defaultIndexer = getDefaultRgbL1Indexer(draft);
  const defaultProxy = getDefaultRgbL1Proxy(draft);
  const currentStoredIndexer =
    onCurrent && activeEndpoints ? activeEndpoints.indexer : defaultIndexer;
  const currentStoredProxy =
    onCurrent && activeEndpoints ? activeEndpoints.proxies.join(", ") : defaultProxy;

  const endpointsDirty =
    indexerUrl.trim() !== currentStoredIndexer.trim() ||
    transportEndpoints.trim() !== currentStoredProxy.trim();
  const hasCustomEndpoints =
    indexerUrl.trim() !== defaultIndexer || transportEndpoints.trim() !== defaultProxy;

  const applyConnection = async () => {
    const indexer = indexerUrl.trim();
    if (!indexer) {
      toast({
        title: "Indexer URL required",
        description: "Enter an Esplora indexer URL (REST) to connect RGB on-chain.",
        variant: "destructive",
      });
      return;
    }

    const proxies = transportEndpoints
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (proxies.length === 0) {
      toast({
        title: "Connection failed",
        description: `Enter at least one RGB proxy, such as ${defaultProxy}.`,
        variant: "destructive",
      });
      return;
    }
    if (proxies.some(isLegacyRgbL1Proxy)) {
      toast({
        title: "Connection failed",
        description: `That proxy speaks RGB proxy protocol 0.2, which this wallet no longer uses. Use a 1.0 proxy such as ${defaultProxy}.`,
        variant: "destructive",
      });
      return;
    }

    if (draft === "mainnet" && (await readRgbMainnetAck()) === null) {
      const accepted = await confirmAction(RGB_MAINNET_RISK_TEXT, {
        title: RGB_MAINNET_RISK_TITLE,
        confirmLabel: "I accept the risks",
      });
      if (!accepted) return;
      await acceptRgbMainnetRisk();
    }

    try {
      await ensureOriginsPermission([indexer]);
      await connectRgbL1(indexer, { network: draft, transportEndpoints: proxies });
      toast({ title: "Connected!", description: `RGB is on ${label}.` });
      setShowEndpoints(false);
      setExpanded(false);
    } catch (error) {
      const inconsistent = isRgbL1InconsistentError(error);
      toast({
        title: "Connection failed",
        description: inconsistent
          ? "This wallet's saved RGB data disagrees with the chain. Open the endpoints page to repair it."
          : (error instanceof Error && error.message) ||
            "Could not reach the indexer. Check the URL and network.",
        variant: "destructive",
      });
      if (inconsistent) setCurrentView("settings-account-rgb-l1");
    }
  };

  return (
    <section
      aria-labelledby="rgb-network-heading"
      className="overflow-hidden rounded-2xl border border-white/[0.08] bg-card/80"
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls="rgb-network-panel"
        onClick={() => setExpanded((open) => !open)}
        className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/50 focus-visible:outline-primary"
      >
        <h2
          id="rgb-network-heading"
          className="flex items-center gap-2 text-xs font-semibold text-foreground"
        >
          <Icon name="hub" size="xs" aria-hidden="true" className="text-primary" />
          Network
        </h2>
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full",
              account.connected
                ? account.network === "mainnet"
                  ? "bg-success"
                  : "bg-warning"
                : "bg-muted-foreground",
            )}
          />
          <span
            className={cn(
              "text-xs font-semibold",
              account.connected
                ? account.network === "mainnet"
                  ? "text-success"
                  : "text-warning"
                : "text-muted-foreground",
            )}
          >
            {activeLabel}
          </span>
          <Icon
            name="expand_more"
            size="xs"
            aria-hidden="true"
            className={cn("text-muted-foreground transition-transform", expanded && "rotate-180")}
          />
        </span>
      </button>

      <div
        id="rgb-network-panel"
        hidden={!expanded}
        className="space-y-2.5 border-t border-white/[0.06] p-2.5"
      >
        {expanded && (
          <>
            {/* Direct 1-level network selector: every network is 1 tap away */}
            <div role="radiogroup" aria-label="Network" className="flex flex-wrap gap-1.5">
              {ORDERED_RGB_L1_NETWORKS.map((net) => {
                const selected = draft === net;
                const isMain = net === "mainnet";
                return (
                  <button
                    key={net}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={isConnecting}
                    onClick={() => setDraft(net)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-xxs font-bold transition-colors focus-visible:outline-primary disabled:opacity-50",
                      selected
                        ? isMain
                          ? "border-success/40 bg-success/15 text-success"
                          : "border-warning/40 bg-warning/15 text-warning"
                        : "border-white/[0.08] bg-background/50 text-muted-foreground hover:border-white/[0.16] hover:text-foreground",
                    )}
                  >
                    {getAccountNetworkLabel(net, "RGB_L1")}
                  </button>
                );
              })}
            </div>

            <RgbNetworkRules network={draft} />

            {/* Inline editable Bitcoin indexer & RGB proxy */}
            <div className="overflow-hidden rounded-xl border border-white/[0.06] bg-background/40">
              <button
                type="button"
                aria-expanded={showEndpoints}
                aria-controls="rgb-endpoints-editor"
                onClick={() => setShowEndpoints((open) => !open)}
                className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline-primary"
              >
                <div className="min-w-0 space-y-0.5 text-xxs">
                  <div className="flex items-center gap-1.5 font-semibold text-foreground">
                    <span>Indexer</span>
                    <span className="text-muted-foreground">·</span>
                    <span>RGB proxy</span>
                  </div>
                  <div className="truncate font-mono text-muted-foreground">
                    {endpointHost(indexerUrl)} ·{" "}
                    {endpointHost(transportEndpoints.split(",")[0] ?? "")}
                  </div>
                </div>
                <Icon
                  name="expand_more"
                  size="xs"
                  aria-hidden="true"
                  className={cn(
                    "shrink-0 text-muted-foreground transition-transform",
                    showEndpoints && "rotate-180",
                  )}
                />
              </button>

              {showEndpoints && (
                <div
                  id="rgb-endpoints-editor"
                  className="space-y-2.5 border-t border-white/[0.06] px-2.5 py-2.5"
                >
                  <div className="space-y-1">
                    <Label htmlFor="rgb-inline-indexer" className="text-xxs text-muted-foreground">
                      Indexer URL
                    </Label>
                    <Input
                      id="rgb-inline-indexer"
                      disabled={isConnecting}
                      value={indexerUrl}
                      onChange={(e) => setIndexerUrl(e.target.value)}
                      placeholder={defaultIndexer}
                      autoComplete="off"
                      spellCheck={false}
                      className="h-9 font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="rgb-inline-proxy" className="text-xxs text-muted-foreground">
                      RGB proxy
                    </Label>
                    <Input
                      id="rgb-inline-proxy"
                      disabled={isConnecting}
                      value={transportEndpoints}
                      onChange={(e) => setTransportEndpoints(e.target.value)}
                      placeholder={defaultProxy}
                      autoComplete="off"
                      spellCheck={false}
                      className="h-9 font-mono text-xs"
                    />
                  </div>
                  {hasCustomEndpoints && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isConnecting}
                      onClick={() => {
                        setIndexerUrl(defaultIndexer);
                        setTransportEndpoints(defaultProxy);
                      }}
                      className="h-8 px-2 text-xs"
                    >
                      <Icon name="restore" size="xs" />
                      Reset to default
                    </Button>
                  )}
                </div>
              )}
            </div>

            {(!onCurrent || endpointsDirty) && (
              <Button
                className="w-full"
                disabled={isConnecting}
                onClick={() => void applyConnection()}
              >
                {isConnecting
                  ? "Connecting…"
                  : !onCurrent
                    ? account.configured
                      ? `Switch to ${label}`
                      : `Connect on ${label}`
                    : "Reconnect"}
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** What the chosen network means for the user's funds. */
export function RgbNetworkRules({ network }: { network: WalletAccountNetwork }) {
  const usdtId = usdtRgbContractId(network);
  if (network === "mainnet") {
    return (
      <div
        role="note"
        data-testid="rgb-mainnet-rules"
        className="space-y-1.5 rounded-xl border border-warning/20 bg-warning/[0.08] px-2.5 py-2 text-xxs leading-relaxed text-warning"
      >
        <p className="font-semibold">Mainnet · reckless mode</p>
        <p>
          You are solely responsible for these funds and their backups. RGB assets are lost with
          this wallet's data unless it is backed up: turn on the RGB backup.
        </p>
        {usdtId && <UsdtContractRow id={usdtId} label="Official USDT contract" />}
      </div>
    );
  }
  return (
    <div
      role="note"
      className="space-y-1.5 rounded-xl bg-background/45 px-2.5 py-2 text-xxs text-muted-foreground"
    >
      <p>Test network: its coins and assets have no value.</p>
      {usdtId && <UsdtContractRow id={usdtId} label="Test USDT contract" />}
    </div>
  );
}

/** The USDT contract ID, shortened, with a copy button to check it against an asset. */
function UsdtContractRow({ id, label }: { id: string; label: string }) {
  const { toast } = useToast();
  const short = `${id.slice(0, 13)}…${id.slice(-7)}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      toast({ title: "Copied" });
    } catch {
      toast({ title: "Could not copy", variant: "destructive" });
    }
  };
  return (
    <div className="flex items-center gap-2 border-t border-white/[0.06] pt-1.5">
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 flex-1 truncate text-right font-mono text-xxs" title={id}>
        {short}
      </span>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label="Copy contract ID"
        className="shrink-0 rounded p-0.5 hover:bg-white/10 focus-visible:outline-primary"
      >
        <Icon name="content_copy" size="xs" aria-hidden="true" />
      </button>
    </div>
  );
}
