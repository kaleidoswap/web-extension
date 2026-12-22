/**
 * The Chrome Web Store needs a strictly higher numeric `version` on every
 * upload, while releases are named `X.Y.Z-beta.N` and `X.Y.Z`. Store packages
 * therefore carry `X.Y.Z.N` for a prerelease and `X.Y.Z.1000` for the final
 * release, so every beta sorts above the previous one and the final above its
 * betas. Users see `version_name`, which keeps the release name.
 */
export const FINAL_BUILD = 1000;
/** Per-release CWS rebuild counter when a final release is re-uploaded with the same version_name. */
const STORE_REBUILDS = {
  "1.0.0": 1,
  "1.0.3": 2,
};

export function storeVersion(releaseVersion) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z]+\.(\d+))?$/.exec(String(releaseVersion));
  if (!match) throw new Error(`"${releaseVersion}" is not X.Y.Z or X.Y.Z-<label>.N`);
  const [, major, minor, patch, pre] = match;
  if (pre === undefined) {
    const rebuild = STORE_REBUILDS[`${major}.${minor}.${patch}`] ?? 0;
    return `${major}.${minor}.${patch}.${FINAL_BUILD + rebuild}`;
  }
  if (Number(pre) >= FINAL_BUILD) throw new Error(`prerelease number ${pre} must be below ${FINAL_BUILD}`);
  return `${major}.${minor}.${patch}.${Number(pre)}`;
}

/** Compare two dotted Chrome versions numerically; missing parts count as 0. */
export function compareChromeVersions(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}
