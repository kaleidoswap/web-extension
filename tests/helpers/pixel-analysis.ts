import { PNG } from "pngjs";
import type { Locator } from "@playwright/test";

/**
 * Rendered-pixel analysis for the swap asset-icon halo regression.
 *
 * The clean TEST fixture is binary: opaque blue disc RGB(29,78,216) with
 * fully transparent corners — it contains no semi-transparent or purple
 * pixels. Chromium resampling at the disc perimeter composites the
 * transparent edge against whatever the icon wrapper paints underneath.
 * kaleido-ui's AssetIcon gives non-local icons a purple-tinted `bg-secondary`
 * wrapper plus an inset shadow, so perimeter antialiasing reads as a
 * purple/pink halo.
 *
 * Chromatic signature (derived from the known interpolation lines, not a
 * luminance threshold): every point on the blue→dark-card line keeps
 * R ≤ G + 8, while any mix with the purple wrapper (R~88+, G~60) has
 * R > G. So `R - G` is a directional contamination measure that never
 * fires on clean renders of this fixture, including antialiased edges.
 *
 * Mask: annulus r ∈ [0.88, 0.99] of the circular clip (the visible disc
 * perimeter, outside the central glyph), bottom-right badge quadrant
 * excluded on SwapAssetIcon surfaces.
 */
export interface FringeReport {
  contaminated: number;
  sampledPixels: number;
  maxRG: number;
}

export async function measurePurpleFringe(
  icon: Locator,
  { excludeBadgeQuadrant = false }: { excludeBadgeQuadrant?: boolean } = {},
): Promise<FringeReport> {
  const clip = icon.locator("xpath=..");
  const buffer = await clip.screenshot();
  const png = PNG.sync.read(buffer);
  const { width, height, data } = png;
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) / 2;

  let sampledPixels = 0;
  let contaminated = 0;
  let maxRG = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / radius;
      if (distance < 0.88 || distance > 0.99) continue;
      if (excludeBadgeQuadrant && x > cx && y > cy) continue;
      sampledPixels += 1;
      const offset = (y * width + x) * 4;
      const rg = data[offset] - data[offset + 1];
      if (rg > maxRG) maxRG = rg;
      if (rg > 8) contaminated += 1;
    }
  }

  return { contaminated, sampledPixels, maxRG };
}
