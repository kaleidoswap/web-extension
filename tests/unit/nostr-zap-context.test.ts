import { describe, expect, it, beforeEach } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { clearStorage } from "./setup";
import { makeBolt11 } from "../helpers/bolt11-fixture";
import { bolt11DescriptionHash, decodeBolt11Locally } from "@/lib/transfers/invoice-decode";
import {
  findRecentZapRequest,
  parseZapRequestEvent,
  parseZapReceiptEvent,
  recordSignedZapRequest,
  validateZapRequestDraft,
  validateZapReceiptForRequest,
} from "@/protocols/nostr/zap-context";

const SENDER = "11".repeat(32);
const RECIPIENT = "22".repeat(32);
const EVENT_ID = "33".repeat(32);

function zapEvent(overrides: Partial<{ tags: string[][]; id: string; pubkey: string }> = {}) {
  return {
    id: overrides.id ?? EVENT_ID,
    pubkey: overrides.pubkey ?? SENDER,
    kind: 9734,
    content: "nice post",
    tags: overrides.tags ?? [
      ["relays", "wss://relay.example"],
      ["amount", "21000"],
      ["lnurl", "lnurl1example"],
      ["p", RECIPIENT],
      ["e", EVENT_ID],
      ["k", "1"],
    ],
  };
}

function zapReceipt(overrides: Partial<{ tags: string[][]; id: string; pubkey: string }> = {}) {
  return {
    id: overrides.id ?? "44".repeat(32),
    pubkey: overrides.pubkey ?? "55".repeat(32),
    kind: 9735,
    content: "",
    tags: overrides.tags ?? [
      ["bolt11", "lnbc210n1example"],
      ["description", JSON.stringify(zapEvent())],
      ["p", RECIPIENT],
    ],
  };
}

describe("NIP-57 zap context", () => {
  beforeEach(() => clearStorage());

  it("validates the zap request tags needed for a receipt", () => {
    const parsed = validateZapRequestDraft(
      zapEvent({ id: undefined as unknown as string, pubkey: undefined as unknown as string }),
    );

    expect(parsed?.errors).toEqual([]);
    expect(parsed?.summary.amountSats).toBe(21);
    expect(parsed?.summary.recipient).toBe(RECIPIENT);
    expect(parsed?.summary.relays).toEqual(["wss://relay.example"]);
  });

  it("rejects zap requests that cannot produce a NIP-57 receipt", () => {
    const parsed = validateZapRequestDraft(zapEvent({ tags: [["amount", "21000"]] }));

    expect(parsed?.errors).toContain("zap request must include exactly one recipient p tag");
    expect(parsed?.errors).toContain("zap request must include at least one relay");
  });

  it("finds the zap request whose serialization the invoice's description_hash commits to", async () => {
    const event = zapEvent();
    const recorded = await recordSignedZapRequest("https://ditto.pub", event);
    expect(recorded?.id).toBe(EVENT_ID);

    const invoice = makeBolt11({
      amount: "210n",
      descriptionHash: bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(event)))),
    });
    await expect(findRecentZapRequest("https://ditto.pub", invoice)).resolves.toMatchObject({
      id: EVENT_ID,
      recipient: RECIPIENT,
      amountSats: 21,
    });
    // Another origin never sees it.
    await expect(findRecentZapRequest("https://other.example", invoice)).resolves.toBeUndefined();
  });

  it("matches the NIP-01 field order a client may serialize the zap request in", async () => {
    const event = { ...zapEvent(), created_at: 1_700_000_000, sig: "77".repeat(64) };
    await recordSignedZapRequest("https://ditto.pub", event);
    const canonical = JSON.stringify({
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags,
      content: event.content,
      sig: event.sig,
    });
    const invoice = makeBolt11({
      amount: "210n",
      descriptionHash: bytesToHex(sha256(new TextEncoder().encode(canonical))),
    });
    await expect(findRecentZapRequest("https://ditto.pub", invoice)).resolves.toMatchObject({
      id: EVENT_ID,
    });
  });

  it("gives no zap context to an invoice that only shares the zap's amount", async () => {
    await recordSignedZapRequest("https://ditto.pub", zapEvent());

    // Plain description, same 21 sats.
    const plain = makeBolt11({ amount: "210n", description: "same amount" });
    await expect(findRecentZapRequest("https://ditto.pub", plain)).resolves.toBeUndefined();
    // A description_hash over some other zap request.
    const other = makeBolt11({
      amount: "210n",
      descriptionHash: bytesToHex(
        sha256(new TextEncoder().encode(JSON.stringify(zapEvent({ id: "66".repeat(32) })))),
      ),
    });
    await expect(findRecentZapRequest("https://ditto.pub", other)).resolves.toBeUndefined();
    await expect(findRecentZapRequest("https://ditto.pub", undefined)).resolves.toBeUndefined();
  });

  it("gives no zap context when the invoice amount differs from the zap request's", async () => {
    const event = zapEvent();
    await recordSignedZapRequest("https://ditto.pub", event);
    const invoice = makeBolt11({
      amount: "990n",
      descriptionHash: bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(event)))),
    });
    await expect(findRecentZapRequest("https://ditto.pub", invoice)).resolves.toBeUndefined();
  });

  it("does not record malformed signed zap requests", async () => {
    const event = zapEvent({ tags: [["amount", "21000"]] });
    await expect(recordSignedZapRequest("https://ditto.pub", event)).resolves.toBeNull();
    const invoice = makeBolt11({
      amount: "210n",
      descriptionHash: bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(event)))),
    });
    await expect(findRecentZapRequest("https://ditto.pub", invoice)).resolves.toBeUndefined();
  });

  it("parses signed zap requests only when ids and pubkeys are present", () => {
    const parsed = parseZapRequestEvent(zapEvent({ id: "", pubkey: "" }));

    expect(parsed?.errors).toContain("missing signed event id");
    expect(parsed?.errors).toContain("missing sender pubkey");
  });

  it("validates NIP-57 receipts against the signed zap request", () => {
    const parsed = validateZapReceiptForRequest(zapReceipt(), {
      id: EVENT_ID,
      pubkey: SENDER,
      recipient: RECIPIENT,
      amountMsat: 21_000,
    });

    expect(parsed?.errors).toEqual([]);
    expect(parsed?.bolt11).toBe("lnbc210n1example");
    expect(parsed?.description?.id).toBe(EVENT_ID);
  });

  it("rejects receipts with an unrelated zap request description", () => {
    const parsed = validateZapReceiptForRequest(
      zapReceipt({
        tags: [
          ["bolt11", "lnbc210n1example"],
          ["description", JSON.stringify(zapEvent({ id: "66".repeat(32) }))],
        ],
      }),
      {
        id: EVENT_ID,
        pubkey: SENDER,
        recipient: RECIPIENT,
        amountMsat: 21_000,
      },
    );

    expect(parsed?.errors).toContain("zap receipt description does not match request id");
  });

  it("rejects malformed receipt descriptions", () => {
    const parsed = parseZapReceiptEvent(
      zapReceipt({
        tags: [
          ["description", "{not-json"],
          ["bolt11", "lnbc210n1example"],
        ],
      }),
    );

    expect(parsed?.errors).toContain("description tag must be valid zap request JSON");
  });
});

describe("BOLT11 description hash", () => {
  it("reads the h field of a signed invoice", () => {
    const hash = "ab".repeat(32);
    const invoice = makeBolt11({ amount: "210n", descriptionHash: hash });
    expect(bolt11DescriptionHash(invoice)).toBe(hash);
    expect(bolt11DescriptionHash(`lightning:${invoice.toUpperCase()}`)).toBe(hash);
    expect(decodeBolt11Locally(invoice)).toMatchObject({
      descriptionHash: hash,
      amountMsat: 21_000,
    });
  });

  it("is undefined for an invoice with a plain description or a broken checksum", () => {
    const invoice = makeBolt11({ amount: "210n", description: "coffee" });
    expect(bolt11DescriptionHash(invoice)).toBeUndefined();
    const tampered = makeBolt11({ amount: "210n", descriptionHash: "ab".repeat(32) });
    expect(
      bolt11DescriptionHash(tampered.slice(0, -1) + (tampered.endsWith("q") ? "p" : "q")),
    ).toBe(undefined);
  });
});
