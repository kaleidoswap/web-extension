import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToHex } from "@noble/hashes/utils.js";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import {
  approveWebAppOrigin,
  getNostrConsentDecision,
  grantNostrConsent,
} from "@/background/permission-store";
import { NOSTR_HTTP_AUTH_KIND } from "@/protocols/nostr/http-auth";
import { bunkerConsentOrigin, dispatch, resolveBunkerConfirmation } from "@/protocols/nostr/nip46";
import { clearStorage } from "./setup";

const signerPriv = generateSecretKey();
const keys = { privateKey: bytesToHex(signerPriv), publicKey: getPublicKey(signerPriv) };
const clientPubkey = "a".repeat(64);
const session = {
  signerPubkey: keys.publicKey,
  relay: "wss://relay.example.test",
  secret: "",
  createdAt: Date.now(),
  authorizedClients: [clientPubkey],
};
const httpAuth = { method: "POST", url: "https://example.test/api/session?next=%2Fnotes" };

function requestWithTags(tags: string[][], created_at = Math.floor(Date.now() / 1000)) {
  return {
    id: "request",
    method: "sign_event",
    params: [JSON.stringify({ kind: NOSTR_HTTP_AUTH_KIND, content: "", tags, created_at })],
  };
}

describe("NIP-46 HTTP authorization review", () => {
  beforeEach(clearStorage);

  it("reviews the entire HTTP target even outside the event-tag preview and signs those exact tags", async () => {
    const preview = Array.from({ length: 8 }, (_, index) => ["label", String(index)]);
    const tags = [...preview, ["u", httpAuth.url], ["method", httpAuth.method]];
    const confirm = vi.fn().mockResolvedValue(true);

    const signed = await dispatch({
      request: requestWithTags(tags),
      session,
      clientPubkey,
      keys,
      signerPriv,
      confirm,
    });

    expect(confirm).toHaveBeenCalledWith(
      { type: "sign", kind: NOSTR_HTTP_AUTH_KIND },
      expect.objectContaining({
        params: expect.objectContaining({ httpAuth, tags, requireNostrReview: true }),
      }),
    );
    expect(JSON.parse(signed).tags).toEqual(tags);
  });

  it("rejects an ambiguous HTTP target before prompting", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    const request = requestWithTags([
      ["u", httpAuth.url],
      ["method", httpAuth.method],
      ["method", "GET"],
    ]);

    await expect(
      dispatch({ request, session, clientPubkey, keys, signerPriv, confirm }),
    ).rejects.toThrow("HTTP authorization needs one valid URL and method");
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    ["https://user:pass@example.test/", 0, "valid URL"],
    [httpAuth.url, -120, "timestamp"],
    [httpAuth.url, 120, "timestamp"],
  ])("rejects an invalid HTTP authorization before prompting", async (url, offset, message) => {
    const confirm = vi.fn().mockResolvedValue(true);
    const request = requestWithTags(
      [
        ["u", url],
        ["method", "POST"],
      ],
      Math.floor(Date.now() / 1000) + offset,
    );
    await expect(
      dispatch({ request, session, clientPubkey, keys, signerPriv, confirm }),
    ).rejects.toThrow(message);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("requires per-request review when the client has broad standing consent", async () => {
    const consentOrigin = bunkerConsentOrigin(clientPubkey);
    const op = { type: "sign", kind: NOSTR_HTTP_AUTH_KIND } as const;
    await approveWebAppOrigin(consentOrigin, ["nostr"]);
    await grantNostrConsent(consentOrigin, op, "all");
    await expect(getNostrConsentDecision(consentOrigin, op)).resolves.toBe("allow");
    const showUserConfirmation = vi.fn().mockResolvedValue({ approved: true });

    await expect(
      resolveBunkerConfirmation({
        consentOrigin,
        op,
        data: { type: "NOSTR_SIGN_EVENT", domain: "Nostr Connect (bunker)", params: { httpAuth } },
        showUserConfirmation,
      }),
    ).resolves.toBe(true);
    expect(showUserConfirmation).toHaveBeenCalledTimes(1);
  });
});
