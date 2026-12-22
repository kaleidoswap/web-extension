/** Convert a local development setting to a single manifest match pattern. */
export function devMakerPermission(value, mode, channel) {
  if (mode !== "development" || channel !== "beta" || !value?.trim()) return;

  const origin = value.trim().replace(/\/$/, "");
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin) || !URL.canParse(origin)) {
    throw new Error("DEV_MAKER_ORIGIN must be an HTTPS origin such as https://maker.example.test");
  }
  return new URL(origin).origin + "/*";
}
