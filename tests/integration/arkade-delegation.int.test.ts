/**
 * End-to-end Arkade delegation integration test.
 *
 * Ported from scripts/check-arkade-delegation.mjs. This test:
 *  1. Creates a delegate-enabled wallet from a mnemonic.
 *  2. Verifies the delegator info endpoint is reachable.
 *  3. Delegates selected VTXOs with an explicit near-future delegate time.
 *  4. Polls the Ark indexer to confirm the original VTXOs get spent and fresh
 *     wallet VTXOs appear on the delegate address.
 *
 * Gated on `ARKADE_INTEGRATION=true`. See tests/integration/README.md.
 *
 * Env vars:
 *   ARKADE_INTEGRATION=true                  required — opts into this suite
 *   ARKADE_MNEMONIC=<BIP39 mnemonic>         mandatory on mainnet, optional on signet
 *   ARKADE_NETWORK=signet|mainnet            default: signet
 *   ARKADE_SERVER_URL=<url>                  default: network default
 *   ARKADE_DELEGATOR_URL=<url>               default: network default
 *   ARKADE_ESPLORA_URL=<url>                 default: SDK default
 *   ARKADE_DELEGATE_AFTER_MS=<ms>            default: 120_000
 *   ARKADE_POLL_INTERVAL_MS=<ms>             default: 15_000
 *   ARKADE_POLL_TIMEOUT_MS=<ms>              default: 720_000
 *   ARKADE_VTXO_OUTPOINTS=<txid:vout,...>    restrict to selected VTXOs
 */

import { afterAll, describe, expect, it } from "vitest";
import { hex } from "@scure/base";
import {
  ArkAddress,
  canSpendOffchain,
  EsploraProvider,
  InMemoryContractRepository,
  InMemoryWalletRepository,
  MnemonicIdentity,
  RestDelegateProvider,
  RestIndexerProvider,
  Wallet,
} from "@arkade-os/sdk";

import { sleep } from "./_helpers";

const ARKADE_SERVER_URLS = {
  signet: "https://mutinynet.arkade.sh",
  mainnet: "https://arkade.computer",
} as const;

const ARKADE_DELEGATOR_URLS = {
  signet: "https://delegator.mutinynet.arkade.sh",
  mainnet: "https://delegate.arkade.money",
} as const;

// Shared signet test mnemonic. NEVER acceptable on mainnet — the network guard
// below refuses to run without an explicit ARKADE_MNEMONIC when network=mainnet.
const SIGNET_TEST_MNEMONIC =
  "balance satisfy upon evoke ask crater response eternal art mimic post sorry";

const DEFAULT_NETWORK: keyof typeof ARKADE_SERVER_URLS = "signet";
const DEFAULT_DELEGATE_AFTER_MS = 2 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 15 * 1000;
const DEFAULT_POLL_TIMEOUT_MS = 12 * 60 * 1000;

const integrationEnabled = process.env.ARKADE_INTEGRATION === "true";

type Outpoint = { txid: string; vout: number };

function parseInteger(value: string | undefined, label: string, fallback: number): number {
  if (value == null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return parsed;
}

function parseOutpointList(raw: string | undefined): Outpoint[] | null {
  if (!raw) return null;

  const items = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (items.length === 0) return [];

  return items.map((item) => {
    const separator = item.lastIndexOf(":");
    if (separator <= 0 || separator === item.length - 1) {
      throw new Error(`Invalid outpoint format: ${item}`);
    }

    const txid = item.slice(0, separator);
    const voutRaw = item.slice(separator + 1);
    const vout = Number(voutRaw);

    if (!/^[0-9a-fA-F]{64}$/.test(txid) || !Number.isInteger(vout) || vout < 0) {
      throw new Error(`Invalid outpoint format: ${item}`);
    }

    return { txid: txid.toLowerCase(), vout };
  });
}

function outpointKey(outpoint: Outpoint): string {
  return `${outpoint.txid}:${outpoint.vout}`;
}

function formatOutpoint(outpoint: Outpoint): string {
  return `${outpoint.txid}:${outpoint.vout}`;
}

function formatDate(value: unknown): string {
  if (value == null) return "n/a";
  const date = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? "n/a" : date.toISOString();
}

function formatExpiryMs(value: number | undefined): string {
  return value ? new Date(value).toISOString() : "n/a";
}

function isSpendableLifecycleCandidate(vtxo: any): boolean {
  return canSpendOffchain(vtxo, { timestamp: new Date() });
}

function expiryMs(vtxo: any): number | undefined {
  return vtxo?.expiresAt instanceof Date ? vtxo.expiresAt.getTime() : undefined;
}

function isEffectivelySpent(vtxo: any): boolean {
  if (!vtxo) return false;
  if (vtxo.isSpent) return true;
  if (typeof vtxo.spentBy === "string" && vtxo.spentBy.trim() !== "") return true;
  return false;
}

function describeState(vtxo: any): string {
  if (!vtxo) return "missing";
  if (isEffectivelySpent(vtxo)) return "spent";
  if (vtxo.isSwept) return "swept";
  return vtxo.isPreconfirmed ? "preconfirmed" : "settled";
}

function collectUniqueByOutpoint<T extends Outpoint>(vtxos: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const vtxo of vtxos) {
    const key = outpointKey(vtxo);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(vtxo);
  }
  return result;
}

async function createWallet(opts: {
  mnemonic: string;
  network: "signet" | "mainnet";
  arkServerUrl: string;
  esploraUrl: string;
  delegatorUrl: string;
}) {
  const identity = MnemonicIdentity.fromMnemonic(opts.mnemonic, {
    isMainnet: opts.network === "mainnet",
  });

  return Wallet.create({
    identity,
    service: { operatorUrl: opts.arkServerUrl },
    ...(opts.esploraUrl ? { onchainProvider: new EsploraProvider(opts.esploraUrl) } : {}),
    storage: {
      walletRepository: new InMemoryWalletRepository(),
      contractRepository: new InMemoryContractRepository(),
    },
    settlementConfig: false,
    ...(opts.delegatorUrl
      ? { delegateProvider: new RestDelegateProvider(opts.delegatorUrl) }
      : {}),
  });
}

// `describe.skipIf` short-circuits the whole suite when the integration flag
// isn't set — running `pnpm test:integration` locally without env setup is a
// no-op instead of a network failure. Env parsing lives inside the test body so
// a skipped suite never trips validation errors during collection.
describe.skipIf(!integrationEnabled)("arkade delegation (integration)", () => {
  // Wallets are created in the test body so creation errors become test
  // failures, not collection errors. Disposed in afterAll regardless of outcome.
  let plainWallet: Awaited<ReturnType<typeof createWallet>> | undefined;
  let delegatedWallet: Awaited<ReturnType<typeof createWallet>> | undefined;

  afterAll(async () => {
    await Promise.allSettled([plainWallet?.dispose(), delegatedWallet?.dispose()]);
  });

  it("delegates VTXOs and the indexer reports them spent with fresh replacements", async () => {
    const network = (process.env.ARKADE_NETWORK as "signet" | "mainnet") || DEFAULT_NETWORK;
    if (network !== "signet" && network !== "mainnet") {
      throw new Error(`Unsupported ARKADE_NETWORK: ${network}`);
    }

    // Mainnet safety: the shared signet mnemonic must never be used on mainnet.
    const explicitMnemonic = process.env.ARKADE_MNEMONIC;
    if (network === "mainnet" && (!explicitMnemonic || explicitMnemonic.trim() === "")) {
      throw new Error(
        "ARKADE_MNEMONIC is required when ARKADE_NETWORK=mainnet. The signet test " +
          "mnemonic must never be used on mainnet; set ARKADE_MNEMONIC explicitly.",
      );
    }

    const mnemonic = (explicitMnemonic && explicitMnemonic.trim()) || SIGNET_TEST_MNEMONIC;
    const arkServerUrl = process.env.ARKADE_SERVER_URL || ARKADE_SERVER_URLS[network];
    const delegatorUrl = process.env.ARKADE_DELEGATOR_URL || ARKADE_DELEGATOR_URLS[network];
    const esploraUrl = process.env.ARKADE_ESPLORA_URL || "";
    const delegateAfterMs = parseInteger(
      process.env.ARKADE_DELEGATE_AFTER_MS,
      "ARKADE_DELEGATE_AFTER_MS",
      DEFAULT_DELEGATE_AFTER_MS,
    );
    const pollIntervalMs = parseInteger(
      process.env.ARKADE_POLL_INTERVAL_MS,
      "ARKADE_POLL_INTERVAL_MS",
      DEFAULT_POLL_INTERVAL_MS,
    );
    const pollTimeoutMs = parseInteger(
      process.env.ARKADE_POLL_TIMEOUT_MS,
      "ARKADE_POLL_TIMEOUT_MS",
      DEFAULT_POLL_TIMEOUT_MS,
    );
    const requestedOutpoints = parseOutpointList(process.env.ARKADE_VTXO_OUTPOINTS);

    if (pollTimeoutMs <= delegateAfterMs) {
      throw new Error(
        `ARKADE_POLL_TIMEOUT_MS (${pollTimeoutMs}) must be greater than ARKADE_DELEGATE_AFTER_MS (${delegateAfterMs})`,
      );
    }

    plainWallet = await createWallet({
      mnemonic,
      network,
      arkServerUrl,
      esploraUrl,
      delegatorUrl: "",
    });
    delegatedWallet = await createWallet({
      mnemonic,
      network,
      arkServerUrl,
      esploraUrl,
      delegatorUrl,
    });

    const plainAddress = await plainWallet.getAddress();
    const delegatedAddress = await delegatedWallet.getAddress();
    const plainScriptHex = hex.encode(ArkAddress.decode(plainAddress).pkScript);
    const delegatedScriptHex = hex.encode(ArkAddress.decode(delegatedAddress).pkScript);

    const delegatorManager = await delegatedWallet.getDelegateManager();
    expect(delegatorManager, "delegator manager should be configured").toBeDefined();

    let delegatorInfo;
    try {
      delegatorInfo = await delegatorManager!.getDelegateInfo();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        message.includes("Not Found") ||
        message.includes('"code":5') ||
        message.includes("/v1/delegator/info")
      ) {
        throw new Error(
          `Delegator endpoint not found at ${delegatorUrl}. Pass the exact ` +
            `delegator base URL configured in KaleidoSwap's Arkade settings; the Ark ` +
            `server URL (${arkServerUrl}) is not enough on its own.`,
        );
      }
      throw error;
    }

    const baselinePlainVtxos = collectUniqueByOutpoint(
      await plainWallet.getVtxos({ withRecoverable: true }),
    );
    const baselineDelegatedVtxos = collectUniqueByOutpoint(
      await delegatedWallet.getVtxos({ withRecoverable: true }),
    );
    const delegateScriptSpendable = baselineDelegatedVtxos.filter(
      (vtxo: any) => vtxo.script === delegatedScriptHex && isSpendableLifecycleCandidate(vtxo),
    );
    const legacyScriptSpendable = baselinePlainVtxos.filter(
      (vtxo: any) => vtxo.script === plainScriptHex && isSpendableLifecycleCandidate(vtxo),
    );

    console.log("[config]");
    console.log(`  network:           ${network}`);
    console.log(`  ark server:        ${arkServerUrl}`);
    console.log(`  delegator:         ${delegatorUrl}`);
    console.log(`  mnemonic source:   ${explicitMnemonic ? "explicit" : "default signet test"}`);
    console.log(`  plain address:     ${plainAddress}`);
    console.log(`  delegated address: ${delegatedAddress}`);
    console.log("[delegator]");
    console.log(`  pubkey:            ${delegatorInfo.pubkey}`);
    console.log(`  fee sats:          ${delegatorInfo.fee}`);
    console.log(`  fee address:       ${delegatorInfo.delegateAddress}`);
    console.log("[wallet]");
    console.log(`  delegatable current-script:   ${delegateScriptSpendable.length}`);
    console.log(`  legacy non-delegate-script:   ${legacyScriptSpendable.length}`);

    if (legacyScriptSpendable.length > 0) {
      console.warn(
        "  warning: some spendable VTXOs are on the old non-delegate address/script " +
          "and cannot be delegated by this flow. Only VTXOs on the delegate-enabled " +
          "address will be tested.",
      );
    }

    let selectedVtxos = delegateScriptSpendable;

    if (requestedOutpoints) {
      const requestedSet = new Set(requestedOutpoints.map(outpointKey));
      selectedVtxos = delegateScriptSpendable.filter((vtxo: any) =>
        requestedSet.has(outpointKey(vtxo)),
      );

      const selectedSet = new Set(selectedVtxos.map(outpointKey));
      const missing = requestedOutpoints.map(outpointKey).filter((key) => !selectedSet.has(key));

      expect(
        missing.length,
        `requested outpoints not on the delegate-enabled address: ${missing.join(", ")}`,
      ).toBe(0);
    }

    expect(
      selectedVtxos.length,
      "No spendable VTXOs on the delegate-enabled address — fund the delegated Ark address first.",
    ).toBeGreaterThan(0);

    const earliestExpiryMs = selectedVtxos.reduce(
      (min: number, vtxo: any) =>
        Math.min(min, expiryMs(vtxo) ?? Number.MAX_SAFE_INTEGER),
      Number.MAX_SAFE_INTEGER,
    );
    const delegateAt = new Date(Date.now() + delegateAfterMs);

    console.log("[selection]");
    console.log(`  selected VTXOs:    ${selectedVtxos.length}`);
    console.log(`  delegate at:       ${delegateAt.toISOString()}`);
    console.log(
      `  earliest expiry:   ${
        earliestExpiryMs === Number.MAX_SAFE_INTEGER ? "n/a" : formatExpiryMs(earliestExpiryMs)
      }`,
    );

    if (earliestExpiryMs !== Number.MAX_SAFE_INTEGER && delegateAt.getTime() >= earliestExpiryMs) {
      throw new Error(
        "delegate-at is on or after the earliest selected VTXO expiry; choose a shorter ARKADE_DELEGATE_AFTER_MS.",
      );
    }

    const baselineDelegateOutpoints = new Set(
      baselineDelegatedVtxos
        .filter((vtxo: any) => vtxo.script === delegatedScriptHex)
        .map(outpointKey),
    );

    console.log("[submit]");
    const result = await delegatorManager!.delegate(
      selectedVtxos.map((vtxo) => ({ ...vtxo, contractScript: vtxo.script })),
      delegatedAddress,
      delegateAt,
    );
    console.log(`  accepted:          ${result.delegated.length}`);
    console.log(`  failed:            ${result.failed.length}`);

    if (result.failed.length > 0) {
      for (const failure of result.failed) {
        const failedKeys = failure.outpoints.map(formatOutpoint).join(", ");
        const reason =
          failure.error instanceof Error
            ? failure.error.message
            : String(failure.error ?? "unknown");
        console.warn(`  failed batch: ${failedKeys}`);
        console.warn(`  reason:       ${reason}`);
      }
    }

    expect(result.delegated.length, "delegator accepted zero VTXOs").toBeGreaterThan(0);

    const attemptedOutpoints: Outpoint[] = result.delegated.map((o: Outpoint) => ({
      txid: o.txid,
      vout: o.vout,
    }));
    const attemptedKeyList = attemptedOutpoints.map(formatOutpoint);
    const indexer = new RestIndexerProvider(arkServerUrl);

    const startedAt = Date.now();
    let lastObservedOriginals: any[] = [];
    let lastObservedWalletVtxos: any[] = baselineDelegatedVtxos;
    let observedReplacement = false;

    console.log("[poll]");
    while (Date.now() - startedAt <= pollTimeoutMs) {
      const elapsedMs = Date.now() - startedAt;

      const originalsResponse = await indexer.getVtxos({ outpoints: attemptedOutpoints });
      const currentWalletVtxos = collectUniqueByOutpoint(
        await delegatedWallet.getVtxos({ withRecoverable: true }),
      );
      const currentDelegateVtxos = currentWalletVtxos.filter(
        (vtxo: any) => vtxo.script === delegatedScriptHex,
      );
      const newDelegateOutpoints = currentDelegateVtxos.filter(
        (vtxo: any) => !baselineDelegateOutpoints.has(outpointKey(vtxo)),
      );
      const spentOriginals = originalsResponse.vtxos.filter(isEffectivelySpent);

      lastObservedOriginals = originalsResponse.vtxos;
      lastObservedWalletVtxos = currentWalletVtxos;

      console.log(
        `  ${new Date().toISOString()} elapsed=${Math.floor(elapsedMs / 1000)}s ` +
          `spent=${spentOriginals.length}/${attemptedOutpoints.length} ` +
          `new_delegate_vtxos=${newDelegateOutpoints.length}`,
      );

      if (spentOriginals.length === attemptedOutpoints.length && newDelegateOutpoints.length > 0) {
        observedReplacement = true;
        console.log("[result] PASS: originals spent + replacements appeared on delegate address.");
        for (const key of attemptedKeyList) console.log(`  delegated: ${key}`);
        for (const vtxo of newDelegateOutpoints) {
          console.log(
            `  replacement: ${formatOutpoint(vtxo)} ` +
              `state=${describeState(vtxo)} ` +
              `createdAt=${formatDate(vtxo.createdAt)} ` +
              `expiry=${formatExpiryMs(expiryMs(vtxo))}`,
          );
        }
        break;
      }

      await sleep(pollIntervalMs);
    }

    if (!observedReplacement) {
      const originalMap = new Map<string, any>(
        lastObservedOriginals.map((vtxo: any) => [outpointKey(vtxo), vtxo]),
      );
      console.warn("[result] UNRESOLVED — poll window expired without observing renewal:");
      for (const key of attemptedKeyList) {
        const vtxo = originalMap.get(key);
        console.warn(
          `  ${key} state=${describeState(vtxo)} ` +
            `spentBy=${vtxo?.spentBy || "n/a"} ` +
            `settledBy=${vtxo?.settledBy || "n/a"} ` +
            `expiry=${formatExpiryMs(expiryMs(vtxo))}`,
        );
      }

      const finalDelegateVtxos = lastObservedWalletVtxos.filter(
        (vtxo: any) => vtxo.script === delegatedScriptHex,
      );
      const finalNewDelegateVtxos = finalDelegateVtxos.filter(
        (vtxo: any) => !baselineDelegateOutpoints.has(outpointKey(vtxo)),
      );
      if (finalNewDelegateVtxos.length > 0) {
        console.warn("  new delegate-address VTXOs seen during polling:");
        for (const vtxo of finalNewDelegateVtxos) {
          console.warn(
            `  ${formatOutpoint(vtxo)} state=${describeState(vtxo)} ` +
              `createdAt=${formatDate(vtxo.createdAt)} ` +
              `expiry=${formatExpiryMs(expiryMs(vtxo))}`,
          );
        }
      }
    }

    expect(
      observedReplacement,
      "delegator accepted the request but the indexer did not confirm renewal within the polling window",
    ).toBe(true);
  });
});
