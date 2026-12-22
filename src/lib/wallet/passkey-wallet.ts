import { entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { computeMnemonicFingerprint } from "./crypto";

// Chrome canonicalizes this RP to chrome-extension://<id>. Other extensions
// cannot assert it, even with host permissions. Keep the manifest key stable.
export const PASSKEY_WALLET_RP_ID = typeof chrome !== "undefined" ? (chrome.runtime?.id ?? "") : "";
export const LEGACY_PASSKEY_WALLET_RP_ID = "keys.kaleidoswap.com";
export const PASSKEY_WALLET_LABEL = "Default";
export const LEGACY_PASSKEY_MESSAGE =
  "This test passkey uses the old shared domain. Your data has been kept. Use the previous test build to export its recovery phrase, or reset this unfunded test wallet and create a new passkey.";
const TIMEOUT = 120_000;

const PASSKEY_DISPLAY_NAME = "KaleidoSwap Wallet";

export interface PendingPasskeyWallet {
  version: 2;
  rpId: typeof PASSKEY_WALLET_RP_ID;
  label: typeof PASSKEY_WALLET_LABEL;
  credentialId: string;
  createdAt: number;
}

/** Public metadata only: no seed, PRF output, password or encrypted seed. */
export interface DerivedPasskeyWallet extends PendingPasskeyWallet {
  fingerprint: string;
}

type PrfCredential = PublicKeyCredential & {
  response?: { userHandle?: ArrayBuffer | null };
  getClientExtensionResults(): AuthenticationExtensionsClientOutputs & {
    prf?: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } };
  };
};

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
function decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}
function random(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function parsePendingPasskeyWallet(value: unknown): PendingPasskeyWallet | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Partial<PendingPasskeyWallet>;
  if (
    r.version !== 2 ||
    (r.rpId !== PASSKEY_WALLET_RP_ID && r.rpId !== LEGACY_PASSKEY_WALLET_RP_ID) ||
    r.label !== PASSKEY_WALLET_LABEL ||
    typeof r.credentialId !== "string" ||
    !/^[A-Za-z0-9_-]{1,2048}$/.test(r.credentialId) ||
    typeof r.createdAt !== "number" ||
    !Number.isFinite(r.createdAt)
  )
    return null;
  try {
    if (encode(decode(r.credentialId)) !== r.credentialId) return null;
  } catch {
    return null;
  }
  return {
    version: 2,
    rpId: r.rpId,
    label: r.label,
    credentialId: r.credentialId,
    createdAt: r.createdAt,
  };
}

export function parseDerivedPasskeyWallet(value: unknown): DerivedPasskeyWallet | null {
  const pending = parsePendingPasskeyWallet(value);
  const fingerprint = (value as Partial<DerivedPasskeyWallet> | null)?.fingerprint;
  return pending && typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint)
    ? { ...pending, fingerprint }
    : null;
}

/** Breez-style PRF(label) -> 256 bits of BIP39 entropy -> 24 English words.
 * The WebAuthn client handles the PRF extension's own domain separation.
 */
export function mnemonicFromPasskeyPrf(output: Uint8Array): string {
  if (output.byteLength !== 32) throw new Error("Passkey returned invalid key material.");
  return entropyToMnemonic(output, wordlist);
}

export class PasskeyPrfUnsupportedError extends Error {
  /** True when this attempt left a credential without completing local setup. */
  leftoverPasskey = false;
  constructor() {
    super(
      "This passkey does not support wallet recovery (WebAuthn PRF). Try a compatible passkey provider.",
    );
    this.name = "PasskeyPrfUnsupportedError";
  }
}

/** The passkey of an unfinished registration could not be used. */
export class PasskeyPendingUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      "The passkey from your unfinished setup could not be used. If you cancelled, try again. If you deleted that passkey or it is not on this device, discard the unfinished setup and create a new passkey.",
      { cause },
    );
    this.name = "PasskeyPendingUnavailableError";
  }
}

/** Short, human-checkable wallet identifier derived from the public fingerprint. */
export function formatPasskeyWalletId(fingerprint: string): string {
  const head = fingerprint.slice(0, 8).toUpperCase();
  return `${head.slice(0, 4)}-${head.slice(4)}`;
}

/** No website permissions or network service are needed for extension-scoped RP. */
export function assertPasskeyWalletContext(): void {
  if (!PASSKEY_WALLET_RP_ID || chrome.runtime?.id !== PASSKEY_WALLET_RP_ID)
    throw new Error("Passkeys are unavailable here. Use a recovery phrase instead.");
}

/** NotAllowedError covers cancel, timeout and "no matching credential" (WebAuthn
 * deliberately does not distinguish them). */
export function isPasskeyNotAllowed(error: unknown): boolean {
  return (
    (error instanceof Error ||
      (typeof DOMException !== "undefined" && error instanceof DOMException)) &&
    (error as Error).name === "NotAllowedError"
  );
}

type SignalApi = {
  signalCurrentUserDetails?: (o: {
    rpId: string;
    userId: string;
    name: string;
    displayName: string;
  }) => Promise<void>;
};
function signalApi(): SignalApi | null {
  return (globalThis as { PublicKeyCredential?: SignalApi }).PublicKeyCredential ?? null;
}

/** Best effort: rename the passkey so two wallets are distinguishable in the picker. */
async function signalWalletName(userHandle: ArrayBuffer | null | undefined, fingerprint: string) {
  const api = signalApi();
  if (!api?.signalCurrentUserDetails || !userHandle || userHandle.byteLength === 0) return;
  const name = `${PASSKEY_DISPLAY_NAME} ${formatPasskeyWalletId(fingerprint)}`;
  try {
    await api.signalCurrentUserDetails({
      rpId: PASSKEY_WALLET_RP_ID,
      userId: encode(new Uint8Array(userHandle)),
      name,
      displayName: name,
    });
  } catch {
    /* unsupported provider: keep the original name */
  }
}

function mnemonicFromCredential(credential: PrfCredential): string {
  const output = credential.getClientExtensionResults().prf?.results?.first;
  if (!output) throw new PasskeyPrfUnsupportedError();
  const bytes =
    output instanceof ArrayBuffer
      ? new Uint8Array(output)
      : new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
  try {
    return mnemonicFromPasskeyPrf(bytes);
  } finally {
    bytes.fill(0);
  }
}

interface RecoverOptions {
  /** Rename the passkey to include the wallet ID (create/restore, not every unlock). */
  rename?: boolean;
}

async function result(
  credential: PrfCredential,
  pending: PendingPasskeyWallet | undefined,
  options: RecoverOptions,
) {
  let mnemonic: string;
  try {
    mnemonic = mnemonicFromCredential(credential);
  } catch (error) {
    if (error instanceof PasskeyPrfUnsupportedError && pending && !isDerived(pending)) {
      // Missing PRF output can be device-specific or transient. Never delete
      // a synced credential; keep local metadata for retry or explicit discard.
      error.leftoverPasskey = true;
    }
    throw error;
  }
  const record: DerivedPasskeyWallet = {
    version: 2,
    rpId: PASSKEY_WALLET_RP_ID,
    label: PASSKEY_WALLET_LABEL,
    credentialId: encode(new Uint8Array(credential.rawId)),
    createdAt: pending?.createdAt ?? Date.now(),
    fingerprint: await computeMnemonicFingerprint(mnemonic),
  };
  if (options.rename) void signalWalletName(credential.response?.userHandle, record.fingerprint);
  return { record, mnemonic };
}

function isDerived(record: PendingPasskeyWallet): boolean {
  return typeof (record as Partial<DerivedPasskeyWallet>).fingerprint === "string";
}

/** Discovery works after clearing extension storage: it needs no local ID or salt. */
export async function recoverPasskeyWallet(
  pending?: PendingPasskeyWallet,
  options: RecoverOptions = {},
) {
  assertPasskeyWalletContext();
  if (pending?.rpId === LEGACY_PASSKEY_WALLET_RP_ID) throw new Error(LEGACY_PASSKEY_MESSAGE);
  if (pending && !parsePendingPasskeyWallet(pending))
    throw new Error("Invalid passkey wallet metadata.");
  const credential = (await navigator.credentials.get({
    publicKey: {
      rpId: PASSKEY_WALLET_RP_ID,
      challenge: random(32),
      timeout: TIMEOUT,
      userVerification: "required",
      ...(pending
        ? { allowCredentials: [{ type: "public-key" as const, id: decode(pending.credentialId) }] }
        : {}),
      extensions: { prf: { eval: { first: new TextEncoder().encode(PASSKEY_WALLET_LABEL) } } },
    } as PublicKeyCredentialRequestOptions,
  })) as PrfCredential | null;
  if (!credential) throw new Error("Passkey sign-in was cancelled.");
  if (pending && encode(new Uint8Array(credential.rawId)) !== pending.credentialId)
    throw new Error("A different passkey was returned. Your wallet was not changed.");
  return result(credential, pending, options);
}

export async function createDerivedPasskeyWallet(
  savePending: (record: PendingPasskeyWallet) => Promise<void>,
) {
  assertPasskeyWalletContext();
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { id: PASSKEY_WALLET_RP_ID, name: "KaleidoSwap" },
      user: {
        id: random(32),
        name: `Wallet ${new Date().toISOString()}`,
        displayName: PASSKEY_DISPLAY_NAME,
      },
      challenge: random(32),
      timeout: TIMEOUT,
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none",
      extensions: { prf: {} },
    } as PublicKeyCredentialCreationOptions,
  })) as PrfCredential | null;
  if (!credential) throw new Error("Passkey creation was cancelled.");
  const credentialId = encode(new Uint8Array(credential.rawId));
  const pending: PendingPasskeyWallet = {
    version: 2,
    rpId: PASSKEY_WALLET_RP_ID,
    label: PASSKEY_WALLET_LABEL,
    credentialId,
    createdAt: Date.now(),
  };
  // Persist before the second prompt: cancellation/restart retries this credential,
  // never creates another wallet silently. No funds can be received at this stage.
  await savePending(pending);
  // Preserve the credential even when this provider cannot evaluate PRF here.
  if (credential.getClientExtensionResults?.().prf?.enabled === false) {
    const error = new PasskeyPrfUnsupportedError();
    error.leftoverPasskey = true;
    throw error;
  }
  // Always verify a new credential with get before committing it as a wallet.
  return recoverPasskeyWallet(pending, { rename: true });
}

export async function unlockDerivedPasskeyWallet(record: DerivedPasskeyWallet): Promise<string> {
  const valid = parseDerivedPasskeyWallet(record);
  if (!valid) throw new Error("Invalid passkey wallet metadata.");
  const recovered = await recoverPasskeyWallet(valid);
  if (recovered.record.fingerprint !== valid.fingerprint)
    throw new Error("Passkey does not match this wallet. Your wallet was not changed.");
  return recovered.mnemonic;
}
