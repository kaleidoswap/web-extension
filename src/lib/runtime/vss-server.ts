/** VSS appends operation paths to the server's base URL. */
export function normalizeVssServerUrl(input: string): string {
  const value = input.trim();
  if (!value) return "";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Enter a valid VSS server URL.");
  }
  const localHttp =
    url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !localHttp) {
    throw new Error("Use HTTPS for a VSS server, or HTTP on localhost.");
  }
  if (url.username || url.password || url.href.includes("?") || url.href.includes("#")) {
    throw new Error("Use a VSS base URL without credentials, a query, or a fragment.");
  }
  return url.href.replace(/\/+$/, "");
}
