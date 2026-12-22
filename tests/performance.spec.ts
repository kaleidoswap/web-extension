import { writeFile, mkdir } from "node:fs/promises";
import { test, expect } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";

test("measures seeded dashboard startup and runtime request volume", async ({
  context,
  extensionId,
}) => {
  test.skip(process.env.RATE_BENCHMARK !== "1", "Opt-in benchmark; no timing threshold in CI");
  test.setTimeout(90_000);
  await context.addInitScript(() => {
    const metrics = { readyMs: 0, requests: {} as Record<string, number> };
    Object.assign(window, { __rateMetrics: metrics });
    let depth = 0;
    const wrap = (fn: typeof chrome.runtime.sendMessage) =>
      function (...args: unknown[]) {
        const action = (args[0] as { action?: string })?.action;
        if (depth === 0 && action) metrics.requests[action] = (metrics.requests[action] ?? 0) + 1;
        depth += 1;
        try {
          return Reflect.apply(fn, chrome.runtime, args);
        } finally {
          depth -= 1;
        }
      } as typeof chrome.runtime.sendMessage;
    let send = wrap(chrome.runtime.sendMessage);
    Object.defineProperty(chrome.runtime, "sendMessage", {
      configurable: true,
      get: () => send,
      set: (fn: typeof chrome.runtime.sendMessage) => {
        send = wrap(fn);
      },
    });
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="bottom-nav-dashboard"]')) {
        metrics.readyMs = performance.now();
        observer.disconnect();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  const samples = [];
  for (let i = 0; i < 5; i += 1) {
    const page = await openDashboard(context, extensionId, {
      includeUsdb: true,
      connectLiquid: true,
    });
    const startup = await page.evaluate(
      () =>
        (
          window as unknown as {
            __rateMetrics: { readyMs: number; requests: Record<string, number> };
          }
        ).__rateMetrics,
    );
    expect(startup.readyMs).toBeGreaterThan(0);
    let after20Seconds;
    if (i === 4) {
      await page.waitForTimeout(20_000);
      after20Seconds = await page.evaluate(
        () =>
          (
            window as unknown as {
              __rateMetrics: { readyMs: number; requests: Record<string, number> };
            }
          ).__rateMetrics.requests,
      );
    }
    samples.push({ startup, after20Seconds });
    await page.close();
  }
  const times = samples.map((sample) => sample.startup.readyMs).sort((a, b) => a - b);
  await mkdir("reports", { recursive: true });
  await writeFile(
    "reports/performance.json",
    JSON.stringify(
      {
        scenario:
          "Five seeded dashboard documents, mocked account RPCs, shared browser/service worker; readiness is dashboard DOM insertion, not live wallet synchronization",
        medianReadyMs: times[2],
        minReadyMs: times[0],
        maxReadyMs: times[4],
        samples,
      },
      null,
      2,
    ) + "\n",
  );
});
