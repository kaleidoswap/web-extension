import type { RgbAssignment } from "@/lib/runtime/background-api-protocol";

/**
 * Units an RGB assignment carries: the value of a Fungible (or InflationRight)
 * assignment, one for a NonFungible one (a UDA is a single token), zero for
 * ReplaceRight / Any. Accepts every shape rgb-lib and the node emit:
 * `{ type, value }`, `{ Fungible: n }` and the bare `"NonFungible"`.
 */
export function getAssignmentAmount(assignment: RgbAssignment | unknown): number {
  if (assignment === "NonFungible") return 1;
  if (!assignment || typeof assignment !== "object") return 0;
  const record = assignment as Record<string, unknown>;
  const numeric = (value: unknown) => {
    const n = typeof value === "string" ? Number(value) : value;
    return typeof n === "number" && Number.isFinite(n) ? n : 0;
  };
  if (record.Fungible !== undefined) return numeric(record.Fungible);
  if (record.InflationRight !== undefined) return numeric(record.InflationRight);
  if ("NonFungible" in record) return 1;
  switch (record.type) {
    case "Fungible":
    case "InflationRight":
      return numeric(record.value);
    case "NonFungible":
      return 1;
    case undefined:
      return numeric(record.value);
    default:
      return 0;
  }
}

/**
 * Get the amount carried by a transfer. Prefers `requested_assignment` (set
 * for outgoing transfers); falls back to summing `assignments[]` for incoming
 * transfers where the node populates the latter.
 */
export function getTransferAmount(transfer: {
  requested_assignment?: RgbAssignment | null;
  assignments?: RgbAssignment[];
}): number {
  const requested = getAssignmentAmount(transfer.requested_assignment);
  if (requested > 0) return requested;

  if (Array.isArray(transfer.assignments) && transfer.assignments.length > 0) {
    return transfer.assignments.reduce((sum, a) => sum + getAssignmentAmount(a), 0);
  }

  return 0;
}
