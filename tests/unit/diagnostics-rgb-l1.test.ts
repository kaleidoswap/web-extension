import { afterEach, describe, expect, it } from "vitest";
import { buildDiagnosticsBlobAsync } from "@/lib/diagnostics";
import { buildRgbL1Snapshot } from "@/lib/rgb-l1-diagnostics";
import { log } from "@/lib/log";
import { clearStorage, seedSessionStorage } from "./setup";

describe("RGB-L1 snapshot block", () => {
  const baseCtx2 = {
    version: "0.1.0",
    userAgent: "ua",
    protocols: {},
    walletStatus: "connected",
  };
  const txid = "a".repeat(64);

  afterEach(() => {
    log.clear();
    clearStorage();
  });

  it("lists unsettled transfers with raw status, txid, shortened recipient and config", async () => {
    seedSessionStorage({
      "kaleidoswap:rgbL1Snapshot": buildRgbL1Snapshot(
        [
          {
            idx: 7,
            kind: "ReceiveWitness",
            status: "WaitingConfirmations",
            txid,
            recipientId: "utxob:2abcdefghijklmnopqrstuvwxyz-0123456789",
            expiration: 1_800_000_000,
          },
          { idx: 8, kind: "Send", status: "Settled", txid: "b".repeat(64) },
        ],
        {
          network: "signet",
          indexerUrl: "https://user:pw@esplora.example/api?token=s3cret",
          transportEndpoints: ["rpcs://proxy.example/0.4/json-rpc"],
        },
        Date.UTC(2026, 11, 15),
      ),
    });
    const out = await buildDiagnosticsBlobAsync(baseCtx2);
    expect(out).toContain("RGB-L1 snapshot");
    expect(out).toContain("#7 kind=ReceiveWitness status=WaitingConfirmations");
    expect(out).toContain(`txid=${txid}`);
    expect(out).toContain("recipient=utxob:2a…456789");
    expect(out).not.toContain("klmnopqrstuvwxyz-0123");
    expect(out).not.toContain("#8");
    expect(out).toContain("Indexer:      https://esplora.example/api");
    expect(out).not.toContain("s3cret");
    expect(out).not.toContain("user:pw");
    expect(out).toContain("Proxy:        rpcs://proxy.example/0.4/json-rpc");
  });

  it("omits the block when no snapshot was recorded", async () => {
    expect(await buildDiagnosticsBlobAsync(baseCtx2)).not.toContain("RGB-L1 snapshot");
  });

  it("reports an empty unsettled list explicitly", async () => {
    seedSessionStorage({ "kaleidoswap:rgbL1Snapshot": buildRgbL1Snapshot([], {}) });
    expect(await buildDiagnosticsBlobAsync(baseCtx2)).toContain("none unsettled");
  });
});
