import { describe, expect, it, vi } from "vitest";

import { ensureBunkerHostPermission } from "@/components/settings/nip46-helpers";

describe("Nostr Connect host permission gate", () => {
  it("checks permission on every bunker generation instead of trusting stale UI state", async () => {
    const ensurePermission = vi.fn().mockResolvedValue(false);

    await expect(ensureBunkerHostPermission(ensurePermission)).resolves.toBe(false);

    expect(ensurePermission).toHaveBeenCalledOnce();
  });
});
