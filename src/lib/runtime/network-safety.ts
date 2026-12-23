/** True for loopback, link-local, private-range, and local-only host literals. */
export function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (host === "localhost" || /\.(localhost|local|lan|internal|home\.arpa)$/.test(host)) {
    return true;
  }

  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 203 && b === 0 && c === 113)
    );
  }

  if (host.includes(":")) {
    // Unspecified, loopback, IPv4-compatible/-mapped, NAT64, ULA, link- and site-local.
    try {
      // Normalize expanded AAAA records the same way as literals parsed from URLs.
      const address = new URL(`https://[${host}]/`).hostname.slice(1, -1);
      return (
        address.startsWith("::") ||
        address.startsWith("64:ff9b:") ||
        /^(f[cd]|fe[89a-f]|ff)/.test(address)
      );
    } catch {
      return true;
    }
  }
  // A single-label name only resolves on the local network.
  return !host.includes(".");
}

/** Resolve both public address families without contacting the untrusted target. */
export async function resolveHostIpsViaDoh(hostname: string): Promise<string[]> {
  const ips: string[] = [];
  for (const type of ["A", "AAAA"] as const) {
    const res = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`,
      {
        headers: { Accept: "application/dns-json" },
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!res.ok) throw new Error("Could not verify DNS response");
    const body = (await res.json().catch(() => null)) as {
      Status?: number;
      Answer?: Array<{ type?: number; data?: unknown }>;
    } | null;
    if (body?.Status !== 0) throw new Error("Could not verify DNS response");
    for (const answer of body.Answer ?? []) {
      if ((answer.type === 1 || answer.type === 28) && typeof answer.data === "string") {
        ips.push(answer.data.trim());
      }
    }
  }
  return ips;
}
