import { describe, expect, it, vi } from "vitest";
import { handleRouteMessage } from "@/background/routes";
import type { MiddlewareDeps } from "@/background/middleware";
import { bytesFromWire, bytesToWire } from "@/lib/runtime/bytes-wire";
import { validatePayload } from "@/protocols/types/messages-schema";

/** chrome.runtime messaging serializes payloads and responses as JSON. */
function overTheWire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function depsWithAdapter(adapter: Record<string, unknown>): MiddlewareDeps {
  return {
    protocolManager: {
      getAdapter: vi.fn(() => ({ isConnected: () => true, ...adapter })),
    },
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  } as unknown as MiddlewareDeps;
}

function route(action: string, data: Record<string, unknown>, deps: MiddlewareDeps) {
  return handleRouteMessage({
    action,
    data,
    deps,
  });
}

describe("RGB local backup file over the message boundary", () => {
  const artifact = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31) & 0xff);

  it("round-trips export → import byte for byte", async () => {
    const restoreBackup = vi.fn().mockResolvedValue(undefined);
    const deps = depsWithAdapter({
      backup: vi.fn().mockResolvedValue(artifact),
      restoreBackup,
    });

    const exported = overTheWire(await route("RGB_BACKUP", { password: "pw" }, deps));
    const fileBytes = bytesFromWire(exported, "RGB backup");
    expect(fileBytes).toEqual(artifact);

    const payload = overTheWire({ backupBase64: bytesToWire(fileBytes), password: "pw" });
    await route("RGB_RESTORE_BACKUP", payload, deps);

    const [{ backupBytes, password }] = restoreBackup.mock.calls[0];
    expect(backupBytes).toBeInstanceOf(Uint8Array);
    expect(backupBytes).toEqual(artifact);
    expect(password).toBe("pw");
  }, 30_000);

  it("rejects a restore payload without base64 bytes", async () => {
    const restoreBackup = vi.fn();
    const deps = depsWithAdapter({ restoreBackup });
    await expect(
      route("RGB_RESTORE_BACKUP", { backupBase64: { 0: 1 }, password: "pw" }, deps),
    ).rejects.toThrow(/base64/);
    expect(restoreBackup).not.toHaveBeenCalled();
  });

  it("requires a password and base64 string in the schema", () => {
    expect(() => validatePayload("RGB_BACKUP", { password: "" })).toThrow();
    expect(() =>
      validatePayload("RGB_RESTORE_BACKUP", { backupBytes: { 0: 1 }, password: "pw" }),
    ).toThrow(/backupBase64/);
    expect(validatePayload("RGB_RESTORE_BACKUP", { backupBase64: "AAE=", password: "pw" })).toEqual(
      { backupBase64: "AAE=", password: "pw" },
    );
  });
});
