/**
 * Shared normalization for user-entered node/maker URLs.
 *
 * SECURITY: a bare hostname must never default to plaintext `http://` unless
 * it is loopback. The RLN node holds Lightning channel funds and its API is
 * authenticated with a bearer token, so a remote node reached over plain HTTP
 * leaks a full-custody credential to anyone on the network path. One helper,
 * so onboarding and the settings screen cannot drift.
 */

/** True for hosts where plaintext HTTP carries no network-path exposure. */
export function isLoopbackHost(hostOrUrl: string): boolean {
  const value = hostOrUrl.trim().toLowerCase();
  const host = value.replace(/^https?:\/\//, "").split("/")[0];
  return (
    host === "localhost" ||
    host.startsWith("localhost:") ||
    host === "127.0.0.1" ||
    host.startsWith("127.0.0.1:") ||
    host === "[::1]" ||
    host.startsWith("[::1]:")
  );
}

/**
 * Adds a scheme to a bare host and strips a trailing slash. Loopback hosts
 * default to `http://`; everything else defaults to `https://`. An explicit
 * scheme is always respected — a user who really wants plaintext to a LAN
 * node types `http://` themselves.
 */
export function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/$/, "");
  const scheme = isLoopbackHost(trimmed) ? "http" : "https";
  return `${scheme}://${trimmed}`.replace(/\/$/, "");
}

/**
 * True when the URL sends traffic in cleartext to a non-loopback host —
 * i.e. the bearer token and balance/UTXO traffic are exposed on the path.
 * Callers use this to warn before connecting.
 */
export function isInsecureRemoteUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!/^http:\/\//i.test(trimmed)) return false;
  return !isLoopbackHost(trimmed);
}
