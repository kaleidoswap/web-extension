import { describe, expect, it } from "vitest";
import { getProtocol } from "@/confirmation-popup/protocol";

describe("getProtocol", () => {
  it.each([
    ["RGB_LN_MAKE_INVOICE", "WebRGB-LN", "info"],
    ["RGB_LN_PAY_INVOICE", "WebRGB-LN", "info"],
    ["ASSET_SEND_REQUEST", "WebRGB", "info"],
    ["CREATE_RGB_INVOICE", "WebRGB", "info"],
    ["RGB_INVOICE", "WebRGB", "info"],
    ["RGB_CANCEL_RECEIVE", "WebRGB", "info"],
    ["RGB_SIGN_PSBT", "WebRGB", "info"],
    ["RGB_SIGN_MESSAGE", "WebRGB", "info"],
    ["RGB_CREATE_UTXOS", "WebRGB", "info"],
    ["RGB_ISSUE_ASSET", "WebRGB", "info"],
    ["NOSTR_SIGN_EVENT", "Nostr", "primary"],
    ["NOSTR_NIP44_DECRYPT", "Nostr", "primary"],
    ["WEBBTC_SIGN_PSBT", "WebBTC", "warning"],
    ["WEBBTC_SEND_TRANSACTION", "WebBTC", "warning"],
    ["BITCOINWALLET_SIGN_MESSAGE", "WebBTC", "warning"],
    ["WEBLN_SEND_PAYMENT", "WebLN", "warning"],
    ["WEBLN_MAKE_INVOICE", "WebLN", "warning"],
    ["REQUEST_PAYMENT", "WebLN", "warning"],
    ["LNURL_WITHDRAW", "WebLN", "warning"],
    ["SIGN_MESSAGE", "WebLN", "warning"],
  ])("%s → %s", (type, label, tone) => {
    expect(getProtocol(type)).toEqual({ label, tone });
  });

  it.each([
    ["nostr", "Nostr", "primary"],
    ["webln", "WebLN", "warning"],
    ["webbtc", "WebBTC", "warning"],
    ["webrgb", "WebRGB", "info"],
  ])("CONNECT_WEBAPP from %s → %s", (provider, label, tone) => {
    expect(getProtocol("CONNECT_WEBAPP", { provider })).toEqual({ label, tone });
  });

  it("marks a connect prompt persisted before the provider field by its Nostr flag", () => {
    expect(getProtocol("CONNECT_WEBAPP", { nostr: true })).toEqual({
      label: "Nostr",
      tone: "primary",
    });
  });

  it.each([
    ["CONNECT_WEBAPP", {}],
    ["CONNECT_WEBAPP", { provider: "toString" }],
    ["CONNECT_WEBAPP", { provider: "evil" }],
    ["UNLOCK_WALLET", {}],
    ["SOMETHING_NEW", {}],
  ])("%s %j shows no badge instead of guessing WebLN", (type, params) => {
    expect(getProtocol(type, params)).toBeNull();
  });
});
