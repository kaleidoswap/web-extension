/**
 * Chrome-like `chrome.storage.local` for one spec file.
 *
 * The shared mock in tests/unit/setup.ts hands back the stored objects
 * themselves, so two read-modify-writes that interleave edit one shared
 * object and a lost update cannot show. Chrome serializes on both sides: a
 * `get` is an independent snapshot and a `set` stores a copy. Call this at the
 * top of a spec to get those semantics there, and only there.
 */
import { afterAll, beforeAll } from "vitest";

import { mockStorageGet, mockStorageSet } from "../setup";

type Impl = (...args: unknown[]) => unknown;

export function useSnapshotStorage(): void {
  let get: Impl | undefined;
  let set: Impl | undefined;
  beforeAll(() => {
    get = mockStorageGet.getMockImplementation() as Impl | undefined;
    set = mockStorageSet.getMockImplementation() as Impl | undefined;
    if (!get || !set) throw new Error("the shared storage mock has no implementation to wrap");
    const originalGet = get;
    const originalSet = set;
    mockStorageGet.mockImplementation(async (...args: unknown[]) =>
      structuredClone(await originalGet(...args)),
    );
    mockStorageSet.mockImplementation(async (items: unknown) =>
      originalSet(structuredClone(items)),
    );
  });
  afterAll(() => {
    if (get) mockStorageGet.mockImplementation(get);
    if (set) mockStorageSet.mockImplementation(set);
  });
}
