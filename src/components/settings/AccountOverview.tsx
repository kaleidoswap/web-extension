import { useState, type ReactNode } from "react";
import {
  ArkadeNetworkIcon,
  cn,
  Icon,
  LightningNetworkIcon,
  LiquidNetworkIcon,
  NostrNetworkIcon,
  RgbNetworkIcon,
  SparkNetworkIcon,
} from "kaleido-ui";
import { BarkIcon } from "@/components/shared/BarkIcon";
import { useLightningNwcPortfolio } from "@/hooks/use-lightning-nwc-portfolio";
import { getAccountNetworkLabel } from "@/lib/wallet/networks";
import { getRgbStatus } from "@/lib/wallet/rgb-status";
import { ACCOUNT_META } from "@/lib/wallet/routing";
import { useWalletStore } from "@/store/wallet-store";

const WALLET_ROWS = {
  SPARK: {
    icon: <SparkNetworkIcon alt="" className="size-4" />,
    tint: "from-info/15",
    view: "settings-account-spark",
  },
  ARKADE: {
    icon: <ArkadeNetworkIcon alt="" className="size-5" />,
    tint: "from-network-arkade/15",
    view: "settings-account-arkade",
  },
  LIQUID: {
    icon: <LiquidNetworkIcon alt="" className="size-5" />,
    tint: "from-network-liquid/15",
    view: "settings-account-liquid",
  },
  BARK: {
    icon: <BarkIcon className="size-4" />,
    tint: "from-network-arkade/15",
    view: "settings-account-bark",
  },
} as const;

type Row = {
  id: string;
  title: string;
  icon: ReactNode;
  accent: string;
  tint: string;
  status: string;
  network?: string | null;
  onOpen: () => void;
};

function walletStatus(connected: boolean, configured: boolean) {
  return connected ? "Connected" : configured ? "Offline" : "Not configured";
}

export function AccountOverview() {
  const [expanded, setExpanded] = useState(false);
  const accounts = useWalletStore((s) => s.accounts);
  const nostrPublicKey = useWalletStore((s) => s.nostrPublicKey);
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const openNetworkSettings = useWalletStore((s) => s.openNetworkSettings);
  const lightning = useLightningNwcPortfolio({ refreshInterval: 0 });
  const node = lightning.status;
  const rgb = getRgbStatus(accounts);
  const configuredRgb = [accounts.RGB_L1, accounts.RGB].filter((account) => account.configured);
  const rgbNetwork =
    rgb.networkLabel ??
    (configuredRgb.length === 1
      ? getAccountNetworkLabel(configuredRgb[0].network, configuredRgb[0].id)
      : null);

  function walletRow(id: keyof typeof WALLET_ROWS): Row {
    const account = accounts[id];
    const meta = ACCOUNT_META[id];
    const target = WALLET_ROWS[id];
    return {
      id: id.toLowerCase(),
      title: meta.title,
      icon: target.icon,
      accent: cn(meta.accentBg, meta.accentText),
      tint: target.tint,
      status:
        account.status === "connecting"
          ? "Connecting"
          : walletStatus(account.connected, account.configured),
      network: getAccountNetworkLabel(account.network, id),
      onOpen: () => setCurrentView(target.view),
    };
  }

  const selectedNode = node?.selectedNode;
  // For an external node its reported chain name is authoritative, including public signet.
  const nodeNetwork =
    selectedNode === "rln" ? getAccountNetworkLabel(accounts.RGB.network, "RGB") : node?.network;
  const nodeStatus = lightning.statusUnavailable
    ? "Unavailable"
    : node?.selectionIssue === "conflict"
      ? "Choose one node"
      : node
        ? walletStatus(node.selectedConnected, Boolean(selectedNode))
        : lightning.isLoading
          ? "Loading"
          : "Unavailable";

  const rows: Row[] = [
    walletRow("SPARK"),
    walletRow("ARKADE"),
    {
      id: "rgb",
      title: "RGB",
      icon: <RgbNetworkIcon alt="" className="size-5" />,
      accent: "bg-danger/10",
      tint: "from-primary/15",
      status:
        rgb.state === "ready"
          ? "Connected"
          : rgb.state === "offline"
            ? "Offline"
            : "Not configured",
      network: rgbNetwork,
      onOpen: () => setCurrentView("settings-account-rgb"),
    },
    walletRow("LIQUID"),
    walletRow("BARK"),
    {
      id: "lightning",
      title: "Lightning Node",
      icon: <LightningNetworkIcon alt="" className="size-4" />,
      accent: "bg-network-lightning/10",
      tint: "from-network-lightning/15",
      status: nodeStatus,
      network: nodeNetwork ? nodeNetwork.charAt(0).toUpperCase() + nodeNetwork.slice(1) : null,
      onOpen: () => openNetworkSettings("settings-lightning-nwc"),
    },
    {
      id: "nostr",
      title: "Nostr",
      icon: <NostrNetworkIcon alt="" className="size-5" />,
      accent: "bg-network-arkade/10",
      tint: "from-network-arkade/15",
      status: nostrPublicKey ? "Ready" : "Not configured",
      onOpen: () => setCurrentView("settings-nostr"),
    },
  ];

  const quickRows = rows.filter(
    (row) =>
      row.network &&
      (row.status === "Connected" || row.status === "Connecting") &&
      (row.id === "spark" || row.id === "arkade" || row.id === "rgb" || row.id === "liquid"),
  );

  return (
    <section
      aria-labelledby="account-settings-title"
      className="overflow-hidden rounded-2xl border border-white/[0.08] bg-card/80"
    >
      <h2>
        <button
          id="account-settings-title"
          type="button"
          data-testid="settings-accounts-toggle"
          aria-expanded={expanded}
          aria-controls="settings-account-list"
          onClick={() => setExpanded((open) => !open)}
          // Open, the header sits on top of the list: square bottom corners so
          // the hover fill meets the first row instead of curving away from it.
          className={cn(
            "flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left text-sm font-semibold hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
            expanded || quickRows.length > 0 ? "rounded-t-2xl rounded-b-none" : "rounded-2xl",
          )}
        >
          <span className="min-w-0 flex-1">Accounts</span>
          <span aria-hidden="true" className="flex shrink-0 -space-x-1">
            {rows.map((row) => (
              <span
                key={row.id}
                className={cn(
                  "flex size-5 items-center justify-center rounded-full bg-card ring-1 ring-card [&>*]:size-3.5",
                  row.accent,
                )}
              >
                {row.icon}
              </span>
            ))}
          </span>
          <span aria-hidden="true">
            <Icon name={expanded ? "expand_less" : "expand_more"} size="sm" />
          </span>
        </button>
      </h2>
      {!expanded && quickRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] px-3 py-2.5">
          {quickRows.map((row) => {
            const isMainnet = row.network?.toLowerCase() === "mainnet";
            return (
              <button
                key={row.id}
                type="button"
                onClick={row.onOpen}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xxs font-semibold transition-colors hover:brightness-110 focus-visible:outline-2 focus-visible:outline-primary",
                  isMainnet
                    ? "border-success/30 bg-success/10 text-success"
                    : "border-warning/30 bg-warning/10 text-warning",
                )}
              >
                <span
                  aria-hidden="true"
                  className="flex size-3.5 items-center justify-center [&>*]:size-3.5"
                >
                  {row.icon}
                </span>
                <span className="text-foreground">{row.title}</span>
                <span>·</span>
                <span>{row.network}</span>
              </button>
            );
          })}
        </div>
      )}
      <div hidden={!expanded} id="settings-account-list">
        {rows.map((row) => (
          <button
            key={row.id}
            type="button"
            data-testid={`settings-protocol-${row.id}`}
            onClick={row.onOpen}
            className={cn(
              "flex min-h-11 w-full items-center gap-2 border-t border-border/50 bg-gradient-to-r to-transparent px-3 py-1 text-left transition-colors hover:bg-card focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
              row.tint,
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full shadow-inner",
                row.accent,
              )}
            >
              {row.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium leading-tight text-foreground">
                {row.title}
              </span>
              {row.network && (
                <span className="mt-0.5 block break-words text-xs leading-tight text-muted-foreground">
                  {row.network}
                </span>
              )}
            </span>
            <span
              className={cn(
                "max-w-[40%] rounded-full px-2 py-0.5 text-center text-xs leading-tight",
                row.status === "Connected" || row.status === "Ready"
                  ? "bg-success/10 text-success"
                  : row.status === "Offline" || row.status === "Unavailable"
                    ? "bg-warning/10 text-warning"
                    : "bg-white/5 text-muted-foreground",
              )}
            >
              {row.status}
            </span>
            <span aria-hidden="true">
              <Icon name="chevron_right" size="sm" className="text-muted-foreground" />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
