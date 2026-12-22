import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "kaleido-ui";

/**
 * Copy to the clipboard and remember which control did it for a moment, so
 * that control can say "Copied" in place. Only a failure goes to a toast.
 */
export function useInlineCopy(resetMs = 2000) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback(
    (key: string, value: string) => {
      const fail = () => toast({ title: t("arkadeLive.copyFailed"), variant: "destructive" });
      const write = navigator.clipboard?.writeText(value);
      if (!write) {
        fail();
        return;
      }
      void write
        .then(() => {
          setCopiedKey(key);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopiedKey(null), resetMs);
        })
        .catch(fail);
    },
    [resetMs, t, toast],
  );

  return { copiedKey, copy };
}
