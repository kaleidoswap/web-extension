export interface CollectibleTrait {
  label: string;
  value: string;
}

export interface CollectibleDetails {
  collection?: string;
  edition?: string;
  description?: string;
  traits: CollectibleTrait[];
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** "background_color" and "backgroundColor" both read "Background color". */
function labelFrom(key: string): string {
  const words = key
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function textFrom(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function traitsFrom(value: unknown): CollectibleTrait[] {
  if (isObject(value)) {
    return Object.entries(value).map(([key, v]) => ({ label: labelFrom(key), value: textFrom(v) }));
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      isObject(item) && typeof item.trait_type === "string" && "value" in item
        ? { label: labelFrom(item.trait_type), value: textFrom(item.value) }
        : { label: "", value: textFrom(item) },
    );
  }
  return [{ label: "Traits", value: textFrom(value) }];
}

/**
 * Structured view of a collectible's `details`, which is free text set by the
 * issuer and often holds JSON. Null when it isn't a JSON object: show it as is.
 * Fields without a place of their own are listed as traits, so none is dropped.
 */
export function parseCollectibleDetails(details: string): CollectibleDetails | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(details);
  } catch {
    return null;
  }
  if (!isObject(parsed) || Object.keys(parsed).length === 0) return null;

  const result: CollectibleDetails = { traits: [] };
  for (const [key, value] of Object.entries(parsed)) {
    if ((key === "collection" || key === "description") && typeof value === "string") {
      result[key] = value;
    } else if (key === "edition" && (typeof value === "string" || typeof value === "number")) {
      result.edition = String(value);
    } else if (key === "traits" || key === "attributes") {
      result.traits.push(...traitsFrom(value));
    } else {
      result.traits.push({ label: labelFrom(key), value: textFrom(value) });
    }
  }
  return result;
}
