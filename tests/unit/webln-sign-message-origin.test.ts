import { beforeEach, describe, expect, test, vi } from "vitest";
import { verifyLnMessage } from "@/lib/wallet/ln-message-sign";

import { handleBitcoinMessage } from "@/background/bitcoin-messages";
import type { WebappHandlerContext } from "@/background/webapp-handler-types";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function request(origin: string, message = "hello", mnemonic: string | null = MNEMONIC) {
  const protocolManager = { signMessage: vi.fn(async () => "adapter-signature") };
  const ctx = {
    type: "WEBLN_SIGN_MESSAGE",
    params: { message },
    origin,
    domain: new URL(origin).host,
    protocolManager,
    adapter: {},
    getWalletMnemonic: () => mnemonic,
    getActiveBitcoinNetwork: async () => "signet",
    handleWebAppRequest: vi.fn(),
    showUserConfirmation: vi.fn(async () => true),
    runWithAuthority: (work: () => unknown) => work(),
  } as unknown as WebappHandlerContext;
  return { ctx, protocolManager };
}

async function signerPubkey(origin: string, message = "hello") {
  const { ctx, protocolManager } = request(origin, message);
  const result = (await handleBitcoinMessage(ctx)) as { message: string; signature: string };
  expect(protocolManager.signMessage).not.toHaveBeenCalled();
  expect(result.message).toBe(message);
  return verifyLnMessage(message, result.signature);
}

describe("WEBLN_SIGN_MESSAGE", () => {
  beforeEach(() => vi.clearAllMocks());

  test("signs with a key bound to the requesting origin", async () => {
    const a = await signerPubkey("https://a.example");
    expect(await signerPubkey("https://a.example", "other")).toBe(a);
    expect(await signerPubkey("https://b.example")).not.toBe(a);
  });

  test("rejects when the wallet is locked", async () => {
    const { ctx } = request("https://a.example", "hello", null);
    await expect(handleBitcoinMessage(ctx)).rejects.toThrow("Wallet is locked");
  });
});
