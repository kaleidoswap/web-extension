export const NOSTR_HTTP_AUTH_KIND = 27235;
const HTTP_AUTH_MAX_CLOCK_SKEW_SECONDS = 60;

export interface NostrHttpAuthTarget {
  url: string;
  method: string;
}

/** Read the full NIP-98 tag set before truncating the technical preview. */
export function readHttpAuthTags(tags: unknown[]): NostrHttpAuthTarget | null {
  const values = (key: string) =>
    tags.filter((tag): tag is [string, unknown] => Array.isArray(tag) && tag[0] === key);
  const urls = values("u");
  const methods = values("method");
  const url = urls[0]?.[1];
  const method = methods[0]?.[1];
  if (
    urls.length !== 1 ||
    methods.length !== 1 ||
    typeof url !== "string" ||
    url.length > 4096 ||
    /[\s\p{Cf}]/u.test(url) ||
    !/^https?:\/\//i.test(url) ||
    !URL.canParse(url) ||
    typeof method !== "string" ||
    !/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,32}$/.test(method)
  ) {
    return null;
  }
  const parsed = new URL(url);
  if (parsed.username || parsed.password) return null;
  return { url, method };
}

export function isFreshHttpAuthTimestamp(createdAt: number, now = Date.now()): boolean {
  return (
    Number.isSafeInteger(createdAt) &&
    Math.abs(createdAt - Math.floor(now / 1000)) <= HTTP_AUTH_MAX_CLOCK_SKEW_SECONDS
  );
}
