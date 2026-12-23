import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useWalletStore } from "@/store/wallet-store";
import { formatNostrPrivateKeyAsNsec, importNostrPrivateKey } from "@/protocols/nostr/nostr";
import {
  getImportedNostrIdentityPubkey,
  removeNostrIdentity,
} from "@/protocols/nostr/identity-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";
import {
  AlertBanner,
  Button,
  Card,
  Icon,
  Input,
  Label,
  PageHeader,
  ScrollArea,
  cn,
  useToast,
} from "kaleido-ui";
import { confirmAction } from "@/lib/confirm-action";

export function NostrAccount() {
  const { nostrPublicKey, nostrPrivateKey, setNostrKeys, clearNostrKeys, goBack } =
    useWalletStore();
  const { toast } = useToast();
  const { t } = useTranslation();

  const [identitySource, setIdentitySource] = useState<"derived" | "imported" | null>(null);
  const [revealKey, setRevealKey] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importInput, setImportInput] = useState("");
  const [importError, setImportError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getImportedNostrIdentityPubkey()
      .then((pk) => setIdentitySource(pk ? "imported" : "derived"))
      .catch(() => setIdentitySource("derived"));
  }, [nostrPublicKey]);

  const nostrPrivateKeyNsec = nostrPrivateKey ? formatNostrPrivateKeyAsNsec(nostrPrivateKey) : null;
  const isImported = identitySource === "imported";
  const sourcePending = identitySource === null && "invisible";

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: "Copied", description: t("toasts.copiedToClipboard", { label }) });
    } catch {
      toast({ title: "Failed to copy", variant: "destructive" });
    }
  };

  const handleImportIdentity = async () => {
    const trimmed = importInput.trim();
    const keys = importNostrPrivateKey(trimmed);
    if (!keys) {
      setImportError("Invalid key. Expected nsec1… or 64-char hex.");
      return;
    }
    setBusy(true);
    setImportError("");
    try {
      const result = await backgroundApi.refreshNostrIdentity({ mode: "import", secret: trimmed });
      if (!result.success) {
        setImportError(
          result.error === "Wallet is locked"
            ? "Wallet is locked. Unlock and try again."
            : result.error || "Could not save the key. Please try again.",
        );
        return;
      }
      setNostrKeys(result.npub ?? keys.npub, result.nsec ?? keys.nsec);
      setIdentitySource("imported");
      setImportInput("");
      setShowImport(false);
      toast({
        title: "Nostr identity updated",
        description: "Now signing with your imported key.",
      });
    } catch (err) {
      log.error("[NostrAccount] Failed to import identity:", err);
      setImportError("Could not save the key. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveImported = async () => {
    if (
      !(await confirmAction(
        "Revert to the Nostr identity derived from your recovery phrase? Your imported key will be removed from this device.",
      ))
    ) {
      return;
    }
    setBusy(true);
    try {
      const result = await backgroundApi.refreshNostrIdentity({ mode: "revert" });
      if (!result.success || !result.npub || !result.nsec) {
        toast({
          title:
            result.error === "Wallet is locked"
              ? "Wallet is locked. Unlock and try again."
              : "Failed to revert",
          variant: "destructive",
        });
        return;
      }
      setNostrKeys(result.npub, result.nsec);
      setIdentitySource("derived");
      setRevealKey(false);
      toast({ title: "Reverted", description: "Using the Nostr key derived from your phrase." });
    } catch (err) {
      log.error("[NostrAccount] Failed to remove imported identity:", err);
      toast({ title: "Failed to revert", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const handleClearKeys = async () => {
    if (
      !(await confirmAction(
        "Remove your Nostr account from this wallet? This clears the public key shown here.",
      ))
    ) {
      return;
    }
    setBusy(true);
    try {
      // Also stops background signing and keeps the account removed across unlocks.
      await removeNostrIdentity();
      clearNostrKeys();
      await backgroundApi.refreshNostrIdentity().catch(() => {});
      setIdentitySource("derived");
      setRevealKey(false);
      setShowImport(false);
      setImportInput("");
      setImportError("");
      toast({
        title: "Account removed",
        description: "Your Nostr account has been removed from this wallet",
      });
    } catch (err) {
      log.error("[NostrAccount] Failed to clear Nostr account:", err);
      toast({ title: "Failed to remove account", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const handleUseDerivedKey = async () => {
    setBusy(true);
    try {
      const result = await backgroundApi.refreshNostrIdentity({ mode: "revert" });
      if (!result.success || !result.npub || !result.nsec) {
        toast({
          title:
            result.error === "Wallet is locked"
              ? "Wallet is locked. Unlock and try again."
              : "Failed to set up identity",
          variant: "destructive",
        });
        return;
      }
      setNostrKeys(result.npub, result.nsec);
      setIdentitySource("derived");
      toast({
        title: "Nostr identity restored",
        description: "Using the Nostr key derived from your recovery phrase.",
      });
    } catch (err) {
      log.error("[NostrAccount] Failed to derive Nostr identity:", err);
      toast({ title: "Failed to set up identity", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Nostr Account" onBack={() => goBack("settings-nostr")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          {nostrPublicKey ? (
            <>
              {/* Account Status */}
              <div className="flex flex-col items-center py-6">
                <div className="size-16 rounded-full bg-network-arkade/20 flex items-center justify-center mb-4 text-network-arkade border border-network-arkade/30">
                  <img src="/icons/nostr-icon.svg" alt="Nostr" className="size-8 object-contain" />
                </div>
                <h2 className="text-xl font-bold mb-2">Nostr Identity</h2>
                <p
                  className={cn(
                    "text-muted-foreground text-sm text-center max-w-xs",
                    sourcePending,
                  )}
                >
                  {isImported
                    ? "Using a Nostr key you imported — independent of your recovery phrase."
                    : "Derived from your recovery phrase, so it's covered by the same backup."}
                </p>
              </div>

              {/* Public Key */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-muted-foreground ml-1 uppercase tracking-wide">
                  Public Key (npub)
                </label>
                <div
                  className="p-4 bg-card rounded-xl  cursor-pointer hover:border-primary/20 transition-all group"
                  onClick={() => copyToClipboard(nostrPublicKey, "Public key")}
                >
                  <p className="text-xs font-mono text-muted-foreground break-all group-hover:text-primary transition-colors">
                    {nostrPublicKey}
                  </p>
                  <div className="flex items-center justify-end mt-2">
                    <Icon
                      name="content_copy"
                      className="text-icon-md text-muted-foreground group-hover:text-primary"
                    />
                  </div>
                </div>
              </div>

              {/* Private Key (blur-to-reveal) */}
              {nostrPrivateKeyNsec && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between ml-1">
                    <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                      Private Key (nsec)
                    </label>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setRevealKey((v) => !v)}
                      className="hover:text-primary"
                    >
                      <Icon
                        name={revealKey ? "visibility_off" : "visibility"}
                        className="text-icon-md"
                      />
                      {revealKey ? "Hide" : "Show"}
                    </Button>
                  </div>
                  <div
                    className="p-4 bg-card rounded-xl cursor-pointer hover:border-primary/20 transition-all group"
                    onClick={() => revealKey && copyToClipboard(nostrPrivateKeyNsec, "Private key")}
                  >
                    <p
                      className={`text-xs font-mono text-muted-foreground break-all group-hover:text-primary transition-colors ${
                        revealKey ? "" : "blur-sm select-none"
                      }`}
                    >
                      {nostrPrivateKeyNsec}
                    </p>
                    {revealKey && (
                      <div className="flex items-center justify-end mt-2">
                        <Icon
                          name="content_copy"
                          className="text-icon-md text-muted-foreground group-hover:text-primary"
                        />
                      </div>
                    )}
                  </div>
                  <AlertBanner
                    variant="warning"
                    className="items-start bg-warning/10 p-3 text-warning"
                  >
                    <div className="space-y-2">
                      <p className="text-xs text-warning">
                        Never share your private key. Anyone with it controls your Nostr identity.
                      </p>
                      {isImported && (
                        <p className="text-xs text-warning">
                          This imported key is NOT recoverable from your 12-word phrase. Back it up
                          separately.
                        </p>
                      )}
                    </div>
                  </AlertBanner>
                </div>
              )}

              {/* Info Cards */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-card ">
                  <p className="text-xs text-muted-foreground mb-1">Source</p>
                  <p className={cn("text-sm font-bold text-white", sourcePending)}>
                    {isImported ? "Imported" : "Derived"}
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-card ">
                  <p className="text-xs text-muted-foreground mb-1">Format</p>
                  <p className="text-sm font-bold text-white">NIP-19</p>
                </div>
              </div>

              {/* Import / Replace identity */}
              <div className={cn("space-y-3", sourcePending)}>
                <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                  {isImported ? "Replace imported key" : "Use your own Nostr key"}
                </h3>
                {showImport ? (
                  <Card className="space-y-3 p-4">
                    <Label htmlFor="settings-nsec">Nostr private key</Label>
                    <Input
                      id="settings-nsec"
                      type="password"
                      placeholder="nsec1… or 64-char hex"
                      value={importInput}
                      onChange={(e) => {
                        setImportInput(e.target.value);
                        setImportError("");
                      }}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {importError && <p className="text-sm text-destructive">{importError}</p>}
                    <p className="text-xs text-muted-foreground">
                      Replaces the Nostr identity used for all signing. Your funds keys
                      (Spark/Arkade/Bitcoin) are unaffected.
                    </p>
                    <div className="flex gap-2">
                      <Button
                        variant="ghost"
                        className="flex-1"
                        onClick={() => {
                          setShowImport(false);
                          setImportInput("");
                          setImportError("");
                        }}
                        disabled={busy}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="cta"
                        className="flex-1"
                        onClick={handleImportIdentity}
                        disabled={busy || !importInput.trim()}
                      >
                        {busy ? "Saving…" : "Save"}
                      </Button>
                    </div>
                  </Card>
                ) : (
                  <Button
                    variant="surface"
                    onClick={() => setShowImport(true)}
                    className="w-full flex items-center justify-center gap-2"
                  >
                    <Icon name="key" className="text-icon-xl" />
                    {isImported ? "Replace with another key" : "Import an existing Nostr key"}
                  </Button>
                )}
                {isImported && (
                  <Button
                    variant="ghost"
                    onClick={handleRemoveImported}
                    disabled={busy}
                    className="w-full flex items-center justify-center gap-2"
                  >
                    <Icon name="refresh" className="text-icon-xl" />
                    Revert to key derived from recovery phrase
                  </Button>
                )}
              </div>

              {/* Danger Zone */}
              <div className="pt-6 space-y-3">
                <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                  Danger Zone
                </h3>
                <Button
                  variant="danger-subtle"
                  onClick={handleClearKeys}
                  className="w-full flex items-center justify-center gap-2"
                >
                  <Icon name="delete" className="text-icon-xl" />
                  Remove Nostr Account
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-col items-center justify-center py-12">
                <div className="size-16 rounded-full bg-card  flex items-center justify-center mb-4 text-muted-foreground">
                  <img
                    src="/icons/nostr-icon.svg"
                    alt="Nostr"
                    className="size-8 object-contain opacity-60"
                  />
                </div>
                <h2 className="text-xl font-bold mb-2">No Nostr Account</h2>
                <p className="text-muted-foreground text-sm text-center max-w-xs">
                  You haven't set up a Nostr identity yet
                </p>
              </div>

              {/* Set up a Nostr identity */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                  Set up your Nostr identity
                </h3>
                {showImport ? (
                  <Card className="space-y-3 p-4">
                    <Label htmlFor="settings-nsec-empty">Nostr private key</Label>
                    <Input
                      id="settings-nsec-empty"
                      type="password"
                      placeholder="nsec1… or 64-char hex"
                      value={importInput}
                      onChange={(e) => {
                        setImportInput(e.target.value);
                        setImportError("");
                      }}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {importError && <p className="text-sm text-destructive">{importError}</p>}
                    <p className="text-xs text-muted-foreground">
                      Sets the Nostr identity used for all signing. Your funds keys
                      (Spark/Arkade/Bitcoin) are unaffected.
                    </p>
                    <div className="flex gap-2">
                      <Button
                        variant="ghost"
                        className="flex-1"
                        onClick={() => {
                          setShowImport(false);
                          setImportInput("");
                          setImportError("");
                        }}
                        disabled={busy}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="cta"
                        className="flex-1"
                        onClick={handleImportIdentity}
                        disabled={busy || !importInput.trim()}
                      >
                        {busy ? "Saving…" : "Save"}
                      </Button>
                    </div>
                  </Card>
                ) : (
                  <Button
                    variant="surface"
                    onClick={() => setShowImport(true)}
                    className="w-full flex items-center justify-center gap-2"
                  >
                    <Icon name="key" className="text-icon-xl" />
                    Import an existing Nostr key
                  </Button>
                )}
                <Button
                  variant="ghost"
                  onClick={handleUseDerivedKey}
                  disabled={busy}
                  className="w-full flex items-center justify-center gap-2"
                >
                  <Icon name="refresh" className="text-icon-xl" />
                  Use key derived from recovery phrase
                </Button>
              </div>
            </>
          )}
        </main>
      </ScrollArea>
    </div>
  );
}
