export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const SHAKE_OFFSETS = [0, -7, 6, -4, 3, -1, 0];

/** One-shot shake for a rejected input. No remount, so focus stays where it is. */
export function shake(element: Element | null): void {
  if (!element || prefersReducedMotion()) return;
  element.animate(
    SHAKE_OFFSETS.map((x) => ({ transform: `translateX(${x}px)` })),
    { duration: 420, easing: "cubic-bezier(0.36, 0.07, 0.19, 0.97)" },
  );
}

/**
 * Resolves once the browser has painted the current state, so work that blocks
 * the main thread starts with its progress UI already on screen. The timeout
 * covers a hidden document, where animation frames never fire.
 */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, 80);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        window.clearTimeout(timer);
        resolve();
      }),
    );
  });
}

export interface UnlockRevealOrigin {
  top: number;
  left: number;
  size: number;
}

let armedUnlockOrigin: UnlockRevealOrigin | null = null;

/** Records where the lock tile sits, for the reveal that follows a successful unlock. */
export function armUnlockReveal(tile: Element | null): void {
  if (!tile || prefersReducedMotion()) return;
  const rect = tile.getBoundingClientRect();
  armedUnlockOrigin = { top: rect.top, left: rect.left, size: rect.width };
}

export function disarmUnlockReveal(): void {
  armedUnlockOrigin = null;
}

export function armedUnlockRevealOrigin(): UnlockRevealOrigin | null {
  return armedUnlockOrigin;
}
