/** Actual received allocations, never the invoice's requested amount or wallet balance. */
export function receivedFungibleAmount(assignments: unknown): string | null {
  if (!Array.isArray(assignments) || assignments.length === 0) return null;
  let sum = 0n;
  for (const assignment of assignments) {
    const value =
      assignment?.Fungible ?? (assignment?.type === "Fungible" ? assignment.value : undefined);
    if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)) return null;
    if (!(
      (typeof value === "string" && /^\d+$/.test(value)) ||
      typeof value === "number" ||
      typeof value === "bigint"
    ))
      return null;
    const units = BigInt(value);
    if (units < 0n) return null;
    sum += units;
  }
  return sum.toString();
}

export function formatRgbReceivedAmount(
  units: string | null | undefined,
  precision?: number,
): string | null {
  if (!units || !/^\d+$/.test(units)) return null;
  if (precision === undefined || !Number.isInteger(precision) || precision < 0 || precision > 18)
    return null;
  const padded = units.padStart(precision + 1, "0");
  const integer = precision ? padded.slice(0, -precision) : padded;
  const fraction = precision ? padded.slice(-precision).replace(/0+$/, "") : "";
  return `${BigInt(integer).toLocaleString()}${
    fraction
      ? `${
          Intl.NumberFormat()
            .formatToParts(1.1)
            .find((p) => p.type === "decimal")?.value ?? "."
        }${fraction}`
      : ""
  }`;
}

export function rgbConfirmationCount(status: unknown, tip: unknown): number | null {
  const tx = status as { confirmed?: unknown; block_height?: unknown } | null;
  if (tx?.confirmed === false) return 0;
  if (
    tx?.confirmed !== true ||
    !Number.isSafeInteger(tx.block_height) ||
    Number(tx.block_height) < 0 ||
    !Number.isSafeInteger(tip) ||
    Number(tip) < Number(tx.block_height)
  )
    return null;
  return Number(tip) - Number(tx.block_height) + 1;
}

export function rgbReceiveNetworkLabel(network: string): string {
  return (
    (
      {
        mainnet: "Mainnet",
        signet: "Signet",
        mutinynet: "Mutinynet",
        testnet: "Testnet",
        regtest: "Regtest",
      } as Record<string, string>
    )[network.toLowerCase()] ?? network
  );
}
