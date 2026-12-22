/**
 * Every full identifier of an Intents swap, each one tap-to-copy. The screen
 * shows a shortened form; the clipboard always gets the whole value.
 */

import { useTranslation } from "react-i18next";
import { Icon } from "kaleido-ui";

import { useInlineCopy } from "@/hooks/use-inline-copy";
import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";
import { intentsSwapDetailFields, shortId } from "@/lib/intents/swap-details-text";

const COPY_ALL_KEY = "__all";

export function IntentsSwapIdsCard({
  swap,
  detailsText,
}: {
  swap: ArkadeIntentsSwapView;
  /** Every detail at once, for support; offered as "Copy details" when set. */
  detailsText?: string;
}) {
  const { t } = useTranslation();
  const { copiedKey, copy } = useInlineCopy();
  const fields = intentsSwapDetailFields(
    swap,
    t as (k: string, o?: Record<string, unknown>) => string,
  );
  return (
    <div className="space-y-1.5 rounded-2xl bg-card/70 p-4" data-testid="intents-swap-ids">
      {fields.map((field) =>
        field.copyable ? (
          <button
            key={field.key}
            type="button"
            title={field.value}
            onClick={() => copy(field.key, field.value)}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-1 py-1 text-left transition hover:bg-white/[0.05]"
            data-testid={`intents-copy-${field.key}`}
            data-value={field.value}
            data-copied={copiedKey === field.key ? "true" : undefined}
          >
            <span className="text-xxs text-muted-foreground">{field.label}</span>
            {copiedKey === field.key ? (
              <span
                className="flex items-center gap-1 text-xxs font-semibold text-primary"
                role="status"
              >
                <Icon name="check" size="sm" className="shrink-0" />
                {t("arkadeLive.copiedToClipboard")}
              </span>
            ) : (
              <span className="flex min-w-0 items-center gap-1 font-mono text-xxs">
                <span className="truncate">{shortId(field.value)}</span>
                <Icon name="content_copy" size="sm" className="shrink-0 text-muted-foreground" />
              </span>
            )}
          </button>
        ) : (
          <div
            key={field.key}
            className="flex items-center justify-between gap-2 px-1 py-1"
            data-testid={`intents-field-${field.key}`}
          >
            <span className="text-xxs text-muted-foreground">{field.label}</span>
            <span className="truncate text-right text-xxs">{field.value}</span>
          </div>
        ),
      )}
      <div className="flex items-center justify-between gap-2 px-1 pt-1">
        <p className="text-xxs text-muted-foreground">{t("arkadeLive.tapToCopy")}</p>
        {detailsText && (
          <button
            type="button"
            onClick={() => copy(COPY_ALL_KEY, detailsText)}
            className="flex shrink-0 items-center gap-1 text-xxs font-semibold text-primary"
            data-testid="intents-copy-details"
            data-copied={copiedKey === COPY_ALL_KEY ? "true" : undefined}
          >
            <Icon name={copiedKey === COPY_ALL_KEY ? "check" : "content_copy"} size="sm" />
            {copiedKey === COPY_ALL_KEY
              ? t("arkadeLive.detailsCopied")
              : t("paymentsUx.copyDetails")}
          </button>
        )}
      </div>
    </div>
  );
}
