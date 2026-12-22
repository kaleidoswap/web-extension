import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, cn } from "kaleido-ui";
import {
  getAccountNetworkLabel,
  getAccountNetworkTone,
  type WalletAccountNetwork,
  type WalletAccountProtocol,
} from "@/lib/wallet/networks";

// Real money in green; every test network in the same warning yellow.
const THUMB_TONE = {
  mainnet: "border-success/35 bg-success/15",
  test: "border-warning/35 bg-warning/15",
} as const;

const TEXT_TONE = {
  mainnet: "text-success",
  test: "text-warning",
} as const;

/** Segmented network control whose highlight slides to the chosen network. */
export function NetworkSlider<N extends WalletAccountNetwork>({
  account,
  networks,
  value,
  onChange,
  disabled = false,
}: {
  account: WalletAccountProtocol;
  networks: readonly N[];
  value: N;
  onChange: (network: N) => void;
  disabled?: boolean;
}) {
  const index = Math.max(0, networks.indexOf(value));
  const tone = getAccountNetworkTone(value) === "mainnet" ? "mainnet" : "test";
  const compact = networks.length > 3;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step || disabled) return;
    event.preventDefault();
    const next = networks[(index + step + networks.length) % networks.length];
    onChange(next);
    const group = event.currentTarget;
    requestAnimationFrame(() =>
      group.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus(),
    );
  };

  return (
    <div
      role="radiogroup"
      aria-label="Network"
      onKeyDown={onKeyDown}
      className={cn(
        "relative grid auto-cols-fr grid-flow-col rounded-2xl bg-black/30 p-1 shadow-inner",
        disabled && "opacity-60",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-y-1 left-1 rounded-xl border transition-transform duration-200 ease-out motion-reduce:transition-none",
          THUMB_TONE[tone],
        )}
        style={{
          width: `calc((100% - 0.5rem) / ${networks.length})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {networks.map((network) => {
        const selected = network === value;
        return (
          <button
            key={network}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(network)}
            className={cn(
              "relative z-10 min-w-0 truncate rounded-xl py-2.5 font-bold transition-colors focus-visible:outline-primary pointer-coarse:min-h-11",
              // Five networks fit a 320 px popup only in mixed case.
              compact ? "px-0.5 text-xxs" : "px-2 text-xs uppercase tracking-wider",
              selected ? TEXT_TONE[tone] : "text-white/55 hover:text-white",
            )}
          >
            {getAccountNetworkLabel(network, account)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Network slider with a save step: the account keeps its network until the
 * switch is confirmed. `details` describes the network under the thumb, so the
 * user sees where a network connects before switching to it.
 */
export function NetworkPicker<N extends WalletAccountNetwork>({
  account,
  networks,
  current,
  onSave,
  details,
}: {
  account: WalletAccountProtocol;
  networks: readonly N[];
  current: N;
  onSave: (network: N) => Promise<unknown> | unknown;
  details?: (network: N) => ReactNode;
}) {
  const [draft, setDraft] = useState<N>(current);
  const [saving, setSaving] = useState(false);

  useEffect(() => setDraft(current), [current]);

  const save = async () => {
    if (draft === current) return;
    setSaving(true);
    try {
      await onSave(draft);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <NetworkSlider
        account={account}
        networks={networks}
        value={draft}
        onChange={setDraft}
        disabled={saving}
      />
      {details?.(draft)}
      {draft !== current && (
        <Button variant="cta" size="sm" onClick={() => void save()} disabled={saving}>
          {saving ? "Reconnecting…" : `Switch to ${getAccountNetworkLabel(draft, account)}`}
        </Button>
      )}
    </div>
  );
}
