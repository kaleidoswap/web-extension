import { useWalletStore } from "@/store/wallet-store";
import { formatNostrPublicKey } from "@/protocols/nostr/nostr";
import { Icon, PageHeader, ScrollArea, SettingsTile } from "kaleido-ui";

/**
 * Nostr hub — the second step of the Protocols → Nostr → feature navigation.
 * Groups every Nostr-related surface (identity, remote signing,
 * wallet-connect). The three connectivity concepts are deliberately kept distinct:
 * remote *signing* (bunker://) vs *wallet service* (apps pay through you,
 * inbound) vs the identity that verifies you on Nostr. The Lightning address
 * is a payments feature and lives on the main Settings page.
 */
export function NostrSettings() {
  const nostrPublicKey = useWalletStore((state) => state.nostrPublicKey);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const goBack = useWalletStore((state) => state.goBack);

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Nostr" onBack={() => goBack("settings")} />
      <ScrollArea className="flex-1" viewportClassName="space-y-3 px-5 py-6 pb-28">
        <SettingsTile
          icon={<img src="/icons/nostr-icon.svg" alt="Nostr" className="size-5 object-contain" />}
          title="Nostr Identity"
          description={nostrPublicKey ? formatNostrPublicKey(nostrPublicKey) : "Not configured"}
          onClick={() => setCurrentView("settings-nostr-account")}
        />
        <SettingsTile
          icon={<Icon name="key" className="size-5 shrink-0 text-primary" />}
          title="Nostr Connect"
          description="Sign in to apps as you · remote signing (bunker://)"
          onClick={() => setCurrentView("settings-nostr-connect")}
        />
        <SettingsTile
          icon={<Icon name="call_received" className="size-5 shrink-0 text-network-arkade" />}
          title="Wallet Connect"
          description="Let apps pay through this wallet (inbound)"
          onClick={() => setCurrentView("settings-nostr-wallet-connect")}
        />
      </ScrollArea>
    </div>
  );
}
