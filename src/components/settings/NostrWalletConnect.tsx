import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { useWalletStore } from "@/store/wallet-store";
import { Button, Icon, Input, Label, PageHeader, QrCode, ScrollArea, useToast } from "kaleido-ui";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  NostrDappActivityEntry,
  NwcConnectionView,
} from "@/lib/runtime/background-api-protocol";
import { DEFAULT_NOSTR_RELAYS } from "@/protocols/nostr/nostr";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";
import { useCallback, useEffect, useMemo, useState } from "react";

const DEFAULT_NWC_RELAY = DEFAULT_NOSTR_RELAYS[0] ?? "wss://relay.kaleidoswap.com";

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortKey(value: string): string {
  if (!value) return "Unknown";
  if (value.length <= 20) return value;
  return `${value.slice(0, 10)}...${value.slice(-8)}`;
}

function relayLabel(relay: string): string {
  try {
    return new URL(relay).host;
  } catch {
    return relay;
  }
}

function isRelayUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "wss:" || url.protocol === "ws:";
  } catch {
    return false;
  }
}

function activityTitle(type: NostrDappActivityEntry["type"]): string {
  switch (type) {
    case "zap_request_signed":
      return "Zap request signed";
    case "nwc_payment_prompted":
      return "Payment prompt shown";
    case "nwc_payment_paid":
      return "Payment paid";
    case "nwc_payment_failed":
      return "Payment failed";
    case "nwc_payment_cancelled":
      return "Payment cancelled";
  }
}

function activityTone(type: NostrDappActivityEntry["type"]): string {
  if (type === "nwc_payment_paid") return "text-success";
  if (type === "nwc_payment_failed" || type === "nwc_payment_cancelled") return "text-danger";
  if (type === "zap_request_signed") return "text-accent";
  return "text-muted-foreground";
}

function activitySubject(entry: NostrDappActivityEntry): string {
  return entry.origin || entry.label || entry.method || "Nostr app";
}

export function NostrWalletConnect() {
  const { goBack } = useWalletStore();
  const { toast } = useToast();
  const [connections, setConnections] = useState<NwcConnectionView[]>([]);
  const [activity, setActivity] = useState<NostrDappActivityEntry[]>([]);
  const [relayUrl, setRelayUrl] = useState<string>(DEFAULT_NWC_RELAY);
  const [generatedUri, setGeneratedUri] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);

  const trimmedRelayUrl = useMemo(() => relayUrl.trim(), [relayUrl]);
  const relayIsValid = useMemo(
    () => !trimmedRelayUrl || isRelayUrl(trimmedRelayUrl),
    [trimmedRelayUrl],
  );

  const refresh = useCallback(async () => {
    try {
      const [connectionResult, activityResult] = await Promise.all([
        backgroundApi.nwcGetConnections(),
        backgroundApi.nwcGetActivity(),
      ]);
      setConnections(connectionResult);
      setActivity(activityResult);
    } catch (err) {
      toast({
        title: "Failed to load NWC connections",
        description: (err as Error).message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Keep each connection's relay state current while the page is open.
  useEffect(() => {
    const timer = setInterval(() => {
      backgroundApi
        .nwcGetConnections()
        .then(setConnections)
        .catch(() => {});
    }, 10_000);
    return () => clearInterval(timer);
  }, []);

  const handleCreateConnection = async () => {
    if (!trimmedRelayUrl || !relayIsValid || pending) return;
    setPending("connect");
    try {
      // MV3 blocks relay WebSockets unless the matching HTTP(S) host
      // permission is active. Keep this inside the click handler so Chrome can
      // show its permission prompt under a live user gesture.
      await ensureOriginsPermission([trimmedRelayUrl], { timeoutMs: 15_000 });
      const result = await backgroundApi.nwcConnect(trimmedRelayUrl);
      setGeneratedUri(result.uri);
      await refresh();
      toast({ title: "NWC connection created" });
    } catch (err) {
      toast({
        title: "Connection creation failed",
        description: (err as Error).message,
        variant: "destructive",
      });
    } finally {
      setPending(null);
    }
  };

  const handleCopyUri = async () => {
    if (!generatedUri) return;
    try {
      await navigator.clipboard.writeText(generatedUri);
      toast({ title: "Connection URI copied" });
    } catch (err) {
      toast({
        title: "Copy failed",
        description: (err as Error).message,
        variant: "destructive",
      });
    }
  };

  const handleDisconnect = async (pubkey: string) => {
    if (pending) return;
    setPending(`disconnect:${pubkey}`);
    try {
      await backgroundApi.nwcDisconnect(pubkey);
      await refresh();
      toast({ title: "NWC disconnected" });
    } catch (err) {
      toast({
        title: "Disconnect failed",
        description: (err as Error).message,
        variant: "destructive",
      });
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Nostr Wallet Connect" onBack={() => goBack("settings-nostr")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-5">
          <section className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="nwc-relay">Relay URL</Label>
              <Input
                id="nwc-relay"
                value={relayUrl}
                onChange={(e) => setRelayUrl(e.target.value)}
                placeholder={DEFAULT_NWC_RELAY}
                spellCheck={false}
                autoCapitalize="none"
                className="font-mono text-xs"
              />
              {!relayIsValid && <p className="text-xs text-danger">Enter a ws:// or wss:// URL.</p>}
            </div>

            <Button
              className="w-full"
              onClick={handleCreateConnection}
              disabled={!trimmedRelayUrl || !relayIsValid || pending === "connect"}
            >
              <Icon name="add" className="text-icon-md" />
              Create Connection
            </Button>

            {generatedUri && (
              <div className="rounded-lg bg-card p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <Label>Pairing URI</Label>
                  <Button variant="ghost" size="sm" onClick={handleCopyUri}>
                    <Icon name="content_copy" className="text-icon-md" />
                  </Button>
                </div>
                {/* Scannable pairing — NWC clients are usually on another
                    device (mobile Nostr apps), so a QR beats copy/paste. */}
                <div className="flex justify-center">
                  <div className="rounded-xl bg-white p-3">
                    <QrCode value={generatedUri} size={176} logoSrc={qrNetworkLogo("nostr")} />
                  </div>
                </div>
                <p className="text-xs font-mono break-all text-muted-foreground">{generatedUri}</p>
              </div>
            )}
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
                Active Connections
              </h2>
              <Button variant="ghost" size="sm" onClick={refresh} disabled={loading || !!pending}>
                <Icon name="refresh" className="text-icon-md" />
              </Button>
            </div>

            {loading && (
              <div className="rounded-lg bg-card p-4 text-sm text-muted-foreground">Loading...</div>
            )}

            {!loading && connections.length === 0 && (
              <div className="rounded-lg bg-card p-5 text-center">
                <div className="mx-auto mb-3 size-10 rounded-full bg-muted flex items-center justify-center text-muted-foreground">
                  <Icon name="link" className="text-icon-lg" />
                </div>
                <p className="text-sm font-semibold">No active NWC connections</p>
              </div>
            )}

            {!loading &&
              connections.map((conn) => (
                <div key={conn.pubkey} className="rounded-lg bg-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-sm font-semibold text-foreground">
                        {relayLabel(conn.relay)}
                      </p>
                      {conn.status === "reconnecting" && (
                        <p
                          data-testid="nwc-connection-reconnecting"
                          className="text-xs font-semibold text-warning"
                        >
                          Reconnecting to relay…
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground font-mono break-all">
                        Service {shortKey(conn.pubkey)}
                      </p>
                      <p className="text-xs text-muted-foreground font-mono break-all">
                        Client {shortKey(conn.clientPubkey)}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Connected {formatDate(conn.connectedAt)}
                      </p>
                    </div>
                    <Button
                      variant="danger-subtle"
                      size="sm"
                      onClick={() => handleDisconnect(conn.pubkey)}
                      disabled={pending === `disconnect:${conn.pubkey}`}
                    >
                      <Icon name="delete" className="text-icon-md" />
                    </Button>
                  </div>
                </div>
              ))}
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
                Recent Activity
              </h2>
              <Button variant="ghost" size="sm" onClick={refresh} disabled={loading || !!pending}>
                <Icon name="refresh" className="text-icon-md" />
              </Button>
            </div>

            {!loading && activity.length === 0 && (
              <div className="rounded-lg bg-card p-4 text-sm text-muted-foreground">
                No Nostr wallet activity yet.
              </div>
            )}

            {activity.slice(0, 12).map((entry) => (
              <div key={entry.id} className="rounded-lg bg-card p-4 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className={`text-sm font-semibold ${activityTone(entry.type)}`}>
                      {activityTitle(entry.type)}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {activitySubject(entry)}
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground whitespace-nowrap">
                    {formatDate(entry.createdAt)}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                  {entry.amountSats !== undefined && (
                    <p>
                      Amount{" "}
                      <span className="text-foreground font-medium">{entry.amountSats} sats</span>
                    </p>
                  )}
                  {entry.method && (
                    <p>
                      Method <span className="text-foreground font-medium">{entry.method}</span>
                    </p>
                  )}
                  {entry.budget && (
                    <p>
                      Budget{" "}
                      <span className="text-foreground font-medium">
                        {entry.budget.reserved ? "silent" : "prompt"}
                      </span>
                    </p>
                  )}
                  {entry.zap && (
                    <p>
                      Zap{" "}
                      <span className="text-foreground font-mono">
                        {shortKey(entry.zap.requestId)}
                      </span>
                    </p>
                  )}
                </div>

                {entry.error && (
                  <p className="rounded-md bg-danger/10 px-3 py-2 text-xs text-danger">
                    {entry.error.code ? `${entry.error.code}: ` : ""}
                    {entry.error.message}
                  </p>
                )}

                {entry.result?.paymentHash && (
                  <p className="text-xs text-muted-foreground font-mono break-all">
                    Payment {shortKey(entry.result.paymentHash)}
                  </p>
                )}
              </div>
            ))}
          </section>
        </main>
      </ScrollArea>
    </div>
  );
}
