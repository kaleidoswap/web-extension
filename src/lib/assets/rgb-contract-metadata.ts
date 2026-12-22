/** NWC nodes expose the contract's public record through the list grouped by schema. */
export function findListedRgbContract(assetId: string, list: object) {
  for (const [schema, rows] of Object.entries(list)) {
    if (!Array.isArray(rows)) continue;
    const contract = rows.find((row) => (row?.asset_id ?? row?.assetId) === assetId);
    if (contract) return { schema, ...contract };
  }
  return null;
}

/** Public contract fields exposed by rgb-lib (camelCase) and RLN (snake_case). */
export function rgbContractMetadata(assetId: string, value: unknown) {
  const raw = (value ?? {}) as Record<string, unknown>;
  const text = (field: unknown) => (typeof field === "string" && field.length ? field : undefined);
  const units = (field: unknown) =>
    typeof field === "bigint" || (typeof field === "number" && Number.isSafeInteger(field))
      ? String(field)
      : typeof field === "string" && /^\d+$/.test(field)
        ? field
        : undefined;
  const media = (raw.media ?? (raw.token as { media?: unknown } | null)?.media) as
    { mime?: unknown; digest?: unknown } | undefined;
  return {
    assetId,
    schema: text(raw.assetSchema ?? raw.asset_schema ?? raw.schema),
    ticker: text(raw.ticker),
    name: text(raw.name),
    details: text(raw.details),
    precision: typeof raw.precision === "number" ? raw.precision : undefined,
    initialSupply: units(raw.initialSupply ?? raw.initial_supply),
    issuedSupply: units(raw.issuedSupply ?? raw.issued_supply),
    maxSupply: units(raw.maxSupply ?? raw.max_supply),
    knownCirculatingSupply: units(raw.knownCirculatingSupply ?? raw.known_circulating_supply),
    timestamp: units(raw.timestamp),
    addedAt: units(raw.addedAt ?? raw.added_at),
    rejectListUrl: text(raw.rejectListUrl ?? raw.reject_list_url),
    media:
      media && (text(media.mime) || text(media.digest))
        ? { mime: text(media.mime), digest: text(media.digest) }
        : undefined,
  };
}

export type RgbContractMetadata = ReturnType<typeof rgbContractMetadata>;
