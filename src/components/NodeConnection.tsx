import { useState, useEffect, useRef } from "react";
import { Spinner } from "@/components/shared/spinner";
import { AlertBanner, Button, Icon, Input, Label, cn, useToast } from "kaleido-ui";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { normalizeHttpUrl } from "@/lib/runtime/node-url";
import { loadDecryptedJwtForNode, loadDecryptedNwcUri } from "@/lib/wallet/credential-store";
import { parseNwcUri } from "@/protocols/nwc/client";
import { DEFAULT_MAKER_URL, DEFAULT_NODE_URL } from "@/lib/config";
import { confirmRlnExternalNodeSwitch } from "@/lib/external-lightning-confirmation";

type Transport = "http" | "nwc";

function getConnectionErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const message = error.message.replace(/^Connection failed:\s*/i, "").trim();
  if (/failed to fetch/i.test(message)) {
    return "Could not reach the node. Check that it is running, CORS is enabled, and the URL is reachable from the browser extension.";
  }
  if (/HTTP 401|HTTP 403|unauthorized|forbidden/i.test(message)) {
    return "The node rejected the token. Check the Biscuit/JWT value, or leave it blank if your local node has auth disabled.";
  }
  if (/timed out/i.test(message) && /NWC/i.test(message)) {
    return "NWC timed out waiting for the remote wallet service. Check the relay, connection string, and that the wallet service is online.";
  }
  return message || fallback;
}

export function NodeConnection() {
  const {
    isConnecting,
    connectToMaker,
    connectRlnNwc,
    setNodeUrl: setStoredNodeUrl,
    setJwt: setStoredJwt,
    handleWalletStateChanged,
    accounts,
  } = useWalletStore();
  const masterMnemonic = useWalletStore((state) => state.masterMnemonic);
  const isRlnConnected = accounts.RGB.connected;

  const { toast } = useToast();
  const [loaded, setLoaded] = useState(false);
  const [transport, setTransport] = useState<Transport>("http");
  const [makerUrl, setMakerUrl] = useState(DEFAULT_MAKER_URL);
  const [nodeUrl, setNodeUrl] = useState(DEFAULT_NODE_URL);
  const [nodeCredential, setNodeCredential] = useState<{
    nodeUrl: string;
    mnemonic: typeof masterMnemonic;
    value: string;
  } | null>(null);
  const httpFormEdited = useRef(false);
  const [nwcUri, setNwcUri] = useState("");
  const [externalLightning, setExternalLightning] =
    useState<backgroundApi.LightningNwcStatusView | null>(null);

  useEffect(() => {
    let cancelled = false;
    setNodeCredential((current) => (current?.mnemonic === masterMnemonic ? current : null));
    const loadSavedConnection = async () => {
      try {
        const result = await chrome.storage.local.get([
          STORAGE_KEYS.SAVED_NODE_URL,
          STORAGE_KEYS.SAVED_MAKER_URL,
          STORAGE_KEYS.SAVED_RGB_TRANSPORT,
        ]);
        if (cancelled) return;
        const savedNodeUrl = result[STORAGE_KEYS.SAVED_NODE_URL];
        if (!httpFormEdited.current && typeof savedNodeUrl === "string" && savedNodeUrl) {
          setNodeUrl(savedNodeUrl);
        }
        if (result[STORAGE_KEYS.SAVED_MAKER_URL]) setMakerUrl(result[STORAGE_KEYS.SAVED_MAKER_URL]);
        if (result[STORAGE_KEYS.SAVED_RGB_TRANSPORT] === "nwc") setTransport("nwc");
        setLoaded(true);
        if (masterMnemonic) {
          const credentialOwner =
            typeof savedNodeUrl === "string" ? normalizeHttpUrl(savedNodeUrl) : "";
          const [savedJwt, savedNwc] = await Promise.all([
            credentialOwner && !httpFormEdited.current
              ? loadDecryptedJwtForNode(masterMnemonic, credentialOwner)
              : "",
            loadDecryptedNwcUri(masterMnemonic),
          ]);
          if (cancelled) return;
          if (savedJwt && !httpFormEdited.current) {
            setNodeCredential({
              nodeUrl: credentialOwner,
              mnemonic: masterMnemonic,
              value: savedJwt,
            });
          }
          if (savedNwc) setNwcUri(savedNwc);
        }
      } catch (error) {
        log.error("Failed to load saved connection:", error);
        if (!cancelled) setLoaded(true);
      }
    };
    loadSavedConnection();
    void backgroundApi
      .lightningNwcGetStatus()
      .then((status) => {
        if (!cancelled) setExternalLightning(status);
      })
      .catch(() => {
        if (!cancelled) setExternalLightning(null);
      });
    return () => {
      cancelled = true;
    };
  }, [masterMnemonic]);

  const normalizedNodeUrl = normalizeHttpUrl(nodeUrl);
  const jwt =
    nodeCredential?.nodeUrl === normalizedNodeUrl && nodeCredential.mnemonic === masterMnemonic
      ? nodeCredential.value
      : "";

  const handleConnectHttp = async () => {
    const normalizedMakerUrl = normalizeHttpUrl(makerUrl);

    if (!normalizedMakerUrl) {
      toast({
        title: "Maker URL required",
        description: "Please enter the Kaleidoswap maker URL",
        variant: "destructive",
      });
      return;
    }

    if (!normalizedNodeUrl) {
      toast({
        title: "RLN node URL required",
        description: "RGB & Lightning stay optional until you connect a node.",
        variant: "destructive",
      });
      return;
    }

    try {
      await ensureOriginsPermission([normalizedMakerUrl, normalizedNodeUrl]);
    } catch (error) {
      toast({
        title: "Permission required",
        description:
          error instanceof Error
            ? error.message
            : "Host permission is required to connect to this node.",
        variant: "destructive",
      });
      return;
    }

    if (!confirmRlnExternalNodeSwitch(externalLightning)) return;
    const switchExternalNode =
      externalLightning?.selectedNode === "nwc" ||
      externalLightning?.selectedNode === "lnd" ||
      externalLightning?.selectionIssue === "conflict";

    try {
      await connectToMaker(normalizedMakerUrl, normalizedNodeUrl, jwt.trim() || undefined, {
        switchExternalNode,
      });
      await chrome.storage.local
        .set({ [STORAGE_KEYS.SAVED_MAKER_URL]: normalizedMakerUrl })
        .catch(() => {});
      toast({ title: "Connected!", description: "Successfully connected to RGB & Lightning" });
    } catch (error) {
      toast({
        title: "Connection failed",
        description: getConnectionErrorMessage(
          error,
          "Failed to connect. Please check your node URL and token.",
        ),
        variant: "destructive",
      });
    }
  };

  const handleConnectNwc = async () => {
    const normalizedUri = nwcUri.trim();
    const normalizedMakerUrl = normalizeHttpUrl(makerUrl);

    try {
      parseNwcUri(normalizedUri); // validate format early
    } catch (error) {
      toast({
        title: "Invalid connection string",
        description:
          error instanceof Error ? error.message : "Expected a nostr+walletconnect:// string.",
        variant: "destructive",
      });
      return;
    }

    // The maker is an HTTP service (transport-independent); it still needs host
    // permission. Relays are reached over WSS and need none.
    if (normalizedMakerUrl) {
      try {
        await ensureOriginsPermission([normalizedMakerUrl]);
      } catch (error) {
        toast({
          title: "Permission required",
          description:
            error instanceof Error ? error.message : "Host permission is required for the maker.",
          variant: "destructive",
        });
        return;
      }
    }

    if (!confirmRlnExternalNodeSwitch(externalLightning)) return;
    const switchExternalNode =
      externalLightning?.selectedNode === "nwc" ||
      externalLightning?.selectedNode === "lnd" ||
      externalLightning?.selectionIssue === "conflict";

    try {
      await connectRlnNwc(normalizedUri, normalizedMakerUrl || undefined, { switchExternalNode });
      if (normalizedMakerUrl) {
        await chrome.storage.local
          .set({ [STORAGE_KEYS.SAVED_MAKER_URL]: normalizedMakerUrl })
          .catch(() => {});
      } else {
        await chrome.storage.local.remove(STORAGE_KEYS.SAVED_MAKER_URL).catch(() => {});
      }
      toast({
        title: "Connected!",
        description: "Linked your RLN over Nostr Wallet Connect",
      });
    } catch (error) {
      toast({
        title: "Connection failed",
        description: getConnectionErrorMessage(
          error,
          "Could not reach the node over NWC. Check the connection string and relay.",
        ),
        variant: "destructive",
      });
    }
  };

  const handleClearSavedConnection = async () => {
    try {
      const result = await backgroundApi.clearRlnConfig().catch(() => null);
      httpFormEdited.current = true;
      setNodeUrl(DEFAULT_NODE_URL);
      setNodeCredential(null);
      setNwcUri("");
      setMakerUrl(DEFAULT_MAKER_URL);
      setStoredNodeUrl("");
      setStoredJwt("");
      await chrome.storage.local.remove(STORAGE_KEYS.SAVED_MAKER_URL).catch(() => {});

      if (result?.state) handleWalletStateChanged(result.state);

      toast({
        title: "RLN config cleared",
        description: "RGB & Lightning will remain optional until you reconnect.",
      });
    } catch (error) {
      log.error("Failed to clear saved connection:", error);
    }
  };

  const connectDisabled =
    !loaded ||
    isConnecting ||
    (transport === "http" ? !makerUrl.trim() || !nodeUrl.trim() : !nwcUri.trim());

  return (
    <div className={cn("space-y-4 p-4", !loaded && "invisible")}>
      {/* Transport picker — Direct (URL + optional Biscuit) vs Nostr Wallet
          Connect (paste a connection string). The maker URL is shared by both. */}
      {!isRlnConnected && (
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-black/20 p-1">
          {(
            [
              { id: "http", label: "Direct", icon: "link" },
              { id: "nwc", label: "Wallet Connect", icon: "bolt" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTransport(opt.id)}
              disabled={isConnecting}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-bold transition-colors ${
                transport === opt.id
                  ? "bg-primary/15 text-primary shadow-inner"
                  : "text-muted-foreground hover:text-white"
              }`}
            >
              <Icon name={opt.icon} className="text-icon-md" />
              {opt.label}
            </button>
          ))}
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="maker-url" className="text-white/70 text-xs">
          Maker URL {transport === "nwc" && <span className="text-white/40">(optional)</span>}
        </Label>
        <Input
          id="maker-url"
          type="url"
          placeholder={DEFAULT_MAKER_URL}
          value={makerUrl}
          onChange={(e) => setMakerUrl(e.target.value)}
          disabled={isConnecting || isRlnConnected}
          className="bg-black/20 border-border text-white placeholder:text-white/20 focus-visible:ring-primary/50"
        />
      </div>

      {transport === "http" ? (
        <>
          <div className="space-y-2">
            <Label htmlFor="node-url" className="text-white/70 text-xs">
              Node URL
            </Label>
            <Input
              id="node-url"
              type="url"
              placeholder={DEFAULT_NODE_URL}
              value={nodeUrl}
              onChange={(e) => {
                const nextUrl = e.target.value;
                httpFormEdited.current = true;
                if (normalizeHttpUrl(nextUrl) !== normalizedNodeUrl) setNodeCredential(null);
                setNodeUrl(nextUrl);
              }}
              disabled={isConnecting || isRlnConnected}
              className="bg-black/20 border-border text-white placeholder:text-white/20 focus-visible:ring-primary/50"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="jwt" className="text-white/70 text-xs">
              Biscuit / JWT Token (optional)
            </Label>
            <Input
              id="jwt"
              type="password"
              placeholder="eyJhbGciOi..."
              value={jwt}
              onChange={(e) => {
                httpFormEdited.current = true;
                setNodeCredential({
                  nodeUrl: normalizedNodeUrl,
                  mnemonic: masterMnemonic,
                  value: e.target.value,
                });
              }}
              disabled={isConnecting || isRlnConnected}
              className="bg-black/20 border-border text-white placeholder:text-white/20 focus-visible:ring-primary/50"
            />
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <Label htmlFor="nwc-uri" className="text-white/70 text-xs">
            NWC Connection String
          </Label>
          <Input
            id="nwc-uri"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="nostr+walletconnect://..."
            value={nwcUri}
            onChange={(e) => setNwcUri(e.target.value)}
            disabled={isConnecting || isRlnConnected}
            className="bg-black/20 border-border text-white placeholder:text-white/20 focus-visible:ring-primary/50"
          />
          <p className="text-xs text-muted-foreground">
            Paste the Nostr Wallet Connect string from your RLN (e.g. the KaleidoSwap desktop app).
            Your node stays remote — only signed requests travel over the relay.
          </p>
        </div>
      )}

      <div data-testid="rln-test-network-notice">
        <AlertBanner variant="warning" className="bg-warning/10">
          Test networks only. Connecting a node replaces your node-less RGB connection.
        </AlertBanner>
      </div>

      {/* Single CTA per design spec: "Connect" when offline, "Disconnect" with
          danger-subtle styling when online. Disconnecting wipes the saved
          config (HTTP node URL / encrypted JWT or encrypted NWC string). */}
      {isRlnConnected ? (
        <Button
          variant="danger-subtle"
          className="flex w-full items-center justify-center gap-2 py-4"
          onClick={handleClearSavedConnection}
          disabled={isConnecting}
        >
          <Icon name="power_settings_new" className="text-icon-lg" />
          Disconnect
        </Button>
      ) : (
        <Button
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-4 font-bold text-background transition-all hover:bg-primary/80 active:scale-[0.98]"
          onClick={transport === "http" ? handleConnectHttp : handleConnectNwc}
          disabled={connectDisabled}
        >
          {isConnecting ? (
            <>
              <Spinner size="sm" tone="inverse" className="mr-2" />
              Connecting...
            </>
          ) : (
            <>
              <Icon name="link" className="text-icon-lg" />
              Connect
            </>
          )}
        </Button>
      )}
    </div>
  );
}
