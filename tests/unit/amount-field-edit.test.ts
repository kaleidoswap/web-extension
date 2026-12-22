// @vitest-environment jsdom
//
// The Send and Swap amount fields group sats as they are typed. Grouping is
// display only — the parsed amount is exactly the digits typed — and the
// caret stays after the same digits however the separators move.

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyAmountFieldEdit,
  editAmountField,
  focusedInputWithValue,
  parseDisplayAmount,
} from "@/lib/assets/amounts";

/** Type into `previous` at `at` (or replace [at, end)), as the browser would. */
function typeAt(previous: string, text: string, at: number, end = at) {
  const value = previous.slice(0, at) + text + previous.slice(end);
  return editAmountField({
    value,
    caret: at + text.length,
    previous,
    precision: 0,
    allowGrouping: true,
  });
}

/** Backspace (or Delete) at caret `at` in `previous`. */
function deleteAt(previous: string, at: number, forward = false) {
  const removed = forward ? at : at - 1;
  return editAmountField({
    value: previous.slice(0, removed) + previous.slice(removed + 1),
    caret: removed,
    previous,
    precision: 0,
    allowGrouping: true,
    inputType: forward ? "deleteContentForward" : "deleteContentBackward",
  });
}

describe("editAmountField: sats", () => {
  it("groups each keystroke and keeps the parsed amount", () => {
    let value = "";
    for (const digit of "1284500") value = typeAt(value, digit, value.length).value;
    expect(value).toBe("1,284,500");
    expect(parseDisplayAmount(value, 0)).toBe(1_284_500);
  });

  it("keeps the caret after the same digits when a digit is typed mid-number", () => {
    // Typing "1" after the first "9" of "999,999" adds a group: the caret
    // stays after "91", now past a new separator.
    const edit = typeAt("999,999", "1", 1);
    expect(edit.value).toBe("9,199,999");
    expect(edit.value.slice(0, edit.caret!)).toBe("9,1");

    // At the end, the caret follows the new last digit.
    expect(typeAt("999", "9", 3)).toEqual({ value: "9,999", caret: 5 });

    // When grouping doesn't move, the browser's caret is already right.
    expect(typeAt("21,000", "5", 1)).toEqual({ value: "251,000", caret: null });
  });

  it("deletes the digit before a separator on Backspace, not just the separator", () => {
    // Caret right after the comma of "21,000".
    const edit = deleteAt("21,000", 3);
    expect(edit.value).toBe("2,000");
    expect(edit.value.slice(0, edit.caret!)).toBe("2");
    expect(parseDisplayAmount(edit.value, 0)).toBe(2_000);

    const inner = deleteAt("1,234,567", 6);
    expect(inner.value).toBe("123,567");
    expect(inner.value.slice(0, inner.caret!)).toBe("123");
  });

  it("deletes the digit after a separator on forward Delete", () => {
    const edit = deleteAt("21,000", 2, true);
    expect(edit.value).toBe("2,100");
    expect(parseDisplayAmount(edit.value, 0)).toBe(2_100);
    expect(edit.value.slice(0, edit.caret!).replace(/,/g, "")).toBe("21");
  });

  it("regroups a plain digit deletion and keeps the caret", () => {
    // Backspace on the "1" of "21,000".
    const edit = deleteAt("21,000", 2);
    expect(edit).toEqual({ value: "2,000", caret: null });
    // Dropping below a group boundary removes the separator; the caret stays
    // after the same digits.
    expect(deleteAt("1,234", 5)).toEqual({ value: "123", caret: 3 });
    expect(deleteAt("1,234", 1)).toEqual({ value: "234", caret: 0 });
  });

  it("groups a paste of plain digits, and keeps the caret after it", () => {
    const edit = typeAt("", "250000", 0);
    expect(edit).toEqual({ value: "250,000", caret: 7 });
    const inserted = typeAt("1,000", "2345", 1);
    expect(inserted.value).toBe("12,345,000");
    expect(inserted.value.slice(0, inserted.caret!)).toBe("12,345");
  });

  it("replaces a select-all with the new value", () => {
    expect(typeAt("1,284,500", "7", 0, 9)).toEqual({ value: "7", caret: null });
    expect(typeAt("1,284,500", "21000", 0, 9)).toEqual({ value: "21,000", caret: 6 });
  });

  it("regroups when a selection is replaced or deleted", () => {
    // "234,5" of "1,234,567" selected and deleted.
    expect(typeAt("1,234,567", "", 2, 7)).toEqual({ value: "167", caret: 1 });
    // "4,5" replaced by "9".
    const replaced = typeAt("1,234,567", "9", 4, 7);
    expect(replaced.value).toBe("123,967");
    expect(replaced.value.slice(0, replaced.caret!)).toBe("123,9");
  });

  it("leaves separators the user typed alone, so validation still refuses them", () => {
    const edit = typeAt("", "1,5", 0);
    expect(edit.value).toBe("1,5");
    expect(parseDisplayAmount(edit.value, 0)).toBe(0);
    // Also when pasted over a grouped amount.
    expect(typeAt("21,000", "29,00", 0, 6).value).toBe("29,00");
  });
});

describe("editAmountField: decimal amounts are not grouped", () => {
  it("leaves BTC and token input as typed", () => {
    expect(
      editAmountField({
        value: "12345.678",
        caret: 9,
        previous: "12345.67",
        precision: 8,
        allowGrouping: true,
      }),
    ).toEqual({ value: "12345.678", caret: null });
    // A token with precision 0 never takes sats grouping.
    expect(
      editAmountField({
        value: "12345",
        caret: 5,
        previous: "1234",
        precision: 0,
        allowGrouping: false,
      }),
    ).toEqual({ value: "12345", caret: null });
  });

  it("keeps the caret around the point when sanitising drops characters", () => {
    const edit = editAmountField({
      value: "1a.5",
      caret: 2,
      previous: "1.5",
      precision: 8,
      allowGrouping: true,
    });
    expect(edit).toEqual({ value: "1.5", caret: 1 });
  });
});

describe("applyAmountFieldEdit", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("puts the caret back after the controlled input re-renders", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    // "1" typed after the first "9" of "999,999", as the browser reports it.
    input.value = "9199,999";
    input.setSelectionRange(2, 2);

    const next = applyAmountFieldEdit(input, input.value, {
      previous: "999,999",
      precision: 0,
      allowGrouping: true,
    });
    expect(next).toBe("9,199,999");

    input.value = next; // React renders the new value; the caret jumps to the end.
    frames.forEach((cb) => cb(0));
    expect(input.selectionStart).toBe(3);
  });

  it("finds the focused field by its value when only the string is passed", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.value = "21,000";
    input.focus();
    expect(focusedInputWithValue("21,000")).toBe(input);
    expect(focusedInputWithValue("21,0000")).toBeNull();
  });
});
