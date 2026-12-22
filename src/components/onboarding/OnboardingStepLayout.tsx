import type { ReactNode } from "react";
import { PageHeader, ScrollArea } from "kaleido-ui";

interface OnboardingStepLayoutProps {
  title: string;
  onBack?: () => void;
  /** Content rendered on the right side of the header (step dots, badge, …). */
  headerRight?: ReactNode;
  /** Classes for the ScrollArea viewport (per-step padding / alignment). */
  viewportClassName?: string;
  children: ReactNode;
  /** Optional fixed footer below the scroll area (primary action button[s]). */
  footer?: ReactNode;
}

/**
 * Shared shell for the header-based onboarding steps (password, backup, import,
 * accounts): full-height column with a PageHeader, a scrollable content
 * area, and an optional fixed footer.
 */
export function OnboardingStepLayout({
  title,
  onBack,
  headerRight,
  viewportClassName,
  children,
  footer,
}: OnboardingStepLayoutProps) {
  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title={title} onBack={onBack} right={headerRight} />
      <ScrollArea className="min-h-0 flex-1" viewportClassName={viewportClassName}>
        {children}
      </ScrollArea>
      {footer && <div className="px-6 pb-6 pt-4">{footer}</div>}
    </div>
  );
}
