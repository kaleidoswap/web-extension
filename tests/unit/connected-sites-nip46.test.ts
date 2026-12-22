import { describe, expect, it } from "vitest";

import type { OriginPermissionView } from "@/lib/runtime/background-api-protocol";
import { getNip46ConnectedApps } from "@/components/settings/nip46-helpers";

describe("Connected Apps NIP-46 clients", () => {
  it("exposes an authorized bunker client as a connected application", () => {
    const permission: OriginPermissionView = {
      origin: `nip46:${"a".repeat(64)}`,
      approvedAt: 1_720_000_000_000,
    };

    expect(getNip46ConnectedApps([permission])).toEqual([
      {
        origin: permission.origin,
        clientPubkey: "a".repeat(64),
        approvedAt: permission.approvedAt,
      },
    ]);
  });
});
