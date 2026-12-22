import { useEffect, useState } from "react";
import { cn, Icon } from "kaleido-ui";

/**
 * Bitcoin Design Guide address treatment (mono font, 4-character slices so
 * chunks can be compared visually — transactions are irreversible). Two modes:
 *
 * - compact: first/last eight characters as spaced slices around an ellipsis,
 *   single subdued tone — quiet enough to sit in a list row.
 * - expanded: the FULL address wrapped as 4-char slices, with the first and
 *   last slice emphasised — the chunks a human actually checks when comparing
 *   against the sender's screen.
 *
 * `defaultExpanded` opens the full form on mount — used for the plain
 * addresses (on-chain / Spark / Arkade / Liquid), which are short enough to
 * show in full; long Lightning invoices stay compact by default. Either way the
 * user can tap to toggle. The toggle stops propagation so the surrounding row
 * keeps its own select-QR/copy behaviour.
 */
export function AddressChunks({
  value,
  defaultExpanded = false,
  collapsedLabel,
  forceExpanded = false,
}: {
  value: string;
  defaultExpanded?: boolean;
  /**
   * Shown above a head…tail preview while collapsed, naming the action rather
   * than leaving the user to guess what tapping the preview does. Used for
   * values nobody verifies character-by-character (a Lightning invoice runs
   * to hundreds of them) — the preview here is just "is this the shape of an
   * invoice", not a checkable comparison.
   */
  collapsedLabel?: string;
  /**
   * Flips the view open once, the moment it turns true — e.g. right after
   * `value` was copied, so the user can see in full what's now on their
   * clipboard. A one-shot nudge, not a controlled prop: the user can still
   * collapse it again afterwards.
   */
  forceExpanded?: boolean;
}) {
  const isLong = value.length > 20;
  const [expanded, setExpanded] = useState(defaultExpanded && isLong);

  useEffect(() => {
    if (forceExpanded && isLong) setExpanded(true);
  }, [forceExpanded, isLong]);

  if (expanded && isLong) {
    const slices = value.match(/.{1,4}/g) ?? [];
    return (
      <p
        className="mt-1 cursor-pointer whitespace-normal break-words font-mono text-tiny leading-relaxed"
        title="Show less"
        onClick={(event) => {
          event.stopPropagation();
          setExpanded(false);
        }}
      >
        {slices.map((slice, index) => (
          <span
            key={index}
            className={cn(
              "mr-1 inline-block last:mr-0",
              index === 0 || index === slices.length - 1 ? "font-bold text-white" : "text-white/65",
            )}
          >
            {slice}
          </span>
        ))}
      </p>
    );
  }

  if (isLong && collapsedLabel) {
    // A real slice of the value — enough to read across one or two lines —
    // rather than a bare label standing in for it. The button (not the whole
    // block) is what opens the full slice view, so a stray tap on the long
    // preview doesn't unexpectedly expand it.
    const previewHead = value.slice(0, 48);
    const previewTail = value.slice(-40);
    return (
      <div className="mt-1 space-y-1">
        <p className="whitespace-normal break-all font-mono text-tiny leading-snug text-muted-foreground">
          {previewHead}
          <span className="text-white/25">…</span>
          {previewTail}
        </p>
        <button
          type="button"
          className="flex items-center gap-1 font-display text-tiny font-bold text-primary"
          onClick={(event) => {
            event.stopPropagation();
            setExpanded(true);
          }}
        >
          {collapsedLabel}
          <Icon name="expand_more" className="text-icon-xxs" />
        </button>
      </div>
    );
  }

  const head = value.slice(0, 8);
  const tail = value.slice(-8);
  return (
    <p
      className={cn(
        "mt-0.5 truncate font-mono text-tiny text-muted-foreground",
        isLong && "cursor-pointer",
      )}
      title={isLong ? "Show full address" : undefined}
      onClick={(event) => {
        if (!isLong) return;
        event.stopPropagation();
        setExpanded(true);
      }}
    >
      {!isLong ? (
        value
      ) : (
        <>
          {head.slice(0, 4)} {head.slice(4)} <span className="text-white/25">…</span>{" "}
          {tail.slice(0, 4)} {tail.slice(4)}
          <Icon name="expand_more" className="ml-1 align-middle text-icon-xxs text-white/30" />
        </>
      )}
    </p>
  );
}
