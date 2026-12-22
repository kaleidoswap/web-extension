import type { ReactNode } from "react";
import {
  AccountHeaderIcons,
  Button,
  Icon,
  ScrollArea,
  type AccountSettingsProtocol,
} from "kaleido-ui";

/**
 * kaleido-ui's AccountSettingsShell, with the content in the extension's
 * ScrollArea instead of a native `overflow-y-auto` main, so account settings
 * pages scroll with the same overlay scrollbar as the rest of the popup.
 */
export function SettingsShell({
  accountId,
  title,
  subtitle,
  children,
  onBack,
}: {
  accountId: AccountSettingsProtocol;
  title: string;
  subtitle: string;
  children: ReactNode;
  onBack?: () => void;
}) {
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground">
      <header className="flex h-14 shrink-0 items-center gap-2 px-2">
        {onBack && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xl"
            onClick={onBack}
            aria-label="Go back"
          >
            <Icon name="arrow_back" size="xl" />
          </Button>
        )}
        <AccountHeaderIcons accountId={accountId} />
        <h1 className="text-lg font-bold text-foreground">{title}</h1>
      </header>
      <ScrollArea
        className="flex-1"
        viewportAs="main"
        viewportClassName="space-y-6 overflow-x-hidden px-5 pb-28 pt-2"
      >
        {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
        {children}
      </ScrollArea>
    </div>
  );
}
