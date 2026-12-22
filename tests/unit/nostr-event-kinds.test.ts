import { describe, expect, it } from "vitest";
import {
  formatNostrKind,
  nostrKindAction,
  nostrKindName,
  nostrKindShort,
} from "@/protocols/nostr/event-kinds";

describe("event-kinds", () => {
  it("names well-known kinds", () => {
    expect(nostrKindName(1)).toBe("Short Text Note");
    expect(nostrKindName(7)).toBe("Reaction");
    expect(nostrKindName(10133)).toBe("Payment Targets");
    expect(nostrKindName(30023)).toBe("Long-form Content");
  });

  it("describes payment target updates in plain language", () => {
    expect(nostrKindAction(10133)).toBe("Update your payment options");
  });

  it("returns undefined for unknown kinds", () => {
    expect(nostrKindName(987654)).toBeUndefined();
  });

  it("formats known kinds with name and number", () => {
    expect(formatNostrKind(1)).toBe("Short Text Note (kind 1)");
  });

  it("formats unknown kinds as bare kind N", () => {
    expect(formatNostrKind(987654)).toBe("kind 987654");
  });

  it("short label uses the name when known, else kind N", () => {
    expect(nostrKindShort(7)).toBe("Reaction");
    expect(nostrKindShort(987654)).toBe("kind 987654");
  });
});
