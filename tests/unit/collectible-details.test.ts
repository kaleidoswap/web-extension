import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CollectibleCard } from "@/components/asset-detail/CollectibleCard";
import { parseCollectibleDetails } from "@/lib/assets/collectible-details";

describe("parseCollectibleDetails", () => {
  it("splits collection, edition and traits", () => {
    expect(
      parseCollectibleDetails(
        '{"collection":"Genesis OG","edition":"125 of 500","traits":{"rarity":"Rare","symmetry":8}}',
      ),
    ).toEqual({
      collection: "Genesis OG",
      edition: "125 of 500",
      traits: [
        { label: "Rarity", value: "Rare" },
        { label: "Symmetry", value: "8" },
      ],
    });
  });

  it("reads trait_type lists and keeps fields it has no place for", () => {
    expect(
      parseCollectibleDetails(
        '{"attributes":[{"trait_type":"Core","value":"Diamond"}],"backgroundColor":"Emerald","extra":{"a":1}}',
      )?.traits,
    ).toEqual([
      { label: "Core", value: "Diamond" },
      { label: "Background color", value: "Emerald" },
      { label: "Extra", value: '{"a":1}' },
    ]);
  });

  it("leaves anything but a JSON object to be shown as text", () => {
    for (const text of ["A plain description", "[1,2]", "42", "null", "{}", "{broken"]) {
      expect(parseCollectibleDetails(text)).toBeNull();
    }
  });
});

describe("CollectibleCard details", () => {
  const render = (details: string) =>
    renderToStaticMarkup(
      createElement(CollectibleCard, {
        name: "Genesis",
        collectible: { schema: "Cfa", media: null, attachments: [], details } as never,
      }),
    );

  it("keeps the collection visible and the traits in a closed section", () => {
    const markup = render('{"collection":"Genesis OG","traits":{"rarity":"Rare"}}');
    const [visible, traits] = markup.split("<details");
    expect(visible).toContain("Genesis OG");
    expect(traits).toContain("Rare");
    expect(traits.slice(0, traits.indexOf(">"))).not.toMatch(/\sopen/);
    expect(markup).not.toContain("&quot;collection&quot;");
  });

  it("shows plain text details as they are", () => {
    expect(render("A plain description")).toContain("A plain description");
  });
});
