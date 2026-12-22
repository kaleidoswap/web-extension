import { CopyIcon } from "kaleido-ui";

function middleTruncate(value: string): string {
  return value.length > 26 ? `${value.slice(0, 12)}…${value.slice(-10)}` : value;
}

/** One card for what identifies the asset; name and ticker already head the page. */
export function AssetDetailsCard({
  assetId,
  isRgb,
  copied,
  onCopy,
  rows,
}: {
  assetId: string;
  isRgb: boolean;
  copied: boolean;
  onCopy: () => void;
  rows: Array<{ label: string; value: string }>;
}) {
  return (
    <section className="space-y-2" data-testid="asset-details-card">
      <h2 className="px-1 text-xs font-bold uppercase tracking-widest text-foreground/80">
        Details
      </h2>
      <dl className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.08] bg-card/80 text-xs">
        <button
          type="button"
          onClick={onCopy}
          title={assetId}
          aria-label={isRgb ? "Copy RGB contract ID" : "Copy asset ID"}
          className="group flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.03]"
        >
          <dt className="shrink-0 text-muted-foreground">{isRgb ? "Contract ID" : "Asset ID"}</dt>
          <dd className="flex min-w-0 items-center gap-1.5 font-mono text-foreground">
            <span className="truncate">{middleTruncate(assetId)}</span>
            <span className="shrink-0 text-muted-foreground group-hover:text-foreground">
              <CopyIcon copied={copied} />
            </span>
          </dd>
        </button>
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
            <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
            <dd className="min-w-0 truncate text-right text-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>
      {isRgb && (
        <p className="px-1 text-xxs text-muted-foreground">
          Check the contract ID, not just the ticker, before trusting an RGB asset.
        </p>
      )}
    </section>
  );
}
