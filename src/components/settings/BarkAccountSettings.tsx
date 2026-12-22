import { useEffect, useState } from "react";
import {
  AccountStatusPills,
  Button,
  Icon,
  Label,
  PageHeader,
  useToast,
  ScrollArea,
} from "kaleido-ui";
import { confirmAction } from "@/lib/confirm-action";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { getAccountNetworkLabel, SUPPORTED_ACCOUNT_NETWORKS } from "@/lib/wallet/networks";
import { BarkReceiveSheet } from "@/components/settings/BarkReceiveSheet";
import { BARK_ESPLORA_URLS, BARK_SERVER_URLS } from "@/lib/config";

// Signet only until the account has run on mainnet — the background folds any
// other stored value onto it, so offering a choice here would be a lie.
const BARK_NETWORK = SUPPORTED_ACCOUNT_NETWORKS.BARK[0] as "signet";

/**
 * Bark (Second's implementation) account settings. A separate network from
 * the Arkade account: different server, no interop, and both mint `tark1…`
 * addresses.
 */
export function BarkAccountSettings() {
  const { toast } = useToast();
  const accounts = useWalletStore((s) => s.accounts);
  const isConnecting = useWalletStore((s) => s.isConnecting);
  const connectBark = useWalletStore((s) => s.connectBark);
  const handleWalletStateChanged = useWalletStore((s) => s.handleWalletStateChanged);
  const closeNetworkSettings = useWalletStore((s) => s.closeNetworkSettings);

  const account = accounts.BARK;
  const arkServerUrl = BARK_SERVER_URLS[BARK_NETWORK];
  const esploraUrl = BARK_ESPLORA_URLS[BARK_NETWORK];

  const [disconnecting, setDisconnecting] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [storedServer, setStoredServer] = useState<string | null>(null);

  useEffect(() => {
    void chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS).then((stored) => {
      const cfg = (stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>)?.bark;
      if (typeof cfg?.arkServerUrl === "string") setStoredServer(cfg.arkServerUrl);
    });
  }, []);

  const handleConnect = async () => {
    try {
      // Both endpoints are fetched from the service worker, and the connect
      // fails closed without the permission — ask before, not after.
      await ensureOriginsPermission([arkServerUrl, esploraUrl]);
    } catch (error) {
      toast({
        title: "Permission required",
        description:
          error instanceof Error
            ? error.message
            : "Host permission is required for the Bark server and its Esplora endpoint.",
        variant: "destructive",
      });
      return;
    }

    try {
      await connectBark({ network: BARK_NETWORK, arkServerUrl, esploraUrl });
      toast({ title: "Connected!", description: "The Bark account is ready." });
    } catch (error) {
      toast({
        title: "Connection failed",
        description:
          error instanceof Error ? error.message : "Could not reach the Bark server. Try again.",
        variant: "destructive",
      });
    }
  };

  const handleDisconnect = async () => {
    if (
      !(await confirmAction("Disconnect Bark? Your funds stay safe — you can reconnect anytime."))
    ) {
      return;
    }
    setDisconnecting(true);
    try {
      const result = await backgroundApi.disconnectProtocol("BARK");
      if (result.state) handleWalletStateChanged(result.state);
      toast({ title: "Disconnected", description: "Bark account disconnected." });
    } catch (error) {
      log.error("[Bark] disconnect failed:", error);
      toast({
        title: "Disconnect failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const status: "ready" | "offline" | "optional" = account.connected
    ? "ready"
    : account.configured
      ? "offline"
      : "optional";

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground">
      <PageHeader title="Bark" onBack={() => closeNetworkSettings("settings")} />

      <ScrollArea
        className="flex-1"
        viewportAs="main"
        viewportClassName="space-y-6 overflow-x-hidden px-5 pb-28 pt-2"
      >
        <section className="space-y-3">
          <AccountStatusPills status={status} network={BARK_NETWORK} />
          <p className="text-xs text-muted-foreground">
            Separate from your Arkade account: balances don&apos;t mix.
          </p>
        </section>

        <div className="space-y-2">
          <Label>Network</Label>
          <div className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted-foreground">
            {getAccountNetworkLabel(BARK_NETWORK, "BARK")}
          </div>
          <p className="text-xs text-muted-foreground">
            Second&apos;s signet, not Mutinynet. Get test coins at signet.2nd.dev.
          </p>
        </div>

        <div className="space-y-2">
          <Label>Bark server</Label>
          <div className="break-all rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
            {storedServer ?? arkServerUrl}
          </div>
          <p className="break-all text-xs text-muted-foreground">Chain source: {esploraUrl}</p>
        </div>

        {account.connected && (
          <Button
            className="w-full"
            onClick={() => setReceiveOpen(true)}
            data-testid="bark-receive-open"
          >
            Receive
          </Button>
        )}

        <div className="flex gap-2">
          {account.connected ? (
            <Button
              variant="danger-subtle"
              className="flex flex-1 items-center justify-center gap-2"
              onClick={handleDisconnect}
              disabled={disconnecting}
            >
              <Icon name="power_settings_new" className="text-icon-lg" />
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </Button>
          ) : (
            <Button className="flex-1" onClick={handleConnect} disabled={isConnecting}>
              {isConnecting ? "Connecting…" : "Connect"}
            </Button>
          )}
        </div>
      </ScrollArea>

      <BarkReceiveSheet open={receiveOpen} onClose={() => setReceiveOpen(false)} />
    </div>
  );
}
