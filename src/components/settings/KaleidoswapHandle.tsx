import { useEffect, useState } from "react";
import { Spinner } from "@/components/shared/spinner";
import { useTranslation } from "react-i18next";
import { useWalletStore } from "@/store/wallet-store";
import {
  Button,
  Icon,
  InfoPanel,
  Input,
  Label,
  LightningNetworkIcon,
  PageHeader,
  ScrollArea,
  useToast,
} from "kaleido-ui";
import {
  kaleidoswapMeCheck,
  kaleidoswapMeClaim,
  kaleidoswapMeLookupByIdentity,
  kaleidoswapMeRefreshTarget,
  kaleidoswapMeRelease,
  refreshNostrIdentity,
  type KaleidoswapMeAvailability,
} from "@/lib/runtime/background-api-protocol";
import { useLightningAddressHandle } from "@/hooks/use-lightning-address-handle";
import { nostrPubkeyToHex } from "@/protocols/nostr/nostr";
import { confirmAction } from "@/lib/confirm-action";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";

const NAME_RE = /^[a-z0-9][a-z0-9._-]{3,30}[a-z0-9]$/;
const DOMAIN = "kaleidoswap.me";
// Debounce window for the live availability check — long enough not to fire a
// request on every keystroke of a fast typist, short enough to feel instant.
const CHECK_DEBOUNCE_MS = 400;

export function KaleidoswapHandle() {
  const goBack = useWalletStore((s) => s.goBack);
  const sparkStatus = useWalletStore((s) => s.protocols.spark);
  const nostrPublicKey = useWalletStore((s) => s.nostrPublicKey);
  const isSparkConnected = sparkStatus === "connected";
  const { toast } = useToast();
  const { t } = useTranslation();
  const translateError = useTranslateCaughtError();

  const { handle, loaded } = useLightningAddressHandle();
  const [revalidated, setRevalidated] = useState(false);
  const [input, setInput] = useState("");
  const [availability, setAvailability] = useState<KaleidoswapMeAvailability | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<"claim" | "refresh" | "release" | "nostr" | null>(null);

  useEffect(() => {
    // Revalidate on every connected page open so importing/replacing a
    // wallet cannot leave a stale handle from the previous wallet linked.
    // The lookup syncs storage; useLightningAddressHandle picks the result
    // up from the storage change, so there's no state to copy here.
    if (!isSparkConnected) return;
    let cancelled = false;
    kaleidoswapMeLookupByIdentity()
      .catch(() => null)
      .finally(() => {
        if (!cancelled) setRevalidated(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isSparkConnected]);

  // Show the spinner until the stored handle is known; when none is stored
  // yet, also wait for the registry revalidation so an imported wallet sees
  // its existing address instead of a flash of the claim form.
  const loading = !loaded || (!handle && isSparkConnected && !revalidated);

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: "Copied", description: t("toasts.copiedToClipboard", { label }) });
    } catch {
      toast({ title: "Failed to copy", variant: "destructive" });
    }
  };

  const normalized = input.trim().toLowerCase();
  const localValid = NAME_RE.test(normalized);
  const canAdministerHandle = handle?.access !== "target";
  // The NIP-05 record still names a Nostr key this wallet no longer uses.
  const currentNostrHex = nostrPublicKey ? nostrPubkeyToHex(nostrPublicKey) : undefined;
  const nostrStale =
    !!handle &&
    (handle.nostrStale === true ||
      (!!handle.nostrPubkey && handle.nostrPubkey !== (currentNostrHex ?? null)));

  const handleSyncNostr = async () => {
    setBusy("nostr");
    try {
      // The background points the handle at the identity now in use.
      await refreshNostrIdentity();
    } catch (err) {
      toast({ title: "Update failed", description: translateError(err), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  // Live availability check: query the registry as the user types (debounced),
  // like a username picker — no button to press. Only the latest keystroke's
  // result is applied; in-flight checks for stale input are discarded via the
  // `cancelled` flag so a slow response can't overwrite a newer one.
  useEffect(() => {
    if (!localValid) {
      setAvailability(null);
      setChecking(false);
      return;
    }

    let cancelled = false;
    setAvailability(null);
    setChecking(true);
    const timer = setTimeout(async () => {
      try {
        const res = await kaleidoswapMeCheck(normalized);
        if (!cancelled) setAvailability(res);
      } catch (err) {
        if (!cancelled) {
          setAvailability({
            available: false,
            valid: false,
            error: err instanceof Error ? err.message : "Check failed",
          });
        }
      } finally {
        if (!cancelled) setChecking(false);
      }
    }, CHECK_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [normalized, localValid]);

  const handleClaim = async () => {
    if (!isSparkConnected) {
      toast({ title: "Spark not connected", variant: "destructive" });
      return;
    }
    setBusy("claim");
    try {
      // The store keeps nostrPublicKey as `npub1…` (bech32); the registry
      // expects 64-char lowercase hex. Decode before sending.
      const res = await kaleidoswapMeClaim({
        name: normalized,
        nostrPubkey: nostrPubkeyToHex(nostrPublicKey),
      });
      if (!res.ok) {
        toast({ title: "Claim failed", description: res.error, variant: "destructive" });
        return;
      }
      toast({ title: "Claimed", description: res.lightningAddress });
      setInput("");
      setAvailability(null);
    } catch (err) {
      toast({ title: "Claim failed", description: translateError(err), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Lightning Address" onBack={() => goBack("settings")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          {loading ? (
            <div className="flex justify-center py-12 text-muted-foreground text-sm">Loading…</div>
          ) : handle ? (
            <>
              <div className="flex flex-col items-center py-6">
                <div className="size-16 rounded-full bg-primary/20 flex items-center justify-center mb-4 text-primary border border-primary/30">
                  <LightningNetworkIcon className="size-8" alt="" />
                </div>
                <h2 className="text-xl font-bold mb-2">Your handle</h2>
                <p className="text-muted-foreground text-sm text-center max-w-xs">
                  Anyone can pay you at this address from any Lightning wallet — and it doubles as
                  your verified Nostr identity (NIP-05).
                </p>
              </div>

              <div className="space-y-2">
                <label className="text-xs font-medium text-muted-foreground ml-1 uppercase tracking-wide">
                  Lightning Address
                </label>
                <div
                  className="p-4 bg-card rounded-xl cursor-pointer hover:border-primary/20 transition-all group"
                  onClick={() => copy(handle.lightningAddress, "Lightning Address")}
                >
                  <p className="text-sm font-mono break-all group-hover:text-primary transition-colors">
                    {handle.lightningAddress}
                  </p>
                  <div className="flex items-center justify-end mt-2">
                    <Icon
                      name="content_copy"
                      className="text-icon-md text-muted-foreground group-hover:text-primary"
                    />
                  </div>
                </div>
              </div>

              {nostrStale && (
                <div className="space-y-2">
                  <InfoPanel tone="warning">
                    {nostrPublicKey
                      ? "Your Nostr key changed. This handle still verifies your previous Nostr key (NIP-05)."
                      : "You removed your Nostr account. This handle still verifies your previous Nostr key (NIP-05). Release the handle to remove it."}
                  </InfoPanel>
                  {nostrPublicKey && canAdministerHandle && (
                    <Button
                      variant="surface"
                      className="w-full"
                      onClick={handleSyncNostr}
                      disabled={busy !== null || !isSparkConnected}
                    >
                      {busy === "nostr" ? "Updating…" : "Point it to my current Nostr key"}
                    </Button>
                  )}
                </div>
              )}

              {nostrPublicKey && !nostrStale && (
                <div className="space-y-2">
                  <label className="text-xs font-medium text-muted-foreground ml-1 uppercase tracking-wide">
                    Nostr Identity (NIP-05)
                  </label>
                  <div className="p-4 bg-card rounded-xl">
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      <span className="font-mono text-foreground break-all">
                        {handle.lightningAddress}
                      </span>{" "}
                      also verifies your Nostr account. Paste it into your Nostr profile's NIP-05
                      field to get the verified badge.
                    </p>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <label className="text-xs font-medium text-muted-foreground ml-1 uppercase tracking-wide">
                  Spark address it points to
                </label>
                <div
                  className="p-4 bg-card rounded-xl cursor-pointer hover:border-primary/20 transition-all group"
                  onClick={() => copy(handle.sparkAddress, "Spark address")}
                >
                  <p className="text-xs font-mono text-muted-foreground break-all group-hover:text-primary transition-colors">
                    {handle.sparkAddress}
                  </p>
                  <div className="flex items-center justify-end mt-2">
                    <Icon
                      name="content_copy"
                      className="text-icon-md text-muted-foreground group-hover:text-primary"
                    />
                  </div>
                </div>
              </div>

              {canAdministerHandle ? (
                <>
                  <div className="p-4 rounded-xl bg-card">
                    <p className="text-xs text-muted-foreground">
                      Names are bound to your Spark identity. The handle itself is permanent; the
                      Spark address it resolves to can be updated later with a signed request from
                      this wallet.
                    </p>
                  </div>

                  <Button
                    variant="secondary"
                    disabled={busy !== null || !isSparkConnected}
                    onClick={async () => {
                      setBusy("refresh");
                      try {
                        const res = await kaleidoswapMeRefreshTarget();
                        if (!res.ok) {
                          toast({
                            title: "Refresh failed",
                            description: res.error,
                            variant: "destructive",
                          });
                          return;
                        }
                        toast({
                          title: res.updated ? "Target updated" : "Already in sync",
                          description: res.updated
                            ? "Your handle now points at the current Spark address."
                            : "The registry matches this wallet.",
                        });
                      } catch (err) {
                        toast({
                          title: "Refresh failed",
                          description: translateError(err),
                          variant: "destructive",
                        });
                      } finally {
                        setBusy(null);
                      }
                    }}
                    className="w-full"
                  >
                    {busy === "refresh" ? "Checking…" : "Refresh target"}
                  </Button>

                  {/* Danger zone — release the handle so a different name can be
                      claimed. Names are immutable, so "changing" your handle =
                      release this one, then claim a new one. */}
                  <div className="pt-6 space-y-3">
                    <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                      Danger Zone
                    </h3>
                    <p className="text-xs text-muted-foreground px-1">
                      Release the handle to free it for someone else to claim, then claim a new one
                      with this wallet.
                    </p>
                    <Button
                      variant="danger-subtle"
                      disabled={busy !== null || !isSparkConnected}
                      onClick={async () => {
                        if (
                          !(await confirmAction(
                            `Release ${handle.lightningAddress}? It will become available for anyone else to claim, and you'll need to claim a new handle.`,
                          ))
                        ) {
                          return;
                        }
                        setBusy("release");
                        try {
                          const res = await kaleidoswapMeRelease();
                          if (!res.ok) {
                            toast({
                              title: "Release failed",
                              description: res.error,
                              variant: "destructive",
                            });
                            return;
                          }
                          toast({
                            title: "Handle released",
                            description: "You can now claim a new name.",
                          });
                          setInput("");
                          setAvailability(null);
                        } catch (err) {
                          toast({
                            title: "Release failed",
                            description: translateError(err),
                            variant: "destructive",
                          });
                        } finally {
                          setBusy(null);
                        }
                      }}
                      className="w-full flex items-center justify-center gap-2"
                    >
                      <Icon name="delete" className="text-icon-xl" />
                      {busy === "release" ? "Releasing…" : "Release this handle"}
                    </Button>
                  </div>
                </>
              ) : (
                <div className="p-4 rounded-xl bg-primary/10 border border-primary/20">
                  <p className="text-xs text-muted-foreground">
                    Payments to this address route to this wallet. Registry ownership remains with
                    the legacy Spark identity, so target updates and release controls are not
                    available here.
                  </p>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex flex-col items-center py-6">
                <div className="size-16 rounded-full bg-primary/20 flex items-center justify-center mb-4 text-primary border border-primary/30">
                  <LightningNetworkIcon className="size-8" alt="" />
                </div>
                <h2 className="text-xl font-bold mb-2">Claim your address</h2>
                <p className="text-muted-foreground text-sm text-center max-w-xs">
                  Claim an address to receive from any Lightning wallet
                </p>
              </div>

              <div className="space-y-2">
                <Label
                  htmlFor="lightning-address-name"
                  className="ml-1 text-xs font-medium uppercase tracking-wide text-muted-foreground"
                >
                  Name
                </Label>
                <div className="flex w-full items-stretch gap-2">
                  <Input
                    id="lightning-address-name"
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="yourname"
                    className="min-w-0 flex-1 font-mono"
                  />
                  <div className="flex shrink-0 items-center px-3 bg-card rounded-xl text-sm font-mono text-muted-foreground">
                    @{DOMAIN}
                  </div>
                </div>
                {input && !localValid && (
                  <p className="text-xs text-danger ml-1">
                    5–32 chars: a–z, 0–9, . _ - (not at the edges)
                  </p>
                )}
              </div>

              {localValid && checking && (
                <div className="flex items-center gap-2 p-3 rounded-xl text-sm bg-card text-muted-foreground">
                  <Spinner size="sm" tone="current" />
                  Checking availability…
                </div>
              )}

              {localValid && !checking && availability && (
                <div
                  className={`flex items-center gap-2 p-3 rounded-xl text-sm ${
                    availability.available
                      ? "bg-primary/10 text-primary"
                      : "bg-danger/10 text-danger"
                  }`}
                >
                  <Icon
                    name={availability.available ? "check_circle" : "cancel"}
                    className="text-icon-md"
                  />
                  {availability.available
                    ? `${normalized}@${DOMAIN} is available`
                    : (availability.error ?? `${normalized}@${DOMAIN} is taken`)}
                </div>
              )}

              <Button
                disabled={
                  !localValid ||
                  busy !== null ||
                  checking ||
                  !availability?.available ||
                  !isSparkConnected
                }
                onClick={handleClaim}
                className="w-full"
              >
                {busy === "claim" ? "Claiming…" : "Claim"}
              </Button>

              {!isSparkConnected && (
                <div className="p-3 rounded-xl bg-card text-xs text-muted-foreground">
                  Connect Spark to claim a handle — the claim is signed by your Spark identity key.
                </div>
              )}
            </>
          )}
        </main>
      </ScrollArea>
    </div>
  );
}
