/** Both deployments settle on Mutinynet. Beta has a different node and BTC-only API. */
const NEXT = "https://maker-next.mutinynet.kaleidoswap.com";
const BETA = "https://maker-beta.mutinynet.kaleidoswap.com";
const LEGACY_NEXT = "https://maker.signet.kaleidoswap.com";
const LEGACY_BETA = "https://beta.signet.kaleidoswap.com";

// Enable only after both aliases have passed DNS, TLS and /v2/info checks.
// Never retry a swap against another deployment.
export const NEXT_ORIGIN = process.env.VITE_MUTINYNET_MAKER_ALIASES === "1" ? NEXT : LEGACY_NEXT;
export const NEXT_MAKER_URL = `${NEXT_ORIGIN}/v2`;

export function mutinynetMakerLane(url: string | null): "Next" | "Beta" | null {
  switch (url?.replace(/\/$/, "")) {
    case `${NEXT}/v2`:
    case `${LEGACY_NEXT}/v2`:
      return "Next";
    case `${BETA}/v2`:
    case `${LEGACY_BETA}/v2`:
      return "Beta";
    default:
      return null;
  }
}
