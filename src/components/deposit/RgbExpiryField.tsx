import { useState, type ChangeEvent } from "react";
import { Button, cn, Icon } from "kaleido-ui";

import { DAY_SEC, formatDurationLong, HOUR_SEC, MINUTE_SEC } from "./duration";
import { BottomSheet } from "./rgb-form-primitives";
import { RGB_INPUT_CLASS } from "./rgb-form-styles";

const EXPIRY_PRESETS: Array<{ label: string; seconds: number }> = [
  { label: "10 minutes", seconds: 10 * MINUTE_SEC },
  { label: "1 hour", seconds: HOUR_SEC },
  { label: "6 hours", seconds: 6 * HOUR_SEC },
  { label: "1 day", seconds: DAY_SEC },
  { label: "7 days", seconds: 7 * DAY_SEC },
];

/**
 * Invoice-lifetime setting: one line showing the current expiry with a Change
 * button, and a sheet to pick a different one. Shared by both RGB receive paths
 * (on-chain `createRgbInvoice` and RGB-over-Lightning), which both take an
 * expiry and should offer the same choices.
 */
export function RgbExpiryField({
  expirySeconds,
  onExpiryChange,
}: {
  expirySeconds: number;
  onExpiryChange: (seconds: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(
    () => !EXPIRY_PRESETS.some((preset) => preset.seconds === expirySeconds),
  );

  const handleCustomChange = (event: ChangeEvent<HTMLInputElement>) => {
    const minutes = Number(event.target.value.replace(/[^\d]/g, ""));
    if (!Number.isFinite(minutes)) return;
    onExpiryChange(Math.max(1, minutes) * MINUTE_SEC);
  };

  return (
    <>
      <div className="flex items-center justify-between gap-2 rounded-xl bg-white/3 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon name="schedule" className="flex-shrink-0 text-icon-sm text-white/35" />
          <div className="min-w-0">
            <p className="text-xxs font-bold uppercase tracking-widest text-white/40">Expires in</p>
            <p
              className="mt-0.5 truncate text-xs font-bold text-white"
              data-testid="rgb-receive-expiry-value"
            >
              {formatDurationLong(expirySeconds)}
            </p>
          </div>
        </div>
        <button
          type="button"
          data-testid="rgb-receive-expiry-change"
          onClick={() => setOpen(true)}
          className="flex flex-shrink-0 items-center gap-1 rounded-full bg-white/5 px-2.5 py-1 text-xxs font-bold text-primary transition-all hover:bg-white/10 active:scale-[0.97]"
        >
          <Icon name="edit" className="text-icon-xxs" />
          Change
        </button>
      </div>

      <BottomSheet
        open={open}
        onClose={() => setOpen(false)}
        title="Invoice expiry"
        testId="rgb-expiry-sheet"
      >
        <p className="px-1 text-xxs leading-snug text-white/55">
          How long the sender has to pay this invoice.
        </p>

        <div className="space-y-1">
          {EXPIRY_PRESETS.map((preset) => {
            const active = !custom && expirySeconds === preset.seconds;
            return (
              <button
                key={preset.seconds}
                type="button"
                data-testid={`rgb-receive-expiry-${preset.seconds}`}
                data-active={active}
                onClick={() => {
                  setCustom(false);
                  onExpiryChange(preset.seconds);
                }}
                className={cn(
                  "flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition-all active:scale-[0.99]",
                  active
                    ? "bg-primary/15 text-primary"
                    : "bg-white/5 text-white/80 hover:bg-white/8",
                )}
              >
                <span className="text-xs font-bold">{preset.label}</span>
                {active && <Icon name="check" className="text-icon-sm" />}
              </button>
            );
          })}

          <button
            type="button"
            data-testid="rgb-receive-expiry-custom"
            data-active={custom}
            onClick={() => setCustom(true)}
            className={cn(
              "flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition-all active:scale-[0.99]",
              custom ? "bg-primary/15 text-primary" : "bg-white/5 text-white/80 hover:bg-white/8",
            )}
          >
            <span className="text-xs font-bold">Custom</span>
            {custom && <Icon name="check" className="text-icon-sm" />}
          </button>
        </div>

        {custom && (
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              value={String(Math.max(1, Math.round(expirySeconds / MINUTE_SEC)))}
              onChange={handleCustomChange}
              data-testid="rgb-receive-expiry-minutes"
              className={RGB_INPUT_CLASS}
            />
            <span className="flex-shrink-0 text-xxs font-bold uppercase tracking-widest text-white/40">
              minutes
            </span>
          </div>
        )}

        <Button variant="cta" size="cta" onClick={() => setOpen(false)}>
          Use {formatDurationLong(expirySeconds)}
        </Button>
      </BottomSheet>
    </>
  );
}
