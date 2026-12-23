import { useEffect, useState } from "react";
import { Trans } from "react-i18next";
import { Button, Icon, Input, Label, PageHeader, ScrollArea, useToast } from "kaleido-ui";

import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { Nip46ClientView, Nip46SessionView } from "@/lib/runtime/background-api-protocol";
import { DEFAULT_NOSTR_RELAYS } from "@/protocols/nostr/nostr";
import { hasAllSitesPermission, ensureAllSitesPermission } from "@/lib/runtime/host-permissions";
import { ensureBunkerHostPermission } from "@/components/settings/nip46-helpers";

function shortenClientPubkey(pubkey: string): string {
  if (pubkey.length <= 20) return pubkey;
  return `${pubkey.slice(0, 10)}…${pubkey.slice(-8)}`;
}

/** Approved clients; a background without `clients` only reports pubkeys. */
function sessionClients(session: Nip46SessionView): Nip46ClientView[] {
  return (
    session.clients ??
    session.authorizedClientPubkeys.map((pubkey) => ({
      pubkey,
      npub: shortenClientPubkey(pubkey),
    }))
  );
}

/**
 * NIP-46 Nostr Connect (nsecBunker) — generate a `bunker://` connection string
 * so a remote Nostr client can request signatures from this wallet over a
 * relay. Each inbound sign request still prompts for confirmation.
 *
 * Only `bunker://` is offered here: per NIP-46 the signer generates bunker
 * strings, while `nostrconnect://` URIs are client-generated (the client mints
 * the secret and relays) — the wallet must never mint one of those.
 */
export function NostrConnect() {
  const { goBack } = useWalletStore();
  const { toast } = useToast();

  const [relayUrl, setRelayUrl] = useState<string>(DEFAULT_NOSTR_RELAYS[0] ?? "");
  const [session, setSession] = useState<Nip46SessionView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [allSitesGranted, setAllSitesGranted] = useState<boolean | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  // A connect replaces the single-use secret and adds a client: keep the
  // connection string and the client list current while the page is open.
  useEffect(() => {
    const timer = setInterval(() => {
      backgroundApi
        .nip46GetSession()
        .then(setSession)
        .catch(() => {});
    }, 5_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    backgroundApi
      .nip46GetSession()
      .then((s) => {
        setSession(s);
        if (s?.relay) setRelayUrl(s.relay);
      })
      .catch(() => {})
      .finally(() => setLoading(false));

    hasAllSitesPermission()
      .then(setAllSitesGranted)
      .catch(() => setAllSitesGranted(false));
  }, []);

  const handleAllowAllSites = async () => {
    const granted = await ensureAllSitesPermission();
    setAllSitesGranted(granted);
    if (granted) {
      toast({
        title: "Network access granted",
        description: "The relay can now stay reachable in the background.",
      });
    } else {
      toast({
        title: "Access not granted",
        description: "Without all-sites access the bunker may be unreachable.",
        variant: "destructive",
      });
    }
  };

  const handleGenerate = async () => {
    setBusy(true);
    try {
      // Relay WebSockets need the all-sites host permission (MV3). Request it on
      // the same click (a valid user gesture). If denied, still generate but the
      // bunker may be unreachable until the user allows all sites.
      const granted = await ensureBunkerHostPermission();
      setAllSitesGranted(granted);
      if (!granted) {
        toast({
          title: "Network access not granted",
          description: "Bunker may be unreachable until you allow all sites.",
          variant: "destructive",
        });
      }

      const res = await backgroundApi.nip46Generate(relayUrl.trim() || undefined);
      setSession(res.session);
      toast({
        title: "Bunker ready",
        description: "Share the connection string with your client.",
      });
    } catch (e) {
      toast({
        title: "Could not start signer",
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async () => {
    setBusy(true);
    try {
      await backgroundApi.nip46Disconnect();
      setSession(null);
      toast({ title: "Disconnected", description: "Bunker session revoked." });
    } catch (e) {
      toast({
        title: "Failed to revoke",
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeClient = async (clientPubkey: string) => {
    setRevoking(clientPubkey);
    try {
      const result = await backgroundApi.nip46RevokeClient(clientPubkey);
      if (!result.success) throw new Error();
      setSession(await backgroundApi.nip46GetSession());
      toast({ title: "Disconnected", description: "Client access revoked." });
    } catch (e) {
      toast({
        title: "Failed to revoke",
        description: e instanceof Error && e.message ? e.message : undefined,
        variant: "destructive",
      });
    } finally {
      setRevoking(null);
    }
  };

  const handleCopy = () => {
    if (!session) return;
    void navigator.clipboard.writeText(session.connectionUri);
    toast({ title: "Copied", description: "Connection string copied." });
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Nostr Connect (bunker)" onBack={() => goBack("settings-nostr")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          <div className="flex flex-col items-center py-4">
            <div className="size-16 rounded-full bg-primary/15 flex items-center justify-center mb-3 text-primary">
              <Icon name="key" className="text-icon-2xl text-primary" />
            </div>
            <h2 className="text-xl font-bold mb-1">Remote signing</h2>
            <p className="text-muted-foreground text-sm text-center max-w-xs">
              <Trans
                i18nKey="settings.nostrConnect.explainer"
                components={{ mono: <span className="font-mono" /> }}
              />
            </p>
          </div>

          {allSitesGranted === false && (
            <div className="rounded-xl bg-warning/10 p-4 space-y-3">
              <div className="flex items-start gap-3">
                <Icon name="warning" className="text-icon-xl text-warning shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-sm font-bold text-warning">Network access needed</p>
                  <p className="text-xs text-muted-foreground">
                    Remote signing connects to Nostr relays in the background. Chrome needs network
                    access to all sites for the relay connection to stay reachable.
                  </p>
                </div>
              </div>
              <Button
                variant="h1"
                onClick={handleAllowAllSites}
                disabled={busy}
                className="w-full flex items-center justify-center gap-2"
              >
                <Icon name="hub" className="text-icon-md" />
                Allow all sites
              </Button>
            </div>
          )}

          {allSitesGranted && !loading && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Icon name="check_circle" className="text-icon-md text-primary shrink-0" />
              Network access to relays is enabled.
            </div>
          )}

          {loading ? (
            <p className="text-center text-muted-foreground text-sm">Loading…</p>
          ) : session ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-xl bg-card p-4">
                <p className="text-xs text-muted-foreground">Status</p>
                <p
                  className={`text-sm font-bold ${session.connected ? "text-primary" : "text-warning"}`}
                >
                  {session.connected ? "Listening" : "Offline"}
                </p>
              </div>

              <section data-testid="nostr-connect-clients" className="space-y-2">
                <p className="px-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Connected clients ({session.authorizedClients})
                </p>
                {sessionClients(session).length > 0 ? (
                  sessionClients(session).map((client, index) => (
                    <div
                      key={client.pubkey}
                      data-testid="nostr-connect-client"
                      className="flex items-center gap-3 rounded-2xl bg-card p-4"
                    >
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                        <Icon name="key" className="size-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-foreground">
                          {client.name ?? <>Client {index + 1}</>}
                        </p>
                        <p className="truncate font-mono text-xs text-muted-foreground">
                          {client.npub}
                        </p>
                      </div>
                      <Button
                        variant="danger-subtle"
                        size="sm"
                        aria-label="Revoke"
                        title="Revoke"
                        data-testid="nostr-connect-client-revoke"
                        onClick={() => void handleRevokeClient(client.pubkey)}
                        disabled={busy || revoking !== null}
                      >
                        <Icon name="delete" className="text-icon-md" />
                      </Button>
                    </div>
                  ))
                ) : (
                  <div className="rounded-2xl border border-dashed border-white/10 p-4 text-center">
                    <p className="text-xs text-muted-foreground">No clients connected yet</p>
                  </div>
                )}
              </section>

              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground uppercase tracking-wide">
                  Bunker connection string
                </Label>
                <div className="rounded-xl bg-black/20 p-3 break-all font-mono text-xs text-white/80">
                  {session.connectionUri}
                </div>
                <p className="text-xs text-muted-foreground">
                  This connection string works once. Each new client must be approved by you, and
                  then a new string appears here for the next client.
                </p>
                <Button onClick={handleCopy} variant="h1" className="w-full">
                  <Icon name="content_copy" className="text-icon-md mr-1.5" />
                  Copy connection string
                </Button>
              </div>

              <div className="pt-2">
                <Button
                  variant="danger-subtle"
                  onClick={handleRevoke}
                  disabled={busy}
                  className="w-full flex items-center justify-center gap-2"
                >
                  <Icon name="delete" className="text-icon-xl" />
                  Revoke bunker
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label
                  htmlFor="nip46-relay"
                  className="text-xs text-muted-foreground uppercase tracking-wide"
                >
                  Relay
                </Label>
                <Input
                  id="nip46-relay"
                  type="text"
                  placeholder="wss://relay.example.com"
                  value={relayUrl}
                  onChange={(e) => setRelayUrl(e.target.value)}
                  disabled={busy}
                  className="bg-black/20 border-border text-white placeholder:text-white/20 focus-visible:ring-primary/50"
                />
              </div>
              <Button onClick={handleGenerate} disabled={busy} className="w-full">
                {busy ? "Starting…" : "Generate bunker connection"}
              </Button>
            </div>
          )}
        </main>
      </ScrollArea>
    </div>
  );
}
