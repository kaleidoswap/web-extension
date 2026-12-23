/**
 * Live Bark (Second's implementation, signet) inside the REAL MV3 service worker.
 *
 * Everything else about bark can be proved in a page or a worker; this cannot.
 * The wallet only works in the SW if three things hold at once, and each one
 * failed at some point while this was built:
 *   - esbuild resolves `@secondts/bark` to the glue and the packaged binary
 *     loads through `chrome.runtime.getURL`,
 *   - the `Window` alias is in place before the first open, or bark fails with
 *     "failed to open IndexedDB: Not running in a browser window",
 *   - the Bark server is reachable from the SW's fetch (host permissions).
 *
 * Drives the production path — `getProtocolManager().connect("BARK", …)` — so
 * a regression in the loader, the lazy adapter or the manifest fails here.
 *
 * Opt-in (BARK_INTEGRATION=true): it talks to ark.signet.2nd.dev. Set
 * BARK_TEST_MNEMONIC to a funded signet wallet to also cover the mailbox
 * recovery scan (a fresh profile has no IndexedDB, so the balance can only
 * come back from the server).
 */

import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { test, expect } from "../fixtures/extension";
import { isIntegrationEnabled } from "./helpers/_helpers";

const integrationEnabled = isIntegrationEnabled("BARK_INTEGRATION");

// Never capture traces/screenshots/videos — this spec may use a funded signet mnemonic.
test.use({ trace: "off", screenshot: "off", video: "off" });

const SIGNET_ARK_SERVER = "https://ark.signet.2nd.dev";
const SIGNET_ESPLORA = "https://esplora.signet.2nd.dev";

interface BarkProbeResult {
  connected: boolean;
  address: string;
  network?: string;
  nodeId?: string;
  spendableSats: number;
  totalSats: number;
  error?: string;
}

test.describe("Bark (signet) — MV3 service worker", () => {
  test.skip(
    !integrationEnabled,
    "BARK_INTEGRATION is not set to true — see tests/integration-e2e/README.md",
  );

  test("opens a wallet, reaches the Bark server and issues an address", async ({ context }) => {
    let background = context.serviceWorkers()[0];
    if (!background) {
      background = await context.waitForEvent("serviceworker", { timeout: 30_000 });
    }

    await expect
      .poll(
        () =>
          background.evaluate(
            () => typeof (globalThis as { getProtocolManager?: unknown }).getProtocolManager === "function",
          ),
        { timeout: 30_000 },
      )
      .toBe(true);

    const registered = await background.evaluate(() => {
      const pm = (globalThis as { getProtocolManager: () => { getSupportedProtocols(): string[] } })
        .getProtocolManager();
      return pm.getSupportedProtocols();
    });
    expect(registered).toContain("BARK");

    const mnemonic = process.env.BARK_TEST_MNEMONIC?.trim();
    const result: BarkProbeResult = await background.evaluate(
      async ([seed, arkServerUrl, esploraUrl]) => {
        const pm = (
          globalThis as {
            getProtocolManager: () => {
              connect(protocol: string, config: Record<string, unknown>): Promise<void>;
              getAdapter(protocol: string): {
                isConnected(): boolean;
                getReceiveAddress(): Promise<{ address: string }>;
                getConnectionInfo(): Promise<{ network?: string; nodeId?: string }>;
                getBtcBalance(): Promise<{ confirmed: number; total: number }>;
                refreshBalances(): Promise<void>;
                disconnect(): Promise<void>;
              };
            };
          }
        ).getProtocolManager();

        try {
          await pm.connect("BARK", {
            protocol: "BARK",
            mnemonic: seed,
            network: "signet",
            arkServerUrl,
            esploraUrl,
            dbName: "bark-e2e",
          });

          const adapter = pm.getAdapter("BARK");
          await adapter.refreshBalances();
          const [address, info, balance] = await Promise.all([
            adapter.getReceiveAddress(),
            adapter.getConnectionInfo(),
            adapter.getBtcBalance(),
          ]);
          const out = {
            connected: adapter.isConnected(),
            address: address.address,
            network: info.network,
            nodeId: info.nodeId,
            spendableSats: balance.confirmed,
            totalSats: balance.total,
          };
          await adapter.disconnect();
          return out;
        } catch (error) {
          return {
            connected: false,
            address: "",
            spendableSats: 0,
            totalSats: 0,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },
      [
        // A fresh seed still exercises the whole path; it just has no balance.
        mnemonic || generateMnemonic(wordlist, 128),
        SIGNET_ARK_SERVER,
        SIGNET_ESPLORA,
      ] as const,
    );

    expect(result.error, `bark connect failed in the service worker: ${result.error}`).toBeUndefined();
    expect(result.connected).toBe(true);
    // `tark1…` is the signet HRP Bark shares with Arkade. The payloads differ
    // (65 bytes vs 75) and each SDK rejects the other's, which is what the
    // adapters route on — see the engine's ark-address-disambiguation test.
    expect(result.address).toMatch(/^tark1[0-9a-z]+$/);
    expect(result.network).toBe("Signet");
    expect(result.nodeId).toMatch(/^[0-9a-f]{66}$/);

    if (mnemonic) {
      // No local database in a fresh profile: a balance here came back through
      // the server's seed-recovery mailbox.
      expect(result.totalSats).toBeGreaterThan(0);
    }
  });
});
