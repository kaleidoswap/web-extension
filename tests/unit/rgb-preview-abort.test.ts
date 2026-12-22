import { describe, expect, it } from "vitest";

import {
  abortPreview,
  beginAbortablePreview,
  endAbortablePreview,
} from "@/background/rgb-preview-abort";

describe("abortable RGB previews", () => {
  it("aborts a running preview by its id, once", () => {
    const signal = beginAbortablePreview("a");
    expect(abortPreview("a")).toBe(true);
    expect(signal.aborted).toBe(true);
    expect(abortPreview("a")).toBe(false);
  });

  it("does not abort a preview that already finished", () => {
    const signal = beginAbortablePreview("b");
    endAbortablePreview("b", signal);
    expect(abortPreview("b")).toBe(false);
    expect(signal.aborted).toBe(false);
  });

  it("replaces and aborts an earlier preview that reuses the id", () => {
    const first = beginAbortablePreview("c");
    const second = beginAbortablePreview("c");
    expect(first.aborted).toBe(true);
    endAbortablePreview("c", first);
    expect(abortPreview("c")).toBe(true);
    expect(second.aborted).toBe(true);
  });
});
