/**
 * Confirmation popup window placement.
 *
 * `chrome.windows.create` had no `left`/`top` before this fix, so the popup
 * landed wherever Chrome/the window manager defaulted it — often a corner,
 * and on tiling WMs (Hyprland, i3, sway, …) an unpredictable tile. Centering
 * it over the current browser window is a strictly better default; it's
 * also what tiling-WM floating rules typically key their placement off of.
 */
import { describe, expect, it } from "vitest";
import { centeredPopupBounds } from "@/background/messages";
import { besidePopupBounds } from "@/background/confirmations";

describe("centeredPopupBounds", () => {
  it("returns just width/height when no reference window is known", () => {
    expect(centeredPopupBounds(400, 560, null)).toEqual({ width: 400, height: 560 });
  });

  it("centers the popup over the reference window", () => {
    const reference = { left: 100, top: 50, width: 1600, height: 900 };
    expect(centeredPopupBounds(400, 560, reference)).toEqual({
      width: 400,
      height: 560,
      left: 100 + (1600 - 400) / 2,
      top: 50 + (900 - 560) / 2,
    });
  });

  it("rounds fractional centers to whole pixels", () => {
    const reference = { left: 0, top: 0, width: 1601, height: 901 };
    const bounds = centeredPopupBounds(400, 560, reference);
    expect(Number.isInteger(bounds.left)).toBe(true);
    expect(Number.isInteger(bounds.top)).toBe(true);
  });
});

describe("besidePopupBounds", () => {
  const centered = { width: 400, height: 560, left: 760, top: 220 };

  it("leaves a popup opened in front where it is", () => {
    expect(besidePopupBounds(centered, false)).toEqual(centered);
  });

  it("moves a popup opened behind another clear of it", () => {
    const beside = besidePopupBounds(centered, true);
    expect(beside.left! + beside.width).toBeLessThanOrEqual(centered.left);
    expect(beside.top).toBe(centered.top);
  });

  it("lets the browser place it when there is no reference window", () => {
    expect(besidePopupBounds({ width: 400, height: 560 }, true)).toEqual({
      width: 400,
      height: 560,
    });
  });
});
