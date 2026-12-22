export const MINUTE_SEC = 60;
export const HOUR_SEC = 60 * MINUTE_SEC;
export const DAY_SEC = 24 * HOUR_SEC;

/** Human-readable duration, e.g. 5400 → "1h 30m". */
export function formatDuration(totalSeconds: number): string {
  if (totalSeconds <= 0) return "0m";
  const days = Math.floor(totalSeconds / DAY_SEC);
  const hours = Math.floor((totalSeconds % DAY_SEC) / HOUR_SEC);
  const minutes = Math.floor((totalSeconds % HOUR_SEC) / MINUTE_SEC);
  const parts = [
    days > 0 ? `${days}d` : "",
    hours > 0 ? `${hours}h` : "",
    minutes > 0 ? `${minutes}m` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : `${totalSeconds}s`;
}

function plural(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

/**
 * Spelled-out duration, e.g. 5400 → "1 hour 30 minutes". Used where the value
 * is read rather than scanned (the expiry row and its picker).
 */
export function formatDurationLong(totalSeconds: number): string {
  if (totalSeconds <= 0) return "0 minutes";
  const days = Math.floor(totalSeconds / DAY_SEC);
  const hours = Math.floor((totalSeconds % DAY_SEC) / HOUR_SEC);
  const minutes = Math.floor((totalSeconds % HOUR_SEC) / MINUTE_SEC);
  const parts = [
    days > 0 ? plural(days, "day") : "",
    hours > 0 ? plural(hours, "hour") : "",
    minutes > 0 ? plural(minutes, "minute") : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : plural(totalSeconds, "second");
}
