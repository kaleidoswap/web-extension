import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mnemonicFromPasskeyPrf,
  createDerivedPasskeyWallet,
  recoverPasskeyWallet,
  unlockDerivedPasskeyWallet,
  parseDerivedPasskeyWallet,
  PASSKEY_WALLET_RP_ID,
  type PendingPasskeyWallet,
} from "@/lib/wallet/passkey-wallet";
import { parsePasskeyCredentialRecord, unlockMnemonicWithPasskey } from "@/lib/wallet/passkeys";
import { shouldAutoLock } from "@/lib/wallet/auto-lock";

const create = vi.fn();
const get = vi.fn();
const id = new Uint8Array([1, 2, 3, 4]);
function assertion(fill = 0, credentialId = id) {
  return {
    rawId: credentialId.buffer,
    getClientExtensionResults: () => ({
      prf: { results: { first: new Uint8Array(32).fill(fill).buffer } },
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("navigator", { credentials: { create, get } });
  vi.stubGlobal("window", {});
  vi.stubGlobal("PublicKeyCredential", class {});
  create.mockResolvedValue({
    rawId: id.buffer,
    getClientExtensionResults: () => ({ prf: { enabled: true } }),
  });
  get.mockImplementation(async () => assertion());
});
afterEach(() => vi.unstubAllGlobals());

describe("passkey-derived wallet identity", () => {
  it("pins a BIP39 known-answer vector and rejects malformed PRF outputs", () => {
    expect(mnemonicFromPasskeyPrf(new Uint8Array(32))).toBe(`${"abandon ".repeat(23)}art`);
    for (const length of [0, 16, 31, 33, 64])
      expect(() => mnemonicFromPasskeyPrf(new Uint8Array(length))).toThrow("invalid key material");
  });

  it("requires discoverability and user verification, then verifies get before committing", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const wallet = await createDerivedPasskeyWallet(save);
    expect(create.mock.calls[0][0].publicKey).toMatchObject({
      rp: { id: PASSKEY_WALLET_RP_ID },
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(get.mock.invocationCallOrder[0]);
    expect(get.mock.calls[0][0].publicKey).toMatchObject({
      rpId: PASSKEY_WALLET_RP_ID,
      userVerification: "required",
    });
    expect(new TextDecoder().decode(get.mock.calls[0][0].publicKey.extensions.prf.eval.first)).toBe(
      "Default",
    );
    expect(Object.keys(wallet.record).sort()).toEqual([
      "createdAt",
      "credentialId",
      "fingerprint",
      "label",
      "rpId",
      "version",
    ]);
    expect(parsePasskeyCredentialRecord(wallet.record)).toEqual(wallet.record);
  });

  it("restores the identical seed on a clean installation without a local credential ID or salt", async () => {
    const first = await createDerivedPasskeyWallet(async () => {});
    get.mockClear();
    const restored = await recoverPasskeyWallet();
    expect(restored.mnemonic).toBe(first.mnemonic);
    expect(restored.record.fingerprint).toBe(first.record.fingerprint);
    expect(get.mock.calls[0][0].publicKey.allowCredentials).toBeUndefined();
    expect(await unlockMnemonicWithPasskey(first.record)).toBe(first.mnemonic);
  });

  it("preserves a newly created credential for retry when the second ceremony is cancelled", async () => {
    let pending: PendingPasskeyWallet | undefined;
    get.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
    await expect(
      createDerivedPasskeyWallet(async (record) => {
        pending = record;
      }),
    ).rejects.toThrow("Cancelled");
    expect(pending?.credentialId).toBe("AQIDBA");
    const resumed = await recoverPasskeyWallet(pending);
    expect(resumed.record.credentialId).toBe(pending?.credentialId);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("never downgrades to passwords or generates a random seed when PRF is unavailable", async () => {
    get.mockResolvedValue({ rawId: id.buffer, getClientExtensionResults: () => ({}) });
    await expect(recoverPasskeyWallet()).rejects.toThrow("WebAuthn PRF");
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a changed credential, PRF secret, RP, label, and fingerprint", async () => {
    const { record } = await recoverPasskeyWallet();
    get.mockImplementationOnce(async () => assertion(0, new Uint8Array([5, 6, 7, 8])));
    await expect(unlockDerivedPasskeyWallet(record)).rejects.toThrow("different passkey");
    get.mockImplementationOnce(async () => assertion(1));
    await expect(unlockDerivedPasskeyWallet(record)).rejects.toThrow("does not match");
    for (const patch of [
      { rpId: "attacker.test" },
      { label: "default" },
      { fingerprint: "" },
      { version: 3 },
      { credentialId: "%%%" },
    ]) {
      expect(parseDerivedPasskeyWallet({ ...record, ...patch })).toBeNull();
      expect(parsePasskeyCredentialRecord({ ...record, ...patch })).toBeNull();
    }
  });

  it("preserves legacy metadata but never asserts the old shared-domain RP", async () => {
    const { record } = await recoverPasskeyWallet();
    const legacy = { ...record, rpId: "keys.kaleidoswap.com" };
    expect(parseDerivedPasskeyWallet(legacy)).toEqual(legacy);
    get.mockClear();
    await expect(unlockDerivedPasskeyWallet(legacy)).rejects.toThrow("old shared domain");
    expect(get).not.toHaveBeenCalled();
  });

  it("auto-locks passwordless wallets", () => {
    expect(
      shouldAutoLock(
        {
          isLocked: false,
          passwordHash: null,
          passkeyEnabled: true,
          lockTimeout: 1000,
          lastActivityTime: 0,
        },
        1001,
      ),
    ).toBe(true);
    expect(
      shouldAutoLock(
        {
          isLocked: false,
          passwordHash: null,
          passkeyEnabled: false,
          lockTimeout: 1000,
          lastActivityTime: 0,
        },
        1001,
      ),
    ).toBe(false);
  });
});
