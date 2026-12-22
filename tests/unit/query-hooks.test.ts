// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNodeQuery, type UseNodeQueryResult } from "@/hooks/use-node-query";
import { usePolling } from "@/hooks/use-polling";
import { __resetForTests, fetchAndCache } from "@/lib/runtime/query-cache";

let root: Root;
let container: HTMLDivElement;
let result: UseNodeQueryResult<number>;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  __resetForTests();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  __resetForTests();
});
function Query({
  cacheKey,
  query,
  enabled = true,
}: {
  cacheKey: string;
  query: () => Promise<number>;
  enabled?: boolean;
}) {
  result = useNodeQuery(query, { cacheKey, enabled });
  return null;
}
it("uses a new key's fresh value and ignores the old pending response", async () => {
  await fetchAndCache("new", async () => 20);
  let finish!: (value: number) => void;
  const pending = () =>
    new Promise<number>((resolve) => {
      finish = resolve;
    });
  await act(async () => root.render(createElement(Query, { cacheKey: "old", query: pending })));
  const query = vi.fn(async () => 30);
  await act(async () => root.render(createElement(Query, { cacheKey: "new", query })));
  expect(result.data).toBe(20);
  expect(query).not.toHaveBeenCalled();
  await act(async () => finish(10));
  expect(result.data).toBe(20);
  expect(result.isRefreshing).toBe(false);
});
it("ignores a pending response after disabling a query", async () => {
  let finish!: (value: number) => void;
  const query = () =>
    new Promise<number>((resolve) => {
      finish = resolve;
    });
  await act(async () => root.render(createElement(Query, { cacheKey: "disabled", query })));
  await act(async () =>
    root.render(createElement(Query, { cacheKey: "disabled", query, enabled: false })),
  );
  await act(async () => finish(10));
  expect(result.data).toBeNull();
  expect(result.isLoading).toBe(false);
});
function Poll({ task }: { task: () => Promise<void> }) {
  usePolling(task, 100, true);
  return null;
}
it("waits for a poll to finish and cancels further scheduling on unmount", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const task = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => root.render(createElement(Poll, { task })));
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(task).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(task).toHaveBeenCalledTimes(2);
  await act(async () => root.render(null));
  await act(async () => finish());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(task).toHaveBeenCalledTimes(2);
});
it("continues polling after a rejected request", async () => {
  vi.useFakeTimers();
  const task = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  await act(async () => root.render(createElement(Poll, { task })));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(task).toHaveBeenCalledTimes(2);
});
