import { ProviderRequestError } from "./provider-errors";
import { DAPP_QUEUE_WAIT_MS, MAX_WAITING_DAPP_REQUESTS } from "@/lib/runtime/dapp-request-queue";

const RATE_KEY = "dappConfirmationHistory";
const RATE_WINDOW_MS = 30_000;
const PER_ORIGIN_LIMIT = 4;
const TOTAL_LIMIT = 8;

interface PromptAttempt {
  origin: string;
  at: number;
}

// Charge before opening anything. A single outstanding action keeps one site
// from replacing another's focused approval window.
let actionPending = false;
const waiting: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
  if (!actionPending) {
    actionPending = true;
    return;
  }
  if (waiting.length >= MAX_WAITING_DAPP_REQUESTS) {
    throw new ProviderRequestError(
      "Too many wallet confirmations are waiting",
      "CONFIRMATION_RATE_LIMITED",
    );
  }
  await new Promise<void>((resolve, reject) => {
    const open = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const index = waiting.indexOf(open);
      if (index >= 0) waiting.splice(index, 1);
      reject(
        new ProviderRequestError("Wallet confirmation queue expired", "CONFIRMATION_RATE_LIMITED"),
      );
    }, DAPP_QUEUE_WAIT_MS);
    waiting.push(open);
  });
}

export async function withDappConfirmationLimit<T>(
  origin: string,
  confirm: () => Promise<T>,
): Promise<T> {
  await acquireSlot();
  try {
    const storage = chrome.storage.session ?? chrome.storage.local;
    const stored = (await storage.get(RATE_KEY))[RATE_KEY] as PromptAttempt[] | undefined;
    const now = Date.now();
    const attempts = (stored ?? []).filter(({ at }) => at > now - RATE_WINDOW_MS && at <= now);
    if (
      attempts.length >= TOTAL_LIMIT ||
      attempts.filter((attempt) => attempt.origin === origin).length >= PER_ORIGIN_LIMIT
    ) {
      throw new ProviderRequestError(
        "Too many wallet confirmation requests. Wait before trying again",
        "CONFIRMATION_RATE_LIMITED",
      );
    }
    await storage.set({ [RATE_KEY]: [...attempts, { origin, at: now }] });
    return await confirm();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else actionPending = false;
  }
}
