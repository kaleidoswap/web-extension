// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAnimatedNumber } from "@/hooks/use-animated-number";

let root: Root;
let result: ReturnType<typeof useAnimatedNumber>;

function Counter({ target, settled }: { target: number; settled: boolean }) {
  result = useAnimatedNumber(target, settled);
  return null;
}

async function render(target: number, settled: boolean) {
  await act(async () => root.render(createElement(Counter, { target, settled })));
}

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  // Reduced motion: the counter lands on its target without animation frames.
  window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

it("follows partial sums without reporting them as money arriving", async () => {
  await render(0, false);
  for (const target of [2_000, 3_000, 5_000]) {
    await render(target, false);
    expect(result.value).toBe(target);
    expect(result.positiveDelta).toBeNull();
  }

  await render(5_000, true);
  expect(result.value).toBe(5_000);
  expect(result.positiveDelta).toBeNull();
});

it("takes the first settled total as the baseline, whatever came before", async () => {
  await render(4_000, false);
  await render(5_000, true);
  expect(result.value).toBe(5_000);
  expect(result.positiveDelta).toBeNull();
});

it("reports a gain once the total is settled, then clears it", async () => {
  await render(5_000, true);
  await render(6_500, true);
  expect(result.value).toBe(6_500);
  expect(result.positiveDelta).toBe(1_500);

  await act(async () => vi.advanceTimersByTime(3_000));
  expect(result.positiveDelta).toBeNull();
});

it("stays quiet when a source drops out and the total is rebuilt", async () => {
  await render(5_000, true);
  await render(3_000, false);
  await render(5_000, false);
  await render(5_000, true);
  expect(result.value).toBe(5_000);
  expect(result.positiveDelta).toBeNull();
});
