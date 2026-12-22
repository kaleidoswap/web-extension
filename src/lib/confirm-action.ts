interface ConfirmOptions {
  title?: string;
  confirmLabel?: string;
  /** Destructive action: the safe "keep" button becomes the primary, focused one. */
  keepLabel?: string;
}

export interface PendingConfirm extends ConfirmOptions {
  message: string;
  resolve: (confirmed: boolean) => void;
}

let pending: PendingConfirm | null = null;
const listeners = new Set<() => void>();

function setPending(next: PendingConfirm | null) {
  pending = next;
  listeners.forEach((listener) => listener());
}

export function subscribeConfirm(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** In-popup replacement for `window.confirm`, rendered by <ConfirmHost />. */
export function confirmAction(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  pending?.resolve(false);
  return new Promise((resolve) => setPending({ message, ...options, resolve }));
}

export function settleConfirm(confirmed: boolean) {
  const current = pending;
  setPending(null);
  current?.resolve(confirmed);
}

export function getPendingConfirm() {
  return pending;
}
