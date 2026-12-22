import {
  parseDerivedPasskeyWallet,
  unlockDerivedPasskeyWallet,
  type DerivedPasskeyWallet,
} from "./passkey-wallet";
import { decryptData, encryptData, type EncryptedPayload } from "@/lib/wallet/crypto";

export type PasskeyCredentialRecord = EncryptedPasskeyCredentialRecord | DerivedPasskeyWallet;

export interface EncryptedPasskeyCredentialRecord {
  version: 1;
  credentialId: string;
  prfSalt: string;
  encryptedMnemonic: EncryptedPayload;
  createdAt: number;
  userHandle: string;
}

// Generous enough for a PIN prompt + key touch.
const PASSKEY_CEREMONY_TIMEOUT_MS = 120_000;

/** All byte fields are base64url-encoded. */
interface PasskeyCreateCeremonyResult {
  credentialId: string;
  userHandle: string;
  prfSalt: string;
  prfOutput: string;
}

interface PasskeyGetCeremonyResult {
  prfOutput: string;
}

interface WebAuthnPrfResults {
  first?: BufferSource;
  second?: BufferSource;
}

interface WebAuthnPrfClientOutput {
  enabled?: boolean;
  results?: WebAuthnPrfResults;
}

type PublicKeyCredentialWithPrf = PublicKeyCredential & {
  getClientExtensionResults(): AuthenticationExtensionsClientOutputs & {
    prf?: WebAuthnPrfClientOutput;
  };
};

const PASSKEY_RECORD_VERSION = 1;
const PRF_KEY_LENGTH = 32;

export function formatPasskeyDiagnostic(error: unknown, origin: string): string {
  const name = error instanceof Error && error.name ? error.name : "UnknownError";
  const message = error instanceof Error ? error.message : String(error);
  return `${name}: ${message} (origin: ${origin})`;
}

export function isPasskeyApiAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof PublicKeyCredential !== "undefined" &&
    typeof navigator.credentials?.create === "function" &&
    typeof navigator.credentials?.get === "function" &&
    typeof crypto?.subtle?.importKey === "function"
  );
}

export function parsePasskeyCredentialRecord(value: unknown): PasskeyCredentialRecord | null {
  if (!value || typeof value !== "object") return null;
  const derived = parseDerivedPasskeyWallet(value);
  if (derived) return derived;
  const record = value as Partial<EncryptedPasskeyCredentialRecord>;
  if (
    record.version !== PASSKEY_RECORD_VERSION ||
    typeof record.credentialId !== "string" ||
    typeof record.prfSalt !== "string" ||
    typeof record.userHandle !== "string" ||
    typeof record.createdAt !== "number" ||
    !record.encryptedMnemonic ||
    typeof record.encryptedMnemonic.iv !== "string" ||
    typeof record.encryptedMnemonic.ciphertext !== "string"
  ) {
    return null;
  }
  return record as PasskeyCredentialRecord;
}

// --- High-level record operations -----------------------------------------
// These run the WebAuthn ceremony in the calling page: the side panel, a
// wallet tab, or the dApp confirmation popup all surface Chrome's passkey UI.

export async function createPasskeyCredentialForMnemonic(
  mnemonic: string,
  existingCredentialId?: string,
): Promise<PasskeyCredentialRecord> {
  assertPasskeyApiAvailable();

  const ceremony = await performPasskeyCreateCeremony(existingCredentialId);
  const key = await importPrfKey(base64UrlToBytes(ceremony.prfOutput));
  const encryptedMnemonic = await encryptData(mnemonic, key);

  return {
    version: PASSKEY_RECORD_VERSION,
    credentialId: ceremony.credentialId,
    prfSalt: ceremony.prfSalt,
    encryptedMnemonic,
    createdAt: Date.now(),
    userHandle: ceremony.userHandle,
  };
}

export async function unlockMnemonicWithPasskey(record: PasskeyCredentialRecord): Promise<string> {
  assertPasskeyApiAvailable();
  if (record.version === 2) return unlockDerivedPasskeyWallet(record);

  const { prfOutput } = await performPasskeyGetCeremony(record.credentialId, record.prfSalt);
  const key = await importPrfKey(base64UrlToBytes(prfOutput));
  return decryptData(record.encryptedMnemonic, key);
}

// --- Raw WebAuthn ceremonies -----------------------------------------------

async function performPasskeyCreateCeremony(
  excludeCredentialId?: string,
): Promise<PasskeyCreateCeremonyResult> {
  assertPasskeyApiAvailable();

  const challenge = randomBytes(32);
  const userHandle = randomBytes(16);
  const prfSalt = randomBytes(32);
  const excludeCredentials = excludeCredentialId
    ? [{ id: base64UrlToBytes(excludeCredentialId), type: "public-key" as const }]
    : undefined;

  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: "KaleidoSwap",
      },
      user: {
        id: userHandle,
        name: "KaleidoSwap Wallet",
        displayName: "KaleidoSwap Wallet",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: {
        // Non-discoverable on purpose: we always pass allowCredentials from
        // the stored record, and discoverable credentials would both burn a
        // security key's limited resident slots and force a PIN at setup.
        residentKey: "discouraged",
        userVerification: "required",
      },
      attestation: "none",
      excludeCredentials,
      timeout: PASSKEY_CEREMONY_TIMEOUT_MS,
      extensions: {
        prf: {
          eval: { first: prfSalt },
        },
      },
    } as PublicKeyCredentialCreationOptions,
  })) as PublicKeyCredentialWithPrf | null;

  if (!credential) {
    throw new Error("Passkey creation was cancelled.");
  }

  const credentialId = bytesToBase64Url(new Uint8Array(credential.rawId));
  const prfSaltEncoded = bytesToBase64Url(prfSalt);
  const prfOutput = credential.getClientExtensionResults().prf?.results?.first;

  if (!prfOutput) {
    // Security keys typically don't return PRF output during registration —
    // evaluate it with a follow-up assertion against the fresh credential.
    const fallback = await performPasskeyGetCeremony(credentialId, prfSaltEncoded);
    return {
      credentialId,
      userHandle: bytesToBase64Url(userHandle),
      prfSalt: prfSaltEncoded,
      prfOutput: fallback.prfOutput,
    };
  }

  return {
    credentialId,
    userHandle: bytesToBase64Url(userHandle),
    prfSalt: prfSaltEncoded,
    prfOutput: bytesToBase64Url(bufferSourceToBytes(prfOutput)),
  };
}

async function performPasskeyGetCeremony(
  credentialId: string,
  prfSalt: string,
): Promise<PasskeyGetCeremonyResult> {
  assertPasskeyApiAvailable();

  const credentialIdBytes = base64UrlToBytes(credentialId);
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      allowCredentials: [{ id: credentialIdBytes, type: "public-key" }],
      userVerification: "required",
      timeout: PASSKEY_CEREMONY_TIMEOUT_MS,
      extensions: {
        prf: {
          evalByCredential: {
            [credentialId]: { first: base64UrlToBytes(prfSalt) },
          },
        },
      },
    } as PublicKeyCredentialRequestOptions,
  })) as PublicKeyCredentialWithPrf | null;

  if (!assertion) {
    throw new Error("Passkey unlock was cancelled.");
  }

  const prfOutput = assertion.getClientExtensionResults().prf?.results?.first;
  if (!prfOutput) {
    throw new Error("This passkey does not support encrypted wallet unlock.");
  }
  return { prfOutput: bytesToBase64Url(bufferSourceToBytes(prfOutput)) };
}

async function importPrfKey(prfOutput: Uint8Array): Promise<CryptoKey> {
  if (prfOutput.byteLength < PRF_KEY_LENGTH) {
    throw new Error("Passkey returned invalid key material.");
  }
  return crypto.subtle.importKey("raw", prfOutput.slice(0, PRF_KEY_LENGTH), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

function assertPasskeyApiAvailable(): void {
  if (!isPasskeyApiAvailable()) {
    throw new Error("Passkeys are not available in this browser context.");
  }
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function bufferSourceToBytes(value: BufferSource): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}
