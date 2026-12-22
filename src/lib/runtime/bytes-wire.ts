/**
 * chrome.runtime messages are JSON-serialized, so a Uint8Array arrives as a
 * plain `{ "0": .., "1": .. }` object. Binary payloads cross as base64.
 */
const CHUNK = 0x8000;

export function bytesToWire(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function bytesFromWire(value: unknown, label: string): Uint8Array {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty base64 string`);
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new TypeError(`${label} is not valid base64`);
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
