import { AlertBanner } from "kaleido-ui";

import { useRgbL1PreviousData } from "@/hooks/use-rgb-l1-previous-data";

export function RgbL1PreviousDataBanner({ connected }: { connected: boolean }) {
  const { pending, acknowledge } = useRgbL1PreviousData();
  if (!connected || !pending) return null;

  return (
    <div className="px-3 pt-1" role="status" aria-live="polite">
      <AlertBanner variant="warning" icon="warning" className="items-start">
        <div className="min-w-0">
          <p className="text-xs font-bold">Earlier RGB data found</p>
          <p className="mt-0.5 text-xxs leading-snug text-white/70">
            Data from an earlier version of this wallet was found and left untouched. RGB receives
            and sends, bitcoin sends and cloud backup uploads from this account are paused so that
            data is not overwritten. Restore your cloud backup, or continue with a new RGB wallet if
            you held no RGB assets there.
          </p>
          <button
            type="button"
            onClick={acknowledge}
            className="mt-2 rounded-full bg-white/10 px-3 py-1 text-xxs font-bold text-white hover:bg-white/15"
          >
            Continue with a new wallet
          </button>
        </div>
      </AlertBanner>
    </div>
  );
}
