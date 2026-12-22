import { describe, expect, it } from "vitest";
import {
  bytesToBase64,
  collectibleFromMetadata,
  decodeCollectibleMedia,
  issueRgbCollectible,
  MAX_RGB_MEDIA_BYTES,
  readRgbMedia,
  supportedCollectibleSchemas,
} from "@/protocols/rgb-l1/collectibles";
import { validateWebappRequestParams } from "@/background/webapp-validators";
import { validatePayload } from "@/protocols/types/messages-schema";

const png = { data: bytesToBase64(new Uint8Array([137, 80, 78, 71])), mime: "image/png" };
const digest = "ab".repeat(32);

describe("RGB collectibles", () => {
  it("decodes media and bounds size, type and attachments", () => {
    const { media, attachments } = decodeCollectibleMedia({
      schema: "uda",
      media: png,
      attachments: [png],
    });
    expect(Array.from(media!.bytes)).toEqual([137, 80, 78, 71]);
    expect(attachments).toHaveLength(1);
    expect(() => decodeCollectibleMedia({ schema: "cfa", attachments: [png] })).toThrow(
      /only supported for UDA/,
    );
    expect(() =>
      decodeCollectibleMedia({ schema: "uda", media: { data: png.data, mime: "png" } }),
    ).toThrow(/media/);
    const big = bytesToBase64(new Uint8Array(MAX_RGB_MEDIA_BYTES + 1));
    expect(() =>
      decodeCollectibleMedia({ schema: "uda", media: { data: big, mime: "image/png" } }),
    ).toThrow(/exceeds/);
  });

  it("reads the collectible view from engine metadata", () => {
    expect(collectibleFromMetadata({ schema: "Nia" })).toBeUndefined();
    expect(
      collectibleFromMetadata({
        schema: "Uda",
        details: "one of one",
        token: {
          media: { digest, mime: "image/png" },
          attachments: { 1: { digest, mime: "text/plain" } },
        },
      }),
    ).toEqual({
      schema: "Uda",
      details: "one of one",
      media: { digest, mime: "image/png" },
      attachments: [{ digest, mime: "text/plain" }],
    });
    expect(
      collectibleFromMetadata({ schema: "Cfa", media: { digest: "nothex", mime: "image/png" } })
        ?.media,
    ).toBeNull();
  });

  it("feature-detects issuance on the engine method and the wasm binding", () => {
    const fn = async () => ({});
    expect(supportedCollectibleSchemas({ issueAssetUda: fn, issueAssetCfa: fn })).toEqual([
      "uda",
      "cfa",
    ]);
    expect(
      supportedCollectibleSchemas({ issueAssetUda: fn, issueAssetCfa: fn, account: {} }),
    ).toEqual([]);
    expect(
      supportedCollectibleSchemas({
        issueAssetUda: fn,
        issueAssetCfa: fn,
        account: { issueAssetUda: fn },
      }),
    ).toEqual(["uda"]);
  });

  it("issues a UDA with decoded media and returns the NIA result shape", async () => {
    let seen: Record<string, unknown> = {};
    const adapter = {
      issueAssetUda: async (p: Record<string, unknown>) => {
        seen = p;
        return { id: "rgb:uda", metadata: { schema: "Uda" } };
      },
    };
    const res = await issueRgbCollectible(adapter, {
      schema: "uda",
      ticker: "ART",
      name: "Art",
      details: "  ",
      media: png,
    });
    expect(res).toEqual({
      assetId: "rgb:uda",
      asset: { id: "rgb:uda", metadata: { schema: "Uda" } },
    });
    expect(seen).toMatchObject({ ticker: "ART", details: null, precision: 0, attachments: [] });
    expect((seen.media as { bytes: Uint8Array }).bytes).toBeInstanceOf(Uint8Array);
    await expect(
      issueRgbCollectible({}, { schema: "cfa", name: "C", amounts: [1] }),
    ).rejects.toThrow(/not supported/);
  });

  it("serves media only for a hex digest", async () => {
    const adapter = { getAssetMedia: async () => new Uint8Array([1, 2]) };
    expect(await readRgbMedia(adapter, digest)).toBe(bytesToBase64(new Uint8Array([1, 2])));
    expect(await readRgbMedia(adapter, "../etc")).toBeNull();
    expect(await readRgbMedia({}, digest)).toBeNull();
  });

  it("validates dApp issuance per schema", () => {
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", {
        schema: "uda",
        ticker: "ART",
        name: "Art",
        media: png,
      }),
    ).not.toThrow();
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", {
        schema: "cfa",
        name: "Cards",
        precision: 0,
        amounts: [10],
      }),
    ).not.toThrow();
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", { schema: "uda", name: "Art", media: png }),
    ).toThrow(/ticker/);
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", {
        schema: "uda",
        ticker: "ART",
        name: "Art",
        media: { data: png.data, mime: "bad" },
      }),
    ).toThrow(/media/);
  });

  it("validates internal issuance per schema", () => {
    expect(
      validatePayload("RGB_ISSUE_ASSET_INTERNAL", { schema: "uda", ticker: "ART", name: "Art" }),
    ).toBeTruthy();
    expect(() =>
      validatePayload("RGB_ISSUE_ASSET_INTERNAL", {
        schema: "uda",
        ticker: "ART",
        name: "Art",
        amounts: [2],
      }),
    ).toThrow();
    expect(() =>
      validatePayload("RGB_ISSUE_ASSET_INTERNAL", { schema: "cfa", name: "C", amounts: [1] }),
    ).toThrow();
    expect(
      validatePayload("RGB_ISSUE_ASSET_INTERNAL", {
        schema: "cfa",
        name: "C",
        precision: 0,
        amounts: [1],
      }),
    ).toBeTruthy();
    expect(() => validatePayload("RGB_GET_ASSET_MEDIA", { digest: "x" })).toThrow();
  });
});
