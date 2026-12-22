import { describe, expect, it, vi } from "vitest";

import {
  resolveExternalLightningNodeState,
  switchExternalLightningNode,
} from "@/background/external-lightning-node";

describe("external Lightning node selection", () => {
  it("fails closed for legacy state that would restore both RLN and Lightning NWC", () => {
    expect(
      resolveExternalLightningNodeState({
        persistedSelection: undefined,
        rgbMode: "rln",
        rlnConfigured: true,
        nwcConfigured: true,
        lndConfigured: false,
      }),
    ).toEqual({
      selectedNode: null,
      selectionIssue: "conflict",
      rlnConfigured: true,
      nwcConfigured: true,
      lndConfigured: false,
    });
  });

  it("preserves deterministic legacy behavior when only one external node can be active", () => {
    expect(
      resolveExternalLightningNodeState({
        persistedSelection: undefined,
        rgbMode: "rln",
        rlnConfigured: true,
        nwcConfigured: false,
        lndConfigured: false,
      }).selectedNode,
    ).toBe("rln");
    expect(
      resolveExternalLightningNodeState({
        persistedSelection: undefined,
        rgbMode: "l1",
        rlnConfigured: true,
        nwcConfigured: true,
        lndConfigured: false,
      }).selectedNode,
    ).toBe("nwc");
  });

  it("selects direct LND when it is the only configured external provider", () => {
    expect(
      resolveExternalLightningNodeState({
        persistedSelection: undefined,
        rgbMode: "l1",
        rlnConfigured: false,
        nwcConfigured: false,
        lndConfigured: true,
      }),
    ).toEqual({
      selectedNode: "lnd",
      selectionIssue: null,
      rlnConfigured: false,
      nwcConfigured: false,
      lndConfigured: true,
    });
  });

  it("fails closed when direct LND makes an unpersisted provider choice ambiguous", () => {
    expect(
      resolveExternalLightningNodeState({
        persistedSelection: undefined,
        rgbMode: "l1",
        rlnConfigured: false,
        nwcConfigured: true,
        lndConfigured: true,
      }),
    ).toEqual({
      selectedNode: null,
      selectionIssue: "conflict",
      rlnConfigured: false,
      nwcConfigured: true,
      lndConfigured: true,
    });
  });

  it("honors an explicit switch while retaining both saved configurations", () => {
    expect(
      resolveExternalLightningNodeState({
        persistedSelection: "nwc",
        rgbMode: "rln",
        rlnConfigured: true,
        nwcConfigured: true,
        lndConfigured: true,
      }),
    ).toEqual({
      selectedNode: "nwc",
      selectionIssue: null,
      rlnConfigured: true,
      nwcConfigured: true,
      lndConfigured: true,
    });
  });

  it("restores only the persisted node after restart and keeps an explicit pause fail-closed", () => {
    for (const selectedNode of ["rln", "nwc", "lnd"] as const) {
      expect(
        resolveExternalLightningNodeState({
          persistedSelection: selectedNode,
          rgbMode: "rln",
          rlnConfigured: true,
          nwcConfigured: true,
          lndConfigured: true,
        }),
      ).toMatchObject({ selectedNode, selectionIssue: null });
    }
    expect(
      resolveExternalLightningNodeState({
        persistedSelection: "none",
        rgbMode: "rln",
        rlnConfigured: true,
        nwcConfigured: true,
        lndConfigured: true,
      }),
    ).toMatchObject({
      selectedNode: null,
      selectionIssue: null,
      lndConfigured: true,
    });
  });

  it("deactivates the old node before preparing the replacement and commits last", async () => {
    const calls: string[] = [];
    await switchExternalLightningNode({
      currentNode: "rln",
      targetNode: "nwc",
      clearSelection: vi.fn(async () => calls.push("clear")),
      deactivateCurrent: vi.fn(async () => calls.push("deactivate-rln")),
      prepareTarget: vi.fn(async () => calls.push("prepare-nwc")),
      commitTarget: vi.fn(async () => calls.push("commit-nwc")),
      restoreCurrent: vi.fn(async () => calls.push("restore-rln")),
    });

    expect(calls).toEqual(["clear", "deactivate-rln", "prepare-nwc", "commit-nwc"]);
  });

  it.each([
    ["nwc", "lnd"],
    ["lnd", "nwc"],
  ] as const)(
    "rolls back a prepared target before restoring the previous node for %s → %s commit failure",
    async (currentNode, targetNode) => {
      const calls: string[] = [];
      const commitError = new Error("selection storage unavailable");

      await expect(
        switchExternalLightningNode({
          currentNode,
          targetNode,
          clearSelection: vi.fn(async () => calls.push("clear")),
          deactivateCurrent: vi.fn(async () => calls.push(`deactivate-${currentNode}`)),
          prepareTarget: vi.fn(async () => calls.push(`prepare-${targetNode}`)),
          commitTarget: vi.fn(async () => {
            calls.push(`commit-${targetNode}`);
            throw commitError;
          }),
          rollbackTarget: vi.fn(async () => calls.push(`rollback-${targetNode}`)),
          restoreCurrent: vi.fn(async () => calls.push(`restore-${currentNode}`)),
        }),
      ).rejects.toBe(commitError);

      expect(calls).toEqual([
        "clear",
        `deactivate-${currentNode}`,
        `prepare-${targetNode}`,
        `commit-${targetNode}`,
        `rollback-${targetNode}`,
        `restore-${currentNode}`,
      ]);
    },
  );

  it("preserves the commit error and does not restore the previous node when target rollback fails", async () => {
    const calls: string[] = [];
    const commitError = new Error("selection storage unavailable");

    await expect(
      switchExternalLightningNode({
        currentNode: "nwc",
        targetNode: "lnd",
        clearSelection: vi.fn(async () => calls.push("clear")),
        deactivateCurrent: vi.fn(async () => calls.push("deactivate-nwc")),
        prepareTarget: vi.fn(async () => calls.push("prepare-lnd")),
        commitTarget: vi.fn(async () => {
          calls.push("commit-lnd");
          throw commitError;
        }),
        rollbackTarget: vi.fn(async () => {
          calls.push("rollback-lnd");
          throw new Error("sensitive cleanup failure");
        }),
        restoreCurrent: vi.fn(async () => calls.push("restore-nwc")),
      }),
    ).rejects.toBe(commitError);

    expect(calls).toEqual(["clear", "deactivate-nwc", "prepare-lnd", "commit-lnd", "rollback-lnd"]);
  });

  it("restores the previous node if preparing the replacement fails", async () => {
    const calls: string[] = [];
    await expect(
      switchExternalLightningNode({
        currentNode: "nwc",
        targetNode: "lnd",
        clearSelection: vi.fn(async () => calls.push("clear")),
        deactivateCurrent: vi.fn(async () => calls.push("deactivate-nwc")),
        prepareTarget: vi.fn(async () => {
          calls.push("prepare-lnd");
          throw new Error("LND unavailable");
        }),
        commitTarget: vi.fn(async () => calls.push("commit-lnd")),
        restoreCurrent: vi.fn(async () => calls.push("restore-nwc")),
      }),
    ).rejects.toThrow("LND unavailable");

    expect(calls).toEqual(["clear", "deactivate-nwc", "prepare-lnd", "restore-nwc"]);
  });
});
