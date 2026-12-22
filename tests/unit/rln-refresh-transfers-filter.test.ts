import { describe, expect, it } from "vitest";
import { RlnClient } from "kaleido-sdk/rln";

/**
 * RLN 0.7.1 made `filter` mandatory on POST /refreshtransfers. A body without it
 * is rejected with a 400 *before* the node syncs anything, so no incoming RGB
 * transfer ever leaves `WaitingCounterparty` and the balance never appears.
 *
 * Every caller in this codebase reaches `refreshTransfers` with a **partial**
 * body — `@kaleidoswap/wallet-engine`'s `RgbAdapter` and `@kaleidoswap/wdk-wallet-rln`'s
 * `RlnAccount` both send `{ skip_sync }` and nothing else. Upstream's own default
 * was `body || { skip_sync: false, filter: [] }`, which only applies when the body
 * is absent entirely, so it never fired for any real caller. We carry
 * `patches/kaleido-sdk@0.1.18.patch` to merge the required fields *underneath* the
 * caller's body instead.
 *
 * These assertions deliberately exercise the installed, patched SDK rather than a
 * local copy of the merge: if a kaleido-sdk bump drops the patch, this test fails
 * instead of the node silently rejecting every refresh again.
 */

interface PostCall {
  path: string;
  body: Record<string, unknown> | undefined;
}

/** An RlnClient whose node transport records requests instead of sending them. */
function recordingClient(calls: PostCall[]): RlnClient {
  const node = {
    POST: async (path: string, init?: { body?: Record<string, unknown> }) => {
      calls.push({ path, body: init?.body });
      return { data: {} };
    },
  };
  return new RlnClient(undefined as never, undefined, node as never);
}

async function bodySentFor(body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const calls: PostCall[] = [];
  await recordingClient(calls).refreshTransfers(body as never);
  expect(calls).toHaveLength(1);
  expect(calls[0].path).toBe("/refreshtransfers");
  return calls[0].body ?? {};
}

describe("RlnClient.refreshTransfers request shape", () => {
  // The two shapes real callers send, plus the two degenerate ones. Every single
  // one must carry `filter`, or the node 400s and transfers never settle.
  it.each([
    ["no body (SDK's own default path)", undefined],
    ["RgbAdapter / RlnAccount partial body", { skip_sync: false }],
    ["bare empty object", {}],
  ])("always sends a filter — %s", async (_label, body) => {
    const sent = await bodySentFor(body);
    expect(sent.filter).toEqual([]);
    expect(sent.skip_sync).toBe(false);
  });

  // A plain `{ ...defaults, ...body }` merge is defeated by an explicitly-present
  // key holding undefined/null — the key wins the spread and the required field
  // goes out empty. Both call sites use `??` instead, so these hold too.
  it.each([
    ["explicit undefined", undefined],
    ["explicit null", null],
  ])("still sends a filter when the caller passes %s", async (_label, value) => {
    const sent = await bodySentFor({ filter: value, skip_sync: value });
    expect(sent.filter).toEqual([]);
    expect(sent.skip_sync).toBe(false);
  });

  it("does not clobber a caller's own filter", async () => {
    const filter = [{ status: "WaitingCounterparty", incoming: true }];
    const sent = await bodySentFor({ filter, skip_sync: false });
    expect(sent.filter).toEqual(filter);
  });

  it("preserves caller fields while still supplying the required ones", async () => {
    const sent = await bodySentFor({ skip_sync: true, asset_id: "rgb:abc" });
    expect(sent).toEqual({ skip_sync: true, filter: [], asset_id: "rgb:abc" });
  });
});
