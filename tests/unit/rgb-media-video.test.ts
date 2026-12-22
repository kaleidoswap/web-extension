// @vitest-environment jsdom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getRgbAssetMedia = vi.hoisted(() => vi.fn());
vi.mock("@/lib/runtime/background-api-protocol", () => ({ getRgbAssetMedia }));

import { isRenderableRgbImage, isRenderableRgbVideo, useRgbMediaUrl } from "@/hooks/use-rgb-media";
import { CollectibleGrid } from "@/components/dashboard/CollectibleGrid";
import { CollectibleCard } from "@/components/asset-detail/CollectibleCard";
import type { RgbCollectibleView } from "@/protocols/rgb-l1/collectibles";
import type { UnifiedAssetView } from "@/types/wallet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ref = (mime: string, digest = "aa".repeat(32)) => ({ digest, mime });
const B64 = btoa("bytes");

describe("RGB media classification", () => {
  it.each(["video/mp4", "video/webm", "video/ogg", "VIDEO/MP4"])("plays %s", (mime) => {
    expect(isRenderableRgbVideo(ref(mime))).toBe(true);
    expect(isRenderableRgbImage(ref(mime))).toBe(false);
  });
  it.each(["video/quicktime", "audio/mpeg", "application/pdf", "image/svg+xml", "video/mp4x"])(
    "keeps the placeholder for %s",
    (mime) => {
      expect(isRenderableRgbVideo(ref(mime))).toBe(false);
      expect(isRenderableRgbImage(ref(mime))).toBe(false);
    },
  );
  it("still accepts raster images only as images", () => {
    expect(isRenderableRgbImage(ref("image/png"))).toBe(true);
    expect(isRenderableRgbVideo(ref("image/png"))).toBe(false);
    expect(isRenderableRgbVideo(null)).toBe(false);
  });
});

describe("useRgbMediaUrl URL lifecycle", () => {
  let created: string[];
  let revoked: string[];
  beforeEach(() => {
    created = [];
    revoked = [];
    getRgbAssetMedia.mockReset().mockResolvedValue(B64);
    let n = 0;
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:test/${n++}`;
      created.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revoked.push(u);
    });
  });

  function Probe({ media }: { media: ReturnType<typeof ref> | null }) {
    const url = useRgbMediaUrl(media);
    return createElement("span", { "data-url": url ?? "" });
  }
  const flush = () => act(async () => void (await Promise.resolve()));
  const urlOf = (el: HTMLElement) => el.querySelector("span")!.getAttribute("data-url");

  it("uses a blob URL for video and revokes it on unmount", async () => {
    const el = document.createElement("div");
    const root = createRoot(el);
    await act(async () => root.render(createElement(Probe, { media: ref("video/mp4", "01") })));
    await flush();
    expect(urlOf(el)).toBe(created[0]);
    expect(urlOf(el)).toMatch(/^blob:/);
    expect(revoked).toEqual([]);
    await act(async () => root.unmount());
    expect(revoked).toEqual(created);
  });

  it("revokes the previous URL when the asset changes", async () => {
    const el = document.createElement("div");
    const root = createRoot(el);
    await act(async () => root.render(createElement(Probe, { media: ref("video/webm", "02") })));
    await flush();
    const first = urlOf(el);
    await act(async () => root.render(createElement(Probe, { media: ref("video/webm", "03") })));
    await flush();
    expect(revoked).toContain(first);
    expect(urlOf(el)).not.toBe(first);
    await act(async () => root.unmount());
  });

  it("keeps images as data URLs and never loads other types", async () => {
    const el = document.createElement("div");
    const root = createRoot(el);
    await act(async () => root.render(createElement(Probe, { media: ref("image/png", "04") })));
    await flush();
    expect(urlOf(el)).toBe(`data:image/png;base64,${B64}`);
    expect(created).toEqual([]);
    getRgbAssetMedia.mockClear();
    await act(async () => root.render(createElement(Probe, { media: ref("audio/mpeg", "05") })));
    await flush();
    expect(getRgbAssetMedia).not.toHaveBeenCalled();
    expect(urlOf(el)).toBe("");
    await act(async () => root.unmount());
  });
});

describe("video collectible rendering", () => {
  const asset = (mime: string) =>
    ({
      key: "k",
      asset_id: "rgb:abc",
      name: "Clip",
      ticker: "CLP",
      precision: 0,
      balance: { future: 1, total: 1 },
      collectible: { schema: "Uda", attachments: [], media: ref(mime) },
    }) as unknown as UnifiedAssetView;

  const grid = (mime: string, url?: string) =>
    renderToStaticMarkup(
      createElement(CollectibleGrid, {
        assets: [asset(mime)],
        imageUrls: new Map(url ? [["rgb:abc", url]] : []),
        balanceVisible: true,
        onOpen: () => {},
      }),
    );

  it("renders a muted looping <video> on the tile", () => {
    const html = grid("video/mp4", "blob:x/1");
    expect(html).toContain("<video");
    expect(html).toContain('src="blob:x/1"');
    expect(html).toMatch(/muted/);
    expect(html).toMatch(/loop/);
    expect(html).toMatch(/autoPlay|autoplay/i);
    expect(html).not.toContain("<img");
  });
  it("keeps <img> for images and the placeholder without a URL", () => {
    expect(grid("image/png", "data:image/png;base64,AA")).toContain("<img");
    const html = grid("video/mp4");
    expect(html).not.toContain("<video");
    expect(html).not.toContain("<img");
  });

  it("detail card shows the placeholder before the bytes load", () => {
    const collectible = {
      schema: "Uda",
      attachments: [],
      media: ref("video/mp4"),
    } as unknown as RgbCollectibleView;
    const html = renderToStaticMarkup(
      createElement(CollectibleCard, { collectible, name: "Clip" }),
    );
    expect(html).toContain("video/mp4");
    expect(html).not.toContain("<video");
  });
});

describe("extension CSP", () => {
  it("allows only self and blob: media and leaves script-src alone", () => {
    const manifest = JSON.parse(readFileSync(resolve("manifest.json"), "utf8")) as {
      content_security_policy: { extension_pages: string };
    };
    const directives = manifest.content_security_policy.extension_pages
      .split(";")
      .map((d) => d.trim());
    expect(directives).toContain("media-src 'self' blob:");
    expect(directives).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(directives[0]).toBe("default-src 'none'");
  });
});
