interface PlatformNavigator {
  platform?: string;
  userAgentData?: { platform?: string };
}

/**
 * The modifier shown in the approve-shortcut hint: ⌘ on macOS, Ctrl elsewhere.
 * The key handler accepts either, so this only picks the label.
 */
export function approveShortcutModifier(nav: PlatformNavigator | undefined): "⌘" | "Ctrl" {
  const platform = nav?.userAgentData?.platform || nav?.platform || "";
  return /^mac/i.test(platform) ? "⌘" : "Ctrl";
}
