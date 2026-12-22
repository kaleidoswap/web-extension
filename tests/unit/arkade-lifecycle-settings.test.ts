import { describe, expect, it } from "vitest";

import {
  buildArkadeLifecycleStoragePatch,
  getArkadeLifecycleSettings,
} from "@/protocols/arkade/lifecycle-settings";
import { DEFAULT_DELEGATOR_URL, DEFAULT_VTXO_THRESHOLD_SECONDS } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

describe("arkade lifecycle settings", () => {
  it("prefers dedicated storage keys over protocol config", () => {
    expect(
      getArkadeLifecycleSettings({
        stored: {
          [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: " https://delegator.example.com ",
          [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: true,
          [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: "86400",
        },
        protocolConfig: {
          delegatorUrl: "https://old.example.com",
          delegationEnabled: false,
          vtxoThresholdSeconds: 123,
        },
      }),
    ).toEqual({
      delegatorUrl: "https://delegator.example.com",
      delegationEnabled: true,
      vtxoThresholdSeconds: 86400,
    });
  });

  it("falls back to defaults when values are absent or invalid", () => {
    expect(
      getArkadeLifecycleSettings({
        stored: {
          [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: "not-a-number",
        },
      }),
    ).toEqual({
      delegatorUrl: DEFAULT_DELEGATOR_URL,
      delegationEnabled: true,
      vtxoThresholdSeconds: DEFAULT_VTXO_THRESHOLD_SECONDS,
    });
  });

  it("builds the storage patch used by the background updater", () => {
    expect(
      buildArkadeLifecycleStoragePatch({
        delegatorUrl: "https://delegator.example.com",
        delegationEnabled: true,
        vtxoThresholdSeconds: 172800,
      }),
    ).toEqual({
      [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: "https://delegator.example.com",
      [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: true,
      [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: 172800,
    });
  });

  describe("sanitizer defensiveness — corrupt storage values fall back cleanly", () => {
    it("falls back to the default delegator URL when a non-string is stored", () => {
      expect(
        getArkadeLifecycleSettings({
          stored: { [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: 42 },
        }).delegatorUrl,
      ).toBe(DEFAULT_DELEGATOR_URL);
    });

    it("falls back when delegator URL is an empty / whitespace-only string", () => {
      expect(
        getArkadeLifecycleSettings({
          stored: { [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: "   " },
        }).delegatorUrl,
      ).toBe(DEFAULT_DELEGATOR_URL);
    });

    it("accepts delegationEnabled as string 'true' / 'yes' / '1'", () => {
      for (const raw of ["true", "TRUE", " yes ", "1"]) {
        expect(
          getArkadeLifecycleSettings({
            stored: { [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: raw },
          }).delegationEnabled,
        ).toBe(true);
      }
    });

    it("accepts delegationEnabled as the number 1 and rejects 0 / NaN", () => {
      expect(
        getArkadeLifecycleSettings({
          stored: { [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: 1 },
        }).delegationEnabled,
      ).toBe(true);
      expect(
        getArkadeLifecycleSettings({
          stored: { [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: 0 },
        }).delegationEnabled,
      ).toBe(false);
      expect(
        getArkadeLifecycleSettings({
          stored: { [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: Number.NaN },
        }).delegationEnabled,
      ).toBe(false);
    });

    it("rejects garbage strings for delegationEnabled", () => {
      for (const raw of ["", "nope", "maybe", "0", "false"]) {
        expect(
          getArkadeLifecycleSettings({
            stored: { [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: raw },
          }).delegationEnabled,
        ).toBe(false);
      }
    });

    it("defaults missing delegationEnabled to true like the Arkade wallet", () => {
      expect(getArkadeLifecycleSettings().delegationEnabled).toBe(true);
      expect(
        getArkadeLifecycleSettings({
          stored: {},
          protocolConfig: {},
        }).delegationEnabled,
      ).toBe(true);
    });

    it("treats corrupt explicit values for delegationEnabled as false", () => {
      for (const raw of [null, {}, [], () => true]) {
        expect(
          getArkadeLifecycleSettings({
            stored: { [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: raw },
          }).delegationEnabled,
        ).toBe(false);
      }
    });
  });
});
