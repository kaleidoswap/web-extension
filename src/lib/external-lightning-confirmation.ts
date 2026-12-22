import { getCurrentLanguage, type AppLanguage } from "@/i18n";
import { translateStaticText } from "@/i18n/static/runtime";
import type { LightningNwcStatusView } from "@/lib/runtime/background-api-protocol";

const RLN_SWITCH_CONFIRMATION =
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.";

export function confirmRlnExternalNodeSwitch(
  status: Pick<LightningNwcStatusView, "selectedNode" | "selectionIssue"> | null,
  confirm: (message: string) => boolean = window.confirm,
  language: AppLanguage = getCurrentLanguage(),
): boolean {
  if (
    status?.selectedNode !== "nwc" &&
    status?.selectedNode !== "lnd" &&
    status?.selectionIssue !== "conflict"
  ) {
    return true;
  }
  return confirm(translateStaticText(RLN_SWITCH_CONFIRMATION, language));
}
