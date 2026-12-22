import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** Binds the archive and form to the selected HTTP endpoint without storing URL credentials. */
export function rgbNodeBackupTarget(nodeUrl: unknown): string | null {
  if (typeof nodeUrl !== "string" || !/^https?:\/\//i.test(nodeUrl.trim())) return null;
  return bytesToHex(sha256(utf8ToBytes(nodeUrl.trim().replace(/\/+$/, ""))));
}
