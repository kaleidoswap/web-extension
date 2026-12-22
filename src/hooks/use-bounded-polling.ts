import { useEffect, useRef } from "react";

type PollResult = "continue" | "stop";

interface UseBoundedPollingArgs {
  enabled: boolean;
  intervalMs: number;
  task: (signal: AbortSignal) => PollResult | Promise<PollResult>;
  /** Restart polling and invalidate outstanding results when the target changes. */
  scopeKey?: string;
  maxAttempts?: number;
  startImmediately?: boolean;
  onTimeout?: () => void;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function useBoundedPolling(args: UseBoundedPollingArgs): void {
  const {
    enabled,
    intervalMs,
    task,
    scopeKey,
    maxAttempts,
    startImmediately = true,
    onTimeout,
  } = args;

  const taskRef = useRef(task);
  const timeoutRef = useRef(onTimeout);
  taskRef.current = task;
  timeoutRef.current = onTimeout;

  useEffect(() => {
    if (!enabled) return;

    const controller = new AbortController();
    let attempts = 0;

    const run = async () => {
      if (!startImmediately) {
        await wait(intervalMs);
      }

      while (!controller.signal.aborted) {
        if (maxAttempts !== undefined && attempts >= maxAttempts) {
          timeoutRef.current?.();
          return;
        }

        attempts += 1;
        const result = await taskRef.current(controller.signal);
        if (controller.signal.aborted) return;
        if (result === "stop") return;

        await wait(intervalMs);
      }
    };

    void run();

    return () => {
      controller.abort();
    };
  }, [enabled, intervalMs, scopeKey, maxAttempts, startImmediately]);
}
