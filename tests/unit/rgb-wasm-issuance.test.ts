import { afterEach, describe, expect, it, vi } from "vitest";
import { loadRgbL1WasmAdapter } from "@/protocols/rgb-l1/wasm-loader";

vi.mock("@utexo/rgb-lib-wasm", () => ({
  default: vi.fn().mockResolvedValue(undefined),
  init: vi.fn(),
}));
type IssueParams = { ticker: string; name: string; precision: number; amounts: number[] };
type Issuer = {
  account: { issueAssetNia: ReturnType<typeof vi.fn>; flush: ReturnType<typeof vi.fn> };
  issueAssetNia: (
    input: IssueParams,
  ) => Promise<{ assetId: string; asset: Record<string, unknown> }>;
  qaIssueAssetNia: (input: IssueParams) => Promise<{ issued: unknown }>;
};
const params = { ticker: "TST", name: "Test", precision: 0, amounts: [10] };
async function setup() {
  const adapter = (await loadRgbL1WasmAdapter()) as unknown as Issuer;
  adapter.account = { issueAssetNia: vi.fn(), flush: vi.fn().mockResolvedValue(undefined) };
  return adapter;
}

afterEach(() => vi.unstubAllEnvs());
describe("RGB-L1 issuance through the engine's asynchronous account queue", () => {
  it("awaits issuance before flushing and returning a cloneable result", async () => {
    const adapter = await setup();
    let resolve!: (value: unknown) => void;
    adapter.account.issueAssetNia.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = adapter.issueAssetNia(params);
    void pending.catch(() => {});
    expect(adapter.account.flush).not.toHaveBeenCalled();
    class Asset {
      get assetId() {
        return "rgb:issued";
      }
      get ticker() {
        return "TST";
      }
    }
    resolve(new Asset());
    const result = await pending;
    expect(result).toEqual({
      assetId: "rgb:issued",
      asset: { assetId: "rgb:issued", ticker: "TST" },
    });
    expect(structuredClone(result)).toEqual(result);
    expect(adapter.account.flush).toHaveBeenCalledOnce();
  });

  it("preserves issuance failures instead of replacing them with a hollow-result error", async () => {
    const adapter = await setup();
    const cause = new Error("Insufficient colorable UTXOs");
    // Observe the mocked rejection too so the pre-fix test has no unhandled rejection.
    const issuance = Promise.reject(cause);
    void issuance.catch(() => {});
    adapter.account.issueAssetNia.mockReturnValue(issuance);
    await expect(adapter.issueAssetNia(params)).rejects.toBe(cause);
    expect(adapter.account.flush).not.toHaveBeenCalled();
  });

  it("rejects a settled result without an asset id", async () => {
    const adapter = await setup();
    adapter.account.issueAssetNia.mockResolvedValue({});
    await expect(adapter.issueAssetNia(params)).rejects.toThrow("no asset id");
  });

  it("awaits issuance on the QA path as well", async () => {
    vi.stubEnv("VITE_ENABLE_RGB_L1_QA_HOOKS", "true");
    const adapter = await setup();
    adapter.account.issueAssetNia.mockResolvedValue({ asset_id: "rgb:qa" });
    const result = await adapter.qaIssueAssetNia(params);
    expect(result.issued).toEqual({ asset_id: "rgb:qa" });
    expect(structuredClone(result)).toEqual(result);
  });
});
