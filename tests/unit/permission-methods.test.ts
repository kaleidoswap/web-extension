import { describe, it, expect, beforeEach } from "vitest";
import {
  approveWebAppOrigin,
  isMethodAllowed,
  setOriginMethods,
  getOriginPermission,
  revokeWebAppOrigin,
  GRANTABLE_CAPABILITIES,
} from "@/background/permission-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const ORIGIN = "https://dapp.example";

describe("per-origin method allowlist", () => {
  beforeEach(async () => {
    await revokeWebAppOrigin(ORIGIN);
  });

  it("stores every grantable capability explicitly for full access", async () => {
    await approveWebAppOrigin(ORIGIN);
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.methods).toEqual([...GRANTABLE_CAPABILITIES]);
    expect(await isMethodAllowed(ORIGIN, "sendPayment")).toBe(true);
    expect(await isMethodAllowed(ORIGIN, "signPsbt")).toBe(true);
  });

  it("restricts to the granted capabilities when an allowlist is set", async () => {
    await approveWebAppOrigin(ORIGIN, ["makeInvoice"]);
    expect(await isMethodAllowed(ORIGIN, "makeInvoice")).toBe(true);
    expect(await isMethodAllowed(ORIGIN, "sendPayment")).toBe(false);
    expect(await isMethodAllowed(ORIGIN, "signPsbt")).toBe(false);
  });

  it("ignores unknown capability keys", async () => {
    await approveWebAppOrigin(ORIGIN, ["makeInvoice", "totallyMadeUp"]);
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.methods).toEqual(["makeInvoice"]);
  });

  it("re-approving with new methods updates the allowlist", async () => {
    await approveWebAppOrigin(ORIGIN, ["makeInvoice"]);
    await approveWebAppOrigin(ORIGIN, ["sendPayment", "signMessage"]);
    expect(await isMethodAllowed(ORIGIN, "makeInvoice")).toBe(false);
    expect(await isMethodAllowed(ORIGIN, "sendPayment")).toBe(true);
  });

  it("re-approving with no methods preserves the existing allowlist", async () => {
    await approveWebAppOrigin(ORIGIN, ["makeInvoice"]);
    await approveWebAppOrigin(ORIGIN); // e.g. a later enable() with no selection
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.methods).toEqual(["makeInvoice"]);
  });

  it("setOriginMethods(null) resets to every grantable capability", async () => {
    await approveWebAppOrigin(ORIGIN, ["makeInvoice"]);
    await setOriginMethods(ORIGIN, null);
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.methods).toEqual([...GRANTABLE_CAPABILITIES]);
    expect(await isMethodAllowed(ORIGIN, "sendPayment")).toBe(true);
  });

  it("grants nothing to a record without a capability list", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.WEBAPP_PERMISSIONS]: { [ORIGIN]: { origin: ORIGIN, approvedAt: 1 } },
    });
    expect(await isMethodAllowed(ORIGIN, "sendPayment")).toBe(false);
  });

  it("denies an unapproved origin", async () => {
    expect(await isMethodAllowed("https://not-approved.example", "sendPayment")).toBe(false);
  });
});
