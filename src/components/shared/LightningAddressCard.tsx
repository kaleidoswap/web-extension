import { useWalletStore } from "@/store/wallet-store";
import { Icon, LightningNetworkIcon, useToast } from "kaleido-ui";
import { useLightningAddressHandle } from "@/hooks/use-lightning-address-handle";

interface Props {
  /** When true, render a single-line chip (for Dashboard). */
  compact?: boolean;
}

/**
 * Surfaces the user's `name@kaleidoswap.me` Lightning Address wherever it's
 * relevant (Dashboard chip, Deposit receive view). Read-only — claim/manage
 * flow lives at Settings → Lightning Address.
 *
 * When no handle is claimed yet, shows a small CTA pointing at that screen.
 */
export function LightningAddressCard({ compact = false }: Props) {
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const { toast } = useToast();
  const { handle, loaded } = useLightningAddressHandle();

  const copy = async () => {
    if (!handle) return;
    try {
      await navigator.clipboard.writeText(handle.lightningAddress);
      toast({ title: "Copied", description: handle.lightningAddress });
    } catch {
      toast({ title: "Failed to copy", variant: "destructive" });
    }
  };

  if (!loaded) return null;

  if (!handle) {
    if (compact) {
      // Subtle chip-style CTA on the dashboard.
      return (
        <button
          type="button"
          onClick={() => setCurrentView("settings-kaleidoswap-handle")}
          className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-card text-xs text-muted-foreground hover:text-primary transition-colors"
        >
          <LightningNetworkIcon className="size-4" alt="" />
          Claim your Lightning Address
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={() => setCurrentView("settings-kaleidoswap-handle")}
        className="w-full flex items-center justify-between p-4 bg-card rounded-xl hover:border-primary/20 transition-all"
      >
        <div className="flex items-center gap-3">
          <LightningNetworkIcon className="size-5" alt="" />
          <div className="text-left">
            <p className="text-sm font-medium">Claim your Lightning Address</p>
            <p className="text-xs text-muted-foreground">
              Get a permanent name@kaleidoswap.me to receive payments
            </p>
          </div>
        </div>
        <Icon name="arrow_forward" className="text-icon-md text-muted-foreground" />
      </button>
    );
  }

  if (compact) {
    return (
      <button
        type="button"
        onClick={copy}
        title="Copy Lightning Address"
        className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-card text-xs font-mono hover:text-primary transition-colors group"
      >
        <LightningNetworkIcon className="size-4" alt="" />
        <span className="truncate max-w-[180px]">{handle.lightningAddress}</span>
        <Icon
          name="content_copy"
          className="text-icon-sm text-muted-foreground group-hover:text-primary"
        />
      </button>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="text-xs font-medium text-muted-foreground ml-1 uppercase tracking-wide">
          Lightning Address
        </label>
        <button
          type="button"
          onClick={() => setCurrentView("settings-kaleidoswap-handle")}
          className="text-xs text-muted-foreground hover:text-primary px-1"
        >
          Manage
        </button>
      </div>
      <button
        type="button"
        onClick={copy}
        className="w-full p-4 bg-card rounded-xl flex items-center justify-between hover:border-primary/20 transition-all group"
      >
        <div className="flex items-center gap-3 min-w-0">
          <LightningNetworkIcon className="size-5 shrink-0" alt="" />
          <span className="text-sm font-mono truncate group-hover:text-primary transition-colors">
            {handle.lightningAddress}
          </span>
        </div>
        <Icon
          name="content_copy"
          className="text-icon-md text-muted-foreground group-hover:text-primary shrink-0"
        />
      </button>
    </div>
  );
}
