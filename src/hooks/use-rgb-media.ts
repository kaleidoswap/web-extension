import { useEffect, useMemo, useState } from "react";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { RgbMediaRef } from "@/protocols/rgb-l1/collectibles";

/** Raster types only: an SVG is a document and is not rendered from asset data. */
const RENDERABLE_IMAGE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;

/** Video containers Chrome and Firefox play natively. Anything else keeps the placeholder. */
const RENDERABLE_VIDEO = /^video\/(mp4|webm|ogg)$/i;

/** Base64 payloads by digest; object URLs are minted per hook instance from these. */
const cache = new Map<string, Promise<string | null>>();

export function isRenderableRgbImage(ref: RgbMediaRef | null | undefined): boolean {
  return !!ref && RENDERABLE_IMAGE.test(ref.mime);
}

export function isRenderableRgbVideo(ref: RgbMediaRef | null | undefined): boolean {
  return !!ref && RENDERABLE_VIDEO.test(ref.mime);
}

function isRenderableRgbMedia(ref: RgbMediaRef | null | undefined): boolean {
  return isRenderableRgbImage(ref) || isRenderableRgbVideo(ref);
}

function loadBase64(ref: RgbMediaRef): Promise<string | null> {
  let pending = cache.get(ref.digest);
  if (!pending) {
    pending = backgroundApi
      .getRgbAssetMedia(ref.digest)
      .then((data) => data || null)
      .catch(() => {
        cache.delete(ref.digest);
        return null;
      });
    cache.set(ref.digest, pending);
  }
  return pending;
}

function base64ToBlob(data: string, mime: string): Blob {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/**
 * Images stay `data:` URLs (the CSP allows them in `img-src`). Videos become `blob:` object
 * URLs, which the caller owns and must revoke; `created` collects them for that.
 */
async function loadMediaUrl(ref: RgbMediaRef, created: string[]): Promise<string | null> {
  const data = await loadBase64(ref);
  if (!data) return null;
  const mime = ref.mime.toLowerCase();
  if (isRenderableRgbVideo(ref)) {
    const url = URL.createObjectURL(base64ToBlob(data, mime));
    created.push(url);
    return url;
  }
  return `data:${mime};base64,${data}`;
}

/**
 * URLs of the renderable images (`data:`) and videos (`blob:`) among `refs`, by key; missing
 * until loaded. Object URLs are revoked when the refs change or the component unmounts.
 */
export function useRgbMediaUrls(refs: ReadonlyArray<[string, RgbMediaRef | null | undefined]>) {
  const [urls, setUrls] = useState<Map<string, string>>(() => new Map());
  const signature = useMemo(
    () =>
      refs
        .filter(([, r]) => isRenderableRgbMedia(r))
        .map(([k, r]) => `${k}:${r!.digest}:${r!.mime}`)
        .join("|"),
    [refs],
  );

  useEffect(() => {
    let cancelled = false;
    const created: string[] = [];
    const revoke = () => created.splice(0).forEach((u) => URL.revokeObjectURL(u));
    const wanted = refs.filter((e): e is [string, RgbMediaRef] => isRenderableRgbMedia(e[1]));
    if (wanted.length === 0) {
      setUrls((prev) => (prev.size === 0 ? prev : new Map()));
      return;
    }
    void Promise.all(
      wanted.map(async ([key, ref]) => [key, await loadMediaUrl(ref, created)] as const),
    ).then((entries) => {
      if (cancelled) {
        revoke();
        return;
      }
      setUrls(new Map(entries.filter((e): e is readonly [string, string] => !!e[1])));
    });
    return () => {
      cancelled = true;
      revoke();
    };
    // `signature` captures every input that changes what is loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return urls;
}

export function useRgbMediaUrl(ref: RgbMediaRef | null | undefined): string | null {
  const refs = useMemo<Array<[string, RgbMediaRef | null | undefined]>>(() => [["m", ref]], [ref]);
  return useRgbMediaUrls(refs).get("m") ?? null;
}
