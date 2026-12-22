import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptData } from "@/lib/wallet/crypto";
import { unlockMnemonicWithPasskey, type PasskeyCredentialRecord } from "@/lib/wallet/passkeys";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function makeRecord(prfOutput: Uint8Array<ArrayBuffer>): Promise<PasskeyCredentialRecord> {
  const key = await crypto.subtle.importKey("raw", prfOutput.slice(), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  return {
    version: 1,
    credentialId: toBase64Url(new Uint8Array([1, 2, 3, 4])),
    prfSalt: toBase64Url(new Uint8Array(32).fill(7)),
    encryptedMnemonic: await encryptData(MNEMONIC, key),
    createdAt: 0,
    userHandle: toBase64Url(new Uint8Array(16)),
  };
}

function stubWebAuthn(get: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("window", {});
  vi.stubGlobal("PublicKeyCredential", class {});
  vi.stubGlobal("navigator", { credentials: { get, create: vi.fn() } });
}

describe("unlockMnemonicWithPasskey", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("runs the ceremony in the calling page and decrypts the mnemonic", async () => {
    const prfOutput = new Uint8Array(32).fill(42);
    const record = await makeRecord(prfOutput);
    const get = vi.fn().mockResolvedValue({
      getClientExtensionResults: () => ({ prf: { results: { first: prfOutput } } }),
    });
    stubWebAuthn(get);
    const createWindow = vi.fn();
    vi.stubGlobal("chrome", { windows: { create: createWindow } });

    await expect(unlockMnemonicWithPasskey(record)).resolves.toBe(MNEMONIC);
    expect(get).toHaveBeenCalledOnce();
    expect(createWindow).not.toHaveBeenCalled();
  });

  it("fails when the passkey returns a different PRF output", async () => {
    const record = await makeRecord(new Uint8Array(32).fill(42));
    const get = vi.fn().mockResolvedValue({
      getClientExtensionResults: () => ({
        prf: { results: { first: new Uint8Array(32).fill(1) } },
      }),
    });
    stubWebAuthn(get);

    await expect(unlockMnemonicWithPasskey(record)).rejects.toThrow();
  });
});
