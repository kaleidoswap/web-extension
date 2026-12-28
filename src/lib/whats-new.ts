import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

/**
 * Releases with a "What's new" notice, newest first. The texts live in the
 * locales under `whatsNew.releases.<key>`; `check:release-tag` refuses to tag a
 * final release that is missing here.
 */
export const WHATS_NEW = [
  {
    version: "1.0.5",
    items: [
      "whatsNew.releases.v1_0_5.usdtContract",
      "whatsNew.releases.v1_0_5.usdtReceive",
      "whatsNew.releases.v1_0_5.siteRequests",
      "whatsNew.releases.v1_0_5.oneNotice",
    ],
  },
  {
    version: "1.0.4",
    items: [
      "whatsNew.releases.v1_0_4.paymentTerms",
      "whatsNew.releases.v1_0_4.refunds",
      "whatsNew.releases.v1_0_4.partnerFee",
      "whatsNew.releases.v1_0_4.siteSends",
    ],
  },
  {
    version: "1.0.3",
    items: [
      "whatsNew.releases.v1_0_3.rgbMainnet",
      "whatsNew.releases.v1_0_3.assetDetail",
      "whatsNew.releases.v1_0_3.saferSwaps",
      "whatsNew.releases.v1_0_3.lnd",
    ],
  },
] as const satisfies ReadonlyArray<{ version: string; items: readonly string[] }>;

export type WhatsNewRelease = { version: string; items: readonly string[] };

/**
 * Compare the release part (X.Y.Z) of two versions. Store packages add a fourth
 * number that changes on every upload of the same release, so it is ignored.
 */
export function compareReleases(a: string, b: string): number {
  const parse = (version: string) =>
    (version.split("-")[0] ?? "")
      .split(".")
      .slice(0, 3)
      .map((part) => Number(part) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/** Releases after `from`, up to and including the installed version. */
export function releasesSince(
  from: string,
  current: string,
  releases: readonly WhatsNewRelease[] = WHATS_NEW,
): WhatsNewRelease[] {
  return releases.filter(
    ({ version }) => compareReleases(version, from) > 0 && compareReleases(version, current) <= 0,
  );
}

/** The most recent notes that apply to the installed version. */
export function latestRelease(
  current: string,
  releases: readonly WhatsNewRelease[] = WHATS_NEW,
): WhatsNewRelease | null {
  return releases.find(({ version }) => compareReleases(version, current) <= 0) ?? null;
}

/**
 * Remember which version the user came from, for the popup to show the notes.
 * An unread notice keeps its older starting version, so updating twice between
 * two popup openings shows both releases.
 */
export async function recordExtensionUpdate(
  details: Pick<chrome.runtime.InstalledDetails, "reason" | "previousVersion">,
): Promise<void> {
  const { reason, previousVersion } = details;
  if (reason !== "update" || !previousVersion) return;
  if (compareReleases(chrome.runtime.getManifest().version, previousVersion) <= 0) return;
  const stored = await chrome.storage.local.get(STORAGE_KEYS.WHATS_NEW_FROM);
  if (typeof stored[STORAGE_KEYS.WHATS_NEW_FROM] === "string") return;
  await chrome.storage.local.set({ [STORAGE_KEYS.WHATS_NEW_FROM]: previousVersion });
}
