import { describe, expect, it } from "vitest";
import { getErrorMessage, getErrorCode, isConnectionError } from "@/lib/error";
import {
  ConnectionError,
  ErrorCode,
  ProtocolError,
} from "@/protocols/types/base";

describe("getErrorMessage", () => {
  it("returns the message from an Error instance", () => {
    expect(getErrorMessage(new Error("boom"))).toBe("boom");
  });

  it("returns the original string when the thrown value is a non-empty string", () => {
    expect(getErrorMessage("plain string failure")).toBe("plain string failure");
  });

  it("falls back to the default for empty strings", () => {
    expect(getErrorMessage("")).toBe("An unexpected error occurred");
  });

  it("falls back to the default for null/undefined/objects/numbers", () => {
    expect(getErrorMessage(null)).toBe("An unexpected error occurred");
    expect(getErrorMessage(undefined)).toBe("An unexpected error occurred");
    expect(getErrorMessage(42)).toBe("An unexpected error occurred");
    expect(getErrorMessage({ message: "looks like an error" })).toBe(
      "An unexpected error occurred",
    );
  });

  it("honors a custom fallback", () => {
    expect(getErrorMessage(undefined, "custom default")).toBe("custom default");
    expect(getErrorMessage(null, "")).toBe("");
  });

  it("preserves subclass messages (ProtocolError extends Error)", () => {
    const err = new ProtocolError("connect failed", "SPARK", "SOME_CODE");
    expect(getErrorMessage(err)).toBe("connect failed");
  });
});

describe("getErrorCode", () => {
  it("returns the code from a ProtocolError", () => {
    const err = new ProtocolError("nope", "SPARK", "MY_CODE");
    expect(getErrorCode(err)).toBe("MY_CODE");
  });

  it("returns undefined for a ProtocolError without a code", () => {
    const err = new ProtocolError("nope", "SPARK");
    expect(getErrorCode(err)).toBeUndefined();
  });

  it("returns the code from a plain object with string `code`", () => {
    expect(getErrorCode({ code: "EFOO", message: "bar" })).toBe("EFOO");
  });

  it("ignores non-string code fields (duck-typing must not pick up numbers)", () => {
    expect(getErrorCode({ code: 42 })).toBeUndefined();
    expect(getErrorCode({ code: null })).toBeUndefined();
  });

  it("returns undefined for primitives and Error instances without a code", () => {
    expect(getErrorCode(new Error("boom"))).toBeUndefined();
    expect(getErrorCode("string")).toBeUndefined();
    expect(getErrorCode(null)).toBeUndefined();
    expect(getErrorCode(undefined)).toBeUndefined();
    expect(getErrorCode(42)).toBeUndefined();
  });
});

describe("isConnectionError", () => {
  it("matches ConnectionError subclass", () => {
    const err = new ConnectionError("disconnected", "SPARK");
    expect(isConnectionError(err)).toBe(true);
  });

  it("matches any ProtocolError stamped with CONNECTION_ERROR code", () => {
    const err = new ProtocolError("dropped", "RGB_LN", ErrorCode.CONNECTION_ERROR);
    expect(isConnectionError(err)).toBe(true);
  });

  it("matches a duck-typed object with the right code string", () => {
    expect(isConnectionError({ code: ErrorCode.CONNECTION_ERROR })).toBe(true);
  });

  it("rejects ProtocolError with a different code", () => {
    expect(isConnectionError(new ProtocolError("bad", "SPARK", "OTHER"))).toBe(
      false,
    );
  });

  it("rejects plain Error / primitives / null", () => {
    expect(isConnectionError(new Error("dropped"))).toBe(false);
    expect(isConnectionError("dropped")).toBe(false);
    expect(isConnectionError(null)).toBe(false);
    expect(isConnectionError(undefined)).toBe(false);
  });
});
