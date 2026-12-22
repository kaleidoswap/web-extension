/** Keep one bounded copy of the exact event for both review and signing. */
export function signingEvent(input: unknown) {
  if (!input || typeof input !== "object") throw new Error("Missing Nostr event");
  const { kind, created_at, tags, content, pubkey } = input as Record<string, unknown>;
  if (
    typeof kind !== "number" ||
    !Number.isSafeInteger(kind) ||
    kind < 0 ||
    kind > 65535 ||
    typeof created_at !== "number" ||
    !Number.isSafeInteger(created_at) ||
    created_at < 0 ||
    typeof content !== "string" ||
    content.length > 65536 ||
    !Array.isArray(tags) ||
    tags.length > 1024
  )
    throw new Error("Invalid Nostr event");
  let remaining = 128 * 1024;
  const checked: string[][] = [];
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length === 0 || tag.length > 256)
      throw new Error("Invalid Nostr event tag");
    const fields: string[] = [];
    for (const value of tag) {
      if (typeof value !== "string" || value.length > 16384)
        throw new Error("Invalid Nostr tag field");
      remaining -= value.length + 4;
      if (remaining < 0) throw new Error("Nostr event tags too large");
      fields.push(value);
    }
    checked.push(fields);
  }
  return {
    kind,
    created_at,
    tags: checked,
    content,
    pubkey: typeof pubkey === "string" ? pubkey : undefined,
  };
}
