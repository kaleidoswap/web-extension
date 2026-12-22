import { describe, expect, it, vi } from "vitest";
import { createActivityTracker } from "@/hooks/use-activity-tracker";

// We test the pure `createActivityTracker` factory (the React hook is just a
// useEffect wrapper around it). That keeps the test cohort fast — no
// renderer + no jsdom DOM API needed beyond EventTarget which is built into
// node 20+.

function makeTarget(): EventTarget {
  return new EventTarget();
}

describe("createActivityTracker", () => {
  it("pings onActivity on attach()-listed events", () => {
    const target = makeTarget();
    const onActivity = vi.fn();
    const tracker = createActivityTracker(onActivity, { target, throttleMs: 0 });

    tracker.attach();
    target.dispatchEvent(new Event("mousemove"));
    target.dispatchEvent(new Event("keydown"));
    target.dispatchEvent(new Event("scroll"));

    expect(onActivity).toHaveBeenCalledTimes(3);
  });

  it("listens for the full activity event set (mouse + keyboard + scroll + touch + click + wheel)", () => {
    const target = makeTarget();
    const onActivity = vi.fn();
    createActivityTracker(onActivity, { target, throttleMs: 0 }).attach();

    const events = [
      "mousemove",
      "mousedown",
      "keydown",
      "scroll",
      "touchstart",
      "click",
      "wheel",
    ];
    for (const event of events) target.dispatchEvent(new Event(event));

    expect(onActivity).toHaveBeenCalledTimes(events.length);
  });

  it("throttles pings to once per throttleMs window", () => {
    const target = makeTarget();
    const onActivity = vi.fn();
    let now = 1000;
    const tracker = createActivityTracker(onActivity, {
      target,
      throttleMs: 30_000,
      now: () => now,
    });
    tracker.attach();

    // First event in the window — pings.
    target.dispatchEvent(new Event("mousemove"));
    expect(onActivity).toHaveBeenCalledTimes(1);

    // 29s later — still in the throttle window.
    now += 29_000;
    target.dispatchEvent(new Event("mousemove"));
    target.dispatchEvent(new Event("keydown"));
    target.dispatchEvent(new Event("scroll"));
    expect(onActivity).toHaveBeenCalledTimes(1);

    // 31s after the first ping — outside the window, next event pings again.
    now += 2_000;
    target.dispatchEvent(new Event("mousemove"));
    expect(onActivity).toHaveBeenCalledTimes(2);
  });

  it("the returned detach() removes every listener", () => {
    const target = makeTarget();
    const onActivity = vi.fn();
    const detach = createActivityTracker(onActivity, { target, throttleMs: 0 }).attach();

    target.dispatchEvent(new Event("mousemove"));
    expect(onActivity).toHaveBeenCalledTimes(1);

    detach();

    target.dispatchEvent(new Event("mousemove"));
    target.dispatchEvent(new Event("keydown"));
    target.dispatchEvent(new Event("scroll"));
    target.dispatchEvent(new Event("touchstart"));
    target.dispatchEvent(new Event("click"));
    target.dispatchEvent(new Event("wheel"));
    target.dispatchEvent(new Event("mousedown"));
    // Still 1 — every listener detached.
    expect(onActivity).toHaveBeenCalledTimes(1);
  });

  it("no-ops in a non-DOM environment (no window/target)", () => {
    // Explicitly pass an undefined target — simulates a server-side render
    // or a test environment without `window`. The factory must not throw
    // and `attach()` must return a callable detach.
    const tracker = createActivityTracker(vi.fn(), {
      target: undefined,
      throttleMs: 0,
    });
    const detach = tracker.attach();
    expect(typeof detach).toBe("function");
    expect(() => detach()).not.toThrow();
  });

  it("default throttleMs is 30_000ms", () => {
    const target = makeTarget();
    const onActivity = vi.fn();
    let now = 0;
    const tracker = createActivityTracker(onActivity, {
      target,
      now: () => now,
      // No throttleMs override — fall through to the default.
    });
    tracker.attach();

    target.dispatchEvent(new Event("mousemove"));
    expect(onActivity).toHaveBeenCalledTimes(1);

    // 29_999ms later — still throttled.
    now = 29_999;
    target.dispatchEvent(new Event("mousemove"));
    expect(onActivity).toHaveBeenCalledTimes(1);

    // 30_000ms — boundary, the next event pings.
    now = 30_000;
    target.dispatchEvent(new Event("mousemove"));
    expect(onActivity).toHaveBeenCalledTimes(2);
  });
});
