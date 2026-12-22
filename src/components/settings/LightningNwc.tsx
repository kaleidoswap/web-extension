import { useEffect, useRef, useState } from "react";
import {
  AlertBanner,
  Button,
  cn,
  Icon,
  Input,
  Label,
  PageHeader,
  ScrollArea,
  useToast,
} from "kaleido-ui";
import {
  lightningLndConnect,
  lightningLndDisconnect,
  lightningNwcConnect,
  lightningNwcDisconnect,
  lightningNwcGetStatus,
  selectExternalLightningNode,
  type LightningNwcStatusView,
} from "@/lib/runtime/background-api-protocol";
import { ensureOriginPermission } from "@/lib/runtime/host-permissions";
import { useWalletStore } from "@/store/wallet-store";
import { getCurrentLanguage } from "@/i18n";
import { translateStaticText } from "@/i18n/static/runtime";
import { confirmAction } from "@/lib/confirm-action";

const EMPTY_STATUS: LightningNwcStatusView = {
  configured: false,
  connected: false,
  selectedConnected: false,
  selectedNode: null,
  selectionIssue: null,
  rlnConfigured: false,
  nwcConfigured: false,
  lndConfigured: false,
};

function translatedConfirm(message: string): Promise<boolean> {
  return confirmAction(translateStaticText(message, getCurrentLanguage()));
}

type NodeTypeId = "rln" | "lnd" | "cln" | "ldk" | "nwc";

const NODE_TYPE_OPTIONS: Array<{
  id: NodeTypeId;
  label: string;
  description: string;
  comingSoon?: boolean;
}> = [
  { id: "rln", label: "RGB Lightning node", description: "Your own node, with RGB assets" },
  { id: "lnd", label: "LND", description: "Direct connection over its REST API" },
  { id: "cln", label: "Core Lightning", description: "Coming soon", comingSoon: true },
  { id: "ldk", label: "LDK", description: "Coming soon", comingSoon: true },
  { id: "nwc", label: "Nostr Wallet Connect", description: "Any NWC-compatible wallet" },
];

export function LightningNwc() {
  const closeNetworkSettings = useWalletStore((state) => state.closeNetworkSettings);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const { toast } = useToast();
  const [status, setStatus] = useState<LightningNwcStatusView>(EMPTY_STATUS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [hasNwcInput, setHasNwcInput] = useState(false);
  const [hasLndInputs, setHasLndInputs] = useState(false);
  const nwcUriRef = useRef<HTMLInputElement | null>(null);
  const lndUrlRef = useRef<HTMLInputElement | null>(null);
  const lndMacaroonRef = useRef<HTMLTextAreaElement | null>(null);
  // "Connect new Lightning node" — an unconfigured node type's connect form
  // only shows once the user has explicitly opted into it here, rather than
  // every not-yet-configured type sitting expanded on the screen at once.
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [revealLnd, setRevealLnd] = useState(false);
  const [revealNwc, setRevealNwc] = useState(false);

  const handlePickNodeType = (id: NodeTypeId) => {
    if (id === "cln" || id === "ldk") return;
    setShowAddMenu(false);
    if (id === "rln") {
      setCurrentView("settings-rgb-node");
      return;
    }
    if (id === "lnd") setRevealLnd(true);
    if (id === "nwc") setRevealNwc(true);
  };

  const refreshStatus = async () => {
    const next = await lightningNwcGetStatus().catch(() => EMPTY_STATUS);
    setStatus(next);
    return next;
  };

  useEffect(() => {
    let active = true;
    lightningNwcGetStatus()
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch(() => {
        if (active) setStatus(EMPTY_STATUS);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const syncLndReady = () => {
    setHasLndInputs(
      Boolean(lndUrlRef.current?.value.trim() && lndMacaroonRef.current?.value.trim()),
    );
  };

  const runSwitch = async (target: "rln" | "nwc" | "lnd") => {
    const changingProvider = status.selectedNode !== null && status.selectedNode !== target;
    const resolvingConflict = status.selectionIssue === "conflict";
    if (
      (changingProvider || resolvingConflict) &&
      !(await translatedConfirm(
        target === "rln"
          ? "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active."
          : target === "nwc"
            ? "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active."
            : "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
      ))
    ) {
      return;
    }

    setBusy(true);
    try {
      const next = await selectExternalLightningNode(target);
      setStatus(next);
      toast({ title: "Lightning node switched" });
    } catch {
      await refreshStatus();
      toast({
        title: "Switch failed",
        description:
          "The previous Lightning node remains selected. Check that the target node is online.",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async () => {
    const connectionUri = nwcUriRef.current?.value.trim() ?? "";
    if (!connectionUri) {
      toast({ title: "Connection string required", variant: "destructive" });
      return;
    }
    const needsSwitch =
      status.selectedNode === "rln" ||
      status.selectedNode === "lnd" ||
      status.selectionIssue === "conflict";
    if (
      needsSwitch &&
      !(await translatedConfirm(
        "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.",
      ))
    ) {
      return;
    }

    setBusy(true);
    try {
      const next = await lightningNwcConnect(connectionUri.trim(), {
        switchExternalNode: needsSwitch,
      });
      setStatus(next);
      if (nwcUriRef.current) nwcUriRef.current.value = "";
      setHasNwcInput(false);
      toast({ title: "Lightning wallet connected" });
    } catch {
      await refreshStatus();
      toast({
        title: "Connection failed",
        description:
          "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleForgetNwc = async () => {
    if (
      !(await translatedConfirm(
        "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.",
      ))
    ) {
      return;
    }
    setBusy(true);
    try {
      const next = await lightningNwcDisconnect();
      setStatus(next);
      if (nwcUriRef.current) nwcUriRef.current.value = "";
      setHasNwcInput(false);
      setRevealNwc(false);
      toast({ title: "Lightning wallet forgotten" });
    } catch {
      toast({ title: "Disconnect failed", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const handleLndConnect = async () => {
    const baseUrl = lndUrlRef.current?.value.trim() ?? "";
    const macaroon = lndMacaroonRef.current?.value.trim() ?? "";
    if (!baseUrl || !macaroon) {
      toast({ title: "LND URL and macaroon are required", variant: "destructive" });
      return;
    }
    const needsSwitch =
      status.selectedNode === "rln" ||
      status.selectedNode === "nwc" ||
      status.selectionIssue === "conflict";
    if (
      needsSwitch &&
      !(await translatedConfirm(
        "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
      ))
    ) {
      return;
    }

    setBusy(true);
    try {
      await ensureOriginPermission(baseUrl);
      const next = needsSwitch
        ? await lightningLndConnect({ baseUrl, macaroon }, { switchExternalNode: true })
        : await lightningLndConnect({ baseUrl, macaroon });
      setStatus(next);
      if (lndUrlRef.current) lndUrlRef.current.value = "";
      if (lndMacaroonRef.current) lndMacaroonRef.current.value = "";
      setHasLndInputs(false);
      toast({ title: "Direct LND node connected" });
    } catch {
      await refreshStatus();
      toast({
        title: "Connection failed",
        description:
          "Check the LND HTTPS URL, host permission, trusted endpoint certificate, macaroon, and Bitcoin network.",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleForgetLnd = async () => {
    if (
      !(await translatedConfirm(
        "Forget this direct LND node? This permanently removes the saved macaroon.",
      ))
    ) {
      return;
    }
    setBusy(true);
    try {
      const next = await lightningLndDisconnect();
      setStatus(next);
      if (lndUrlRef.current) lndUrlRef.current.value = "";
      if (lndMacaroonRef.current) lndMacaroonRef.current.value = "";
      setHasLndInputs(false);
      setRevealLnd(false);
      toast({ title: "Direct LND node forgotten" });
    } catch {
      toast({ title: "Disconnect failed", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const activeLabel = loading
    ? "Loading…"
    : status.selectionIssue === "conflict"
      ? "Choose one node"
      : status.selectedNode === "rln"
        ? status.selectedConnected
          ? "RGB Lightning node · connected"
          : "RGB Lightning node · offline"
        : status.selectedNode === "lnd"
          ? status.selectedConnected
            ? "Direct LND node · connected"
            : "Direct LND node · offline"
          : status.selectedNode === "nwc"
            ? status.selectedConnected
              ? "Lightning wallet · connected"
              : "Lightning wallet · offline"
            : "No node selected";

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Lightning" onBack={() => closeNetworkSettings("settings")} />
      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-5">
          <div className="rounded-2xl bg-card p-5 space-y-2">
            <div className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-xl bg-primary/15 text-primary">
                <Icon name="bolt" className="size-6" />
              </span>
              <div>
                <p className="text-sm font-bold">External Lightning balance</p>
                <p className="text-xs text-muted-foreground">{activeLabel}</p>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Choose one external node. Only the selected node can receive, pay, or contribute to
              your portfolio. Switching keeps the other node&apos;s saved credentials.
            </p>
          </div>

          {status.selectionIssue && (
            <AlertBanner variant="warning">
              <span>
                <strong>Lightning node selection required.</strong>{" "}
                {status.selectionIssue === "conflict"
                  ? "Both node types were found after an upgrade. Neither is active or counted until you choose one below."
                  : "The selected node no longer has saved settings. Choose or configure a node below."}
              </span>
            </AlertBanner>
          )}

          <section className="space-y-3 rounded-2xl bg-card p-4">
            <Button
              variant={showAddMenu ? "secondary" : "cta"}
              className="w-full"
              disabled={busy || loading}
              onClick={() => setShowAddMenu((value) => !value)}
            >
              <Icon name={showAddMenu ? "close" : "add"} className="mr-1.5 size-4" />
              {showAddMenu ? "Cancel" : "Connect new Lightning node"}
            </Button>
            {showAddMenu && (
              <div className="grid grid-cols-2 gap-2">
                {NODE_TYPE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    disabled={option.comingSoon}
                    onClick={() => handlePickNodeType(option.id)}
                    className={cn(
                      "flex flex-col items-start gap-0.5 rounded-xl px-3 py-2.5 text-left transition-all",
                      option.comingSoon
                        ? "cursor-not-allowed bg-white/3 opacity-50"
                        : "bg-white/5 hover:bg-white/8 active:scale-[0.98]",
                    )}
                  >
                    <span className="text-xs font-bold">{option.label}</span>
                    <span className="text-xxs text-muted-foreground">{option.description}</span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {status.rlnConfigured && (
            <section className="space-y-3 rounded-2xl bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-bold">RGB Lightning node</p>
                  <p className="mt-1 text-xs text-muted-foreground">Settings saved</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Selecting the RGB Lightning node disconnects the node-less RGB connection while
                    it is active.
                  </p>
                </div>
                {status.selectedNode === "rln" && !status.selectionIssue && (
                  <span className="rounded-full bg-primary/15 px-2 py-1 text-xxs font-bold text-primary">
                    Selected
                  </span>
                )}
              </div>
              <Button
                variant="secondary"
                className="w-full"
                disabled={
                  busy || loading || (status.selectedNode === "rln" && status.selectedConnected)
                }
                onClick={() => void runSwitch("rln")}
              >
                {status.selectedNode === "rln"
                  ? status.selectedConnected
                    ? "Selected"
                    : "Reconnect"
                  : "Use this node"}
              </Button>
            </section>
          )}

          {(status.lndConfigured || revealLnd) && (
            <section className="space-y-3 rounded-2xl bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-bold">Direct LND node</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {status.lndConfigured ? "HTTPS + macaroon saved" : "Not configured"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Uses your node&apos;s REST API over HTTPS with a restricted macaroon. Exact host
                    permission is requested before the first connection attempt.
                  </p>
                </div>
                {status.selectedNode === "lnd" && !status.selectionIssue && (
                  <span className="rounded-full bg-primary/15 px-2 py-1 text-xxs font-bold text-primary">
                    Selected
                  </span>
                )}
              </div>

              {status.lndConfigured && status.selectedNode !== "lnd" && (
                <Button
                  variant="secondary"
                  className="w-full"
                  disabled={busy || loading}
                  onClick={() => void runSwitch("lnd")}
                >
                  Use this node
                </Button>
              )}

              {status.lndConfigured &&
                status.selectedNode === "lnd" &&
                !status.selectedConnected && (
                  <Button
                    variant="secondary"
                    className="w-full"
                    disabled={busy || loading}
                    onClick={() => void runSwitch("lnd")}
                  >
                    Reconnect
                  </Button>
                )}

              {!status.lndConfigured && (
                <div className="space-y-2">
                  <Label htmlFor="lightning-lnd-url">LND REST HTTPS URL</Label>
                  <Input
                    id="lightning-lnd-url"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="https://lnd.example:8080"
                    disabled={busy || loading}
                    ref={lndUrlRef}
                    onInput={syncLndReady}
                  />
                  <Label htmlFor="lightning-lnd-macaroon">Restricted macaroon</Label>
                  <textarea
                    id="lightning-lnd-macaroon"
                    className="min-h-24 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="hex macaroon"
                    disabled={busy || loading}
                    ref={lndMacaroonRef}
                    onInput={syncLndReady}
                  />
                  <p className="text-xs text-muted-foreground">
                    Use a restricted macaroon only. It is encrypted before being saved and is never
                    shown again. The HTTPS endpoint certificate must already be trusted by your
                    browser or OS. Import a locally self-signed LND certificate outside the
                    extension.
                  </p>
                  <Button
                    variant="cta"
                    className="w-full"
                    onClick={handleLndConnect}
                    disabled={busy || loading || !hasLndInputs}
                  >
                    {busy ? "Connecting…" : "Connect direct LND"}
                  </Button>
                </div>
              )}

              {status.lndConfigured && (
                <div className="space-y-2">
                  <p className="text-xs leading-relaxed text-warning">
                    Forgetting removes this encrypted LND macaroon. Switching nodes does not.
                  </p>
                  <Button
                    variant="danger-subtle"
                    className="w-full"
                    onClick={handleForgetLnd}
                    disabled={busy || loading}
                  >
                    Forget direct LND node
                  </Button>
                </div>
              )}
            </section>
          )}

          {(status.nwcConfigured || revealNwc) && (
            <section className="space-y-3 rounded-2xl bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-bold">Lightning wallet</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {status.nwcConfigured ? "NWC connection saved" : "Not configured"}
                  </p>
                </div>
                {status.selectedNode === "nwc" && !status.selectionIssue && (
                  <span className="rounded-full bg-primary/15 px-2 py-1 text-xxs font-bold text-primary">
                    Selected
                  </span>
                )}
              </div>

              {status.nwcConfigured && status.selectedNode !== "nwc" && (
                <Button
                  variant="secondary"
                  className="w-full"
                  disabled={busy || loading}
                  onClick={() => void runSwitch("nwc")}
                >
                  Use this node
                </Button>
              )}

              {status.nwcConfigured &&
                status.selectedNode === "nwc" &&
                !status.selectedConnected && (
                  <Button
                    variant="secondary"
                    className="w-full"
                    disabled={busy || loading}
                    onClick={() => void runSwitch("nwc")}
                  >
                    Reconnect
                  </Button>
                )}

              {!status.nwcConfigured && (
                <div className="space-y-2">
                  <Label htmlFor="lightning-nwc-uri">NWC connection URI</Label>
                  <Input
                    id="lightning-nwc-uri"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="nostr+walletconnect://…"
                    disabled={busy || loading}
                    ref={nwcUriRef}
                    onInput={(event) => setHasNwcInput(Boolean(event.currentTarget.value.trim()))}
                  />
                  <p className="text-xs text-muted-foreground">
                    Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before
                    being saved and is never shown again.
                  </p>
                  <Button
                    variant="cta"
                    className="w-full"
                    onClick={handleConnect}
                    disabled={busy || loading || !hasNwcInput}
                  >
                    {busy ? "Connecting…" : "Connect"}
                  </Button>
                </div>
              )}

              {status.nwcConfigured && (
                <div className="space-y-2">
                  <p className="text-xs leading-relaxed text-warning">
                    Forgetting removes this encrypted NWC connection. Switching nodes does not.
                  </p>
                  <Button
                    variant="danger-subtle"
                    className="w-full"
                    onClick={handleForgetNwc}
                    disabled={busy || loading}
                  >
                    Forget Lightning wallet
                  </Button>
                </div>
              )}
            </section>
          )}
        </main>
      </ScrollArea>
    </div>
  );
}
