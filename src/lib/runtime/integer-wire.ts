export type WireInteger = number | string;

/** Keep unsafe integers exact across the extension message boundary. */
export function bigintToWireInteger(value: bigint): WireInteger {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
    ? Number(value)
    : value.toString(10);
}

/** Reject lossy conversion for APIs that still require numbers. */
export function bigintToSafeNumber(value: bigint, label: string): number {
  const converted = Number(value);
  if (!Number.isSafeInteger(converted)) {
    throw new RangeError(`${label} exceeds JavaScript's safe integer range`);
  }
  return converted;
}

/** Convert nested bigint values to exact, clone-safe wire values. */
export function toCloneSafe<T>(v: T): T {
  if (typeof v === "bigint") return bigintToWireInteger(v) as unknown as T;
  if (Array.isArray(v)) return v.map(toCloneSafe) as unknown as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = toCloneSafe(val);
    return out as unknown as T;
  }
  return v;
}
