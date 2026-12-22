import { AlertBanner } from "kaleido-ui";

import { useLiquidSyncWarning } from "@/hooks/use-liquid-sync-warning";
import { getLiquidConnectionNotice } from "@/lib/liquid-connection-notice";

export function LiquidConnectionBanner({
  configured,
  connected,
  connecting,
}: {
  configured: boolean;
  connected: boolean;
  connecting: boolean;
}) {
  const fallbackWarning = useLiquidSyncWarning();
  const notice = getLiquidConnectionNotice(configured, connected, connecting, fallbackWarning);
  if (!notice) return null;

  return (
    <div className="px-3 pt-1" role="status" aria-live="polite">
      <AlertBanner
        variant="warning"
        icon="warning"
        className="items-start bg-warning/10 text-warning"
      >
        <div>
          <p className="text-xs font-bold">{notice.title}</p>
          <p className="mt-0.5 text-xxs leading-snug text-warning/80">{notice.message}</p>
        </div>
      </AlertBanner>
    </div>
  );
}
