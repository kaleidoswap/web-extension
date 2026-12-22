/**
 * Faucet helper — SDK-side wallet-engine wrappers for integration-e2e specs.
 *
 * The "faucet" is a persistent, pre-funded wallet (one per protocol, mnemonic
 * from env) that funds fresh, single-use Alice/Bob mnemonics for each test
 * run, driven directly via the `@kaleidoswap/wallet-engine` adapters — it is
 * test infrastructure, not a UI actor, so it never goes through the extension
 * popup. Mirrors wallet-engine's own `test/integration/helpers.ts` /
 * `config.ts` (same adapter classes, same default endpoints).
 */

import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
  RgbLibWasmAdapter,
  LiquidWdkAdapter,
  registerWdkModule,
  hasWdkModule,
} from "@kaleidoswap/wallet-engine/adapters/wdk";
import * as rgbWasm from "@utexo/rgb-lib-wasm";
import { inferRgbRecipientType } from "../../../src/lib/transfers/rgb-recipient";
import { raiseRgbIndexerTimeout } from "../../../src/protocols/rgb-l1/indexer-timeout";

const WDK_MODULE_NAME = "@utexo/rgb-lib-wasm";

/**
 * Instantiate rgb-lib-wasm from its packaged bytes (no fetch/bundler needed —
 * same approach as tests/unit/rgb-l1-wasm.spike.test.ts) and register it with
 * the engine's module loader, mirroring src/protocols/rgb-l1/wasm-loader.ts
 * (the extension's own host-loader for this exact adapter). Runs once per
 * process; `fake-indexeddb/auto` above polyfills the IndexedDB rgb-lib-wasm
 * persists to (browser-only otherwise — this is why the faucet uses the wasm
 * adapter instead of the native `RgbLibWdkAdapter` wallet-engine's own
 * integration tests use, avoiding a native/C-toolchain devDependency here).
 */
let rgbWasmReady: Promise<void> | null = null;
function ensureRgbWasm(): Promise<void> {
  if (!rgbWasmReady) {
    rgbWasmReady = (async () => {
      raiseRgbIndexerTimeout();
      const wasmPath = fileURLToPath(
        new URL(
          "../../../node_modules/@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings_bg.wasm",
          import.meta.url,
        ),
      );
      const bytes = readFileSync(wasmPath);
      await rgbWasm.default({ module_or_path: bytes });
      try {
        rgbWasm.init?.();
      } catch {
        /* already initialized */
      }
      if (!hasWdkModule(WDK_MODULE_NAME)) {
        registerWdkModule(WDK_MODULE_NAME, () => rgbWasm);
      }
    })().catch((err) => {
      rgbWasmReady = null;
      throw err;
    });
  }
  return rgbWasmReady;
}

export const RGB_L1_DEFAULTS = {
  network: process.env.RGB_L1_NETWORK || "mutinynet",
  // The indexer the extension itself uses on Mutinynet; the public mutinynet.com
  // answers a full scan with 429.
  indexerUrl: process.env.RGB_L1_INDEXER_URL || "https://esplora.mutinynet.kaleidoswap.com",
  transportEndpoint:
    process.env.RGB_L1_TRANSPORT_ENDPOINT || "rpcs://proxy.kaleidoswap.com/0.4/json-rpc",
};

export const LIQUID_DEFAULTS = {
  network: process.env.LIQUID_NETWORK || "testnet",
  esploraUrl:
    process.env.LIQUID_ESPLORA_URL || "https://waterfalls.liquidwebwallet.org/liquidtestnet/api",
  waterfalls: process.env.LIQUID_WATERFALLS !== "0",
  // Plain Esplora fallback (no waterfalls quick-sync) — same default as
  // src/lib/config.ts's getDefaultLiquidEsplora, used when the waterfalls
  // server is unreachable (single third-party host, observed down from both
  // this sandbox and at least one CI runner network).
  fallbackEsploraUrl:
    process.env.LIQUID_FALLBACK_ESPLORA_URL || "https://blockstream.info/liquidtestnet/api",
};

const LIQUID_WATERFALLS_CONNECT_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs),
    ),
  ]);
}

/** Fresh 12-word BIP39 mnemonic — same call the extension's own onboarding uses. */
export function generateFreshMnemonic(): string {
  return generateMnemonic(wordlist, 128);
}

function rgbDataDir(name: string): string {
  return `${process.env.TMPDIR || "/tmp"}/rate-extension-it/rgb/${name}`;
}

/** Connect the RGB-L1 adapter, on Mutinynet (a custom signet), for a given mnemonic. */
export async function connectRgbL1(
  mnemonic: string,
  name: string,
  { evmChains }: { evmChains?: Record<string, unknown> } = {},
): Promise<RgbLibWasmAdapter> {
  await ensureRgbWasm();
  const adapter = new RgbLibWasmAdapter();
  await adapter.connect({
    protocol: "RGB_L1",
    network: RGB_L1_DEFAULTS.network,
    mnemonic,
    dataDir: rgbDataDir(name),
    indexerUrl: RGB_L1_DEFAULTS.indexerUrl,
    transportEndpoints: [RGB_L1_DEFAULTS.transportEndpoint],
    evmChains,
  } as any);
  return adapter;
}

// ---------------------------------------------------------------------------
// RGB colored-asset helpers (NIA) — used by rgb-l1-asset-transfer.spec.ts
// ---------------------------------------------------------------------------

/**
 * Parse an RGB invoice string (the popup's generated `rgb:...`) into the
 * fields `sendAsset` needs: the blinded/witness recipient id, the invoice's
 * transport endpoints, and the asset id if one is pinned.
 */
export function decodeRgbInvoice(invoice: string): {
  recipientId: string;
  transportEndpoints: string[];
  assetId: string | null;
  recipientType: string | null;
} {
  const parsed = new (rgbWasm as any).Invoice(invoice);
  try {
    const data = parsed.invoiceData() as Record<string, unknown>;
    const recipientId = (data.recipientId ?? data.recipient_id) as string;
    const transportEndpoints = (data.transportEndpoints ??
      data.transport_endpoints ??
      []) as string[];
    const assetId = (data.assetId ?? data.asset_id ?? null) as string | null;
    const recipientType =
      inferRgbRecipientType(recipientId, data.recipientType ?? data.recipient_type) ?? null;
    if (!recipientId) {
      throw new Error(`RGB invoice decoded without a recipient id: ${JSON.stringify(data)}`);
    }
    return { recipientId, transportEndpoints, assetId, recipientType };
  } finally {
    parsed.free?.();
  }
}

/** True when the wallet has at least one colorable UTXO with no RGB allocations on it. */
async function hasFreeColorableUtxo(adapter: RgbLibWasmAdapter): Promise<boolean> {
  const { unspents } = await adapter.listRgbUnspents();
  return unspents.some((u) => u.utxo.colorable && u.rgb_allocations.length === 0);
}

/**
 * Make sure the faucet holds a spendable NIA asset with at least `minUnits`
 * available, issuing a fresh one when it doesn't. Issuance is free off-chain
 * state pinned to a colorable UTXO — only the UTXO-creation tx (when needed)
 * costs sats.
 *
 * In practice this issues a fresh asset on EVERY run, local or CI: rgb-lib's
 * stash lives in IndexedDB, which `fake-indexeddb/auto` (imported at the top
 * of this file) provides in memory only, so it dies with the process. The
 * `dataDir` passed to connect does not persist it. The reuse branch below
 * therefore only fires within a single process — keep it anyway, it is what
 * makes a same-process second call cheap.
 */
export async function ensureRgbAsset(
  adapter: RgbLibWasmAdapter,
  { minUnits = 100, issueUnits = 1_000 } = {},
): Promise<{ assetId: string; ticker: string }> {
  await adapter.refreshBalances();
  const assets = await adapter.listAssets();
  for (const asset of assets as Array<Record<string, any>>) {
    const assetId = (asset.assetId ?? asset.asset_id ?? asset.id) as string | undefined;
    if (!assetId) continue;
    const balance = await adapter.getAssetBalance(assetId).catch(() => null);
    const spendable = Number((balance as any)?.spendable ?? 0);
    if (spendable >= minUnits) {
      console.log(`[faucet] reusing RGB asset ${assetId} (spendable ${spendable})`);
      return { assetId, ticker: String(asset.ticker ?? "") };
    }
  }

  // Issuing pins the supply to a free colorable UTXO — create some if none.
  if (!(await hasFreeColorableUtxo(adapter))) {
    console.log("[faucet] no free colorable UTXO — creating before issuance");
    await adapter.createRgbUtxos({ num: 3, size: 3_000 });
  }
  const ticker = `E2E${Date.now().toString(36).toUpperCase().slice(-4)}`;
  // The adapter doesn't expose issuance (it's test/QA-only surface); go
  // through its underlying rgb-lib account, exactly like the extension's own
  // qaIssueAssetNia hook (src/protocols/rgb-l1/wasm-loader.ts) and
  // scripts/rgb-l1-funded-harness.mjs do.
  const account = (adapter as any).account;
  const issued = await account.issueAssetNia(ticker, "Kaleido e2e asset", 0, [issueUnits]);
  await (adapter as any).flushState?.();
  const assetId = (issued?.assetId ?? issued?.asset_id) as string;
  if (!assetId) throw new Error(`issueAssetNia returned no asset id: ${JSON.stringify(issued)}`);
  console.log(`[faucet] issued RGB asset ${ticker} → ${assetId}`);
  return { assetId, ticker };
}

/** Send `amount` units of `assetId` to an RGB invoice generated by the popup. */
export async function sendRgbAssetToInvoice(
  adapter: RgbLibWasmAdapter,
  {
    assetId,
    invoice,
    amount,
    witness,
  }: { assetId: string; invoice: string; amount: number; witness?: boolean },
): Promise<void> {
  const decoded = decodeRgbInvoice(invoice);
  if (decoded.assetId && decoded.assetId !== assetId) {
    throw new Error(`invoice pins asset ${decoded.assetId}, but the faucet is sending ${assetId}`);
  }
  // A witness invoice asks the SENDER to create the recipient output; rgb-lib
  // then rejects the send with "missing witness data for a witness recipient"
  // unless we pass witnessData. The invoice's decoded `recipientType` isn't a
  // reliable discriminator across rgb-lib-wasm versions (serde casing/shape
  // varies, and it can be absent), so the caller — which knows how the popup
  // generated the invoice (e.g. `witness = !createColorableUtxosDriven`, since
  // a blinded receive on a fresh wallet always prompts the colorable-UTXO
  // modal) — passes it explicitly. Fall back to a case-insensitive decode.
  const isWitness = witness ?? /witness/i.test(String(decoded.recipientType ?? ""));
  // Proxy protocol 1.0 takes the recipient's key and expiry from the invoice.
  await adapter.sendAsset({
    token: assetId,
    recipient: decoded.recipientId,
    invoice,
    amount,
    transportEndpoints: decoded.transportEndpoints,
    // Match the extension's real Withdraw planner: dust-safe 1,200 sat output.
    witnessData: isWitness ? { amountSat: 1_200 } : undefined,
  });
}

/** Poll an asset-balance getter until spendable ≥ min (RGB settles need a confirmation). */
export async function waitForAssetBalance(
  adapter: RgbLibWasmAdapter,
  assetId: string,
  minSpendable: number,
  { timeoutMs = 480_000, intervalMs = 10_000 } = {},
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let last = 0;
  while (Date.now() < deadline) {
    await adapter.refreshBalances().catch(() => undefined);
    const balance = await adapter.getAssetBalance(assetId).catch(() => null);
    last = Number((balance as any)?.spendable ?? 0);
    if (last >= minSpendable) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Timed out waiting for asset ${assetId} spendable >= ${minSpendable} (last: ${last})`,
  );
}

/**
 * lwk's async sleep (used between Esplora retries) calls `web_sys::window()`,
 * resolved via an `instanceof Window` check — absent in plain Node (no DOM at
 * all), so the check throws ("Cannot access browser window for async
 * sleep"), intermittently, whenever lwk happens to hit that retry path.
 * Mirrors src/protocols/liquid/wasm-loader.ts's identical shim for the
 * extension's own service worker (which has the same problem — no `Window`
 * class either). Aliasing `Window` to the current global scope's own
 * constructor makes the instanceof check pass; the runtime doesn't otherwise
 * care what the name resolves to.
 *
 * Scoped, not left set: this Node process also drives Playwright/Chromium
 * over CDP for the *rest* of the test. Leaving `globalThis.Window` polluted
 * after this call returns was confirmed (locally) to break the extension
 * popup's own bootstrap — it silently never renders past a blank page, with
 * no error, no matter how long the test waits. So the shim is applied only
 * for the duration of each lwk-touching call and removed immediately after,
 * via `withWindowShim`/`wrapWithWindowShim` below.
 */
async function withWindowShim<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as Record<string, unknown>;
  const had = "Window" in g;
  const prev = g.Window;
  g.Window = (globalThis as { constructor: unknown }).constructor;
  try {
    return await fn();
  } finally {
    if (had) g.Window = prev;
    else delete g.Window;
  }
}

/**
 * Wrap every method of a Liquid adapter so the Window shim is applied only for
 * that call's duration — and retry once on a transient Esplora scan timeout.
 * The SDK aborts a full scan after a 30s watchdog, and public Blockstream
 * latency from CI/sandbox networks sits at ~12-17s per scan, so a momentarily
 * slow scan trips the watchdog on whichever adapter call happened to trigger
 * it (connect, getBtcBalance, refreshBalances, sendBtcOnchain, ...). One
 * retry doubles the window without masking a genuinely dead endpoint.
 */
function wrapWithWindowShim(adapter: LiquidWdkAdapter): LiquidWdkAdapter {
  return new Proxy(adapter, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        try {
          return await withWindowShim(() => value.apply(target, args));
        } catch (err) {
          if (!/fullScan timed out/i.test((err as Error)?.message ?? "")) throw err;
          console.warn(
            `[faucet] Liquid ${String(prop)}() hit a transient scan timeout; retrying once`,
          );
          return withWindowShim(() => value.apply(target, args));
        }
      };
    },
  });
}

/**
 * Connect the Liquid (testnet) adapter for a given mnemonic. Mirrors the
 * extension's own waterfalls→plain-Esplora fallback (src/background/accounts.ts):
 * the waterfalls quick-sync server is a single third-party host and has been
 * observed unreachable from both this sandbox and at least one CI runner
 * network — race it against a timeout and fall back rather than fail the
 * whole suite on that host's availability.
 */
export async function connectLiquid(mnemonic: string): Promise<LiquidWdkAdapter> {
  const adapter = wrapWithWindowShim(new LiquidWdkAdapter());
  const connect = (esploraUrl: string, waterfalls: boolean) =>
    adapter.connect({
      protocol: "LIQUID",
      network: LIQUID_DEFAULTS.network,
      mnemonic,
      esploraUrl,
      waterfalls,
    } as any);

  if (LIQUID_DEFAULTS.waterfalls) {
    try {
      await withTimeout(
        connect(LIQUID_DEFAULTS.esploraUrl, true),
        LIQUID_WATERFALLS_CONNECT_TIMEOUT_MS,
        "Liquid waterfalls connect",
      );
      return adapter;
    } catch (err) {
      console.warn(
        `[faucet] Liquid waterfalls connect failed (${(err as Error).message}), ` +
          `falling back to plain Esplora sync at ${LIQUID_DEFAULTS.fallbackEsploraUrl}`,
      );
    }
  }

  // Retry the plain-Esplora connect once: the SDK aborts a full scan after a
  // 30s watchdog, and public Blockstream latency from CI/sandbox networks
  // sits at ~12-17s per scan — a transiently slow scan trips the watchdog and
  // would otherwise kill the whole suite before any UI even opened.
  try {
    await connect(LIQUID_DEFAULTS.fallbackEsploraUrl, false);
  } catch (err) {
    console.warn(
      `[faucet] Liquid plain-Esplora connect failed (${(err as Error).message}); retrying once`,
    );
    await connect(LIQUID_DEFAULTS.fallbackEsploraUrl, false);
  }
  return adapter;
}

/** Best-effort disconnect; never throws (safe in afterAll/finally blocks). */
export async function safeDisconnect(adapter: { disconnect?: () => Promise<void> } | undefined) {
  try {
    await adapter?.disconnect?.();
  } catch {
    /* teardown must not fail the suite */
  }
}

/**
 * Send a throwaway RGB-L1 wallet's spendable BTC back to the faucet. Best-effort
 * and safe in `finally`: a run that stops halfway would otherwise strand what
 * the faucet funded it with. Colored outputs stay where they are.
 */
export async function returnLeftoverBtc(
  mnemonic: string | undefined,
  name: string,
  faucet: RgbLibWasmAdapter | undefined,
): Promise<void> {
  if (!mnemonic || !faucet) return;
  let wallet: RgbLibWasmAdapter | undefined;
  try {
    wallet = await connectRgbL1(mnemonic, `${name}-return`);
    await wallet.refreshBalances();
    const spendable = (await wallet.getBtcBalance()).total;
    // Keep a margin for the fee of the return itself.
    if (spendable <= 3_000) return;
    const { address } = await faucet.getReceiveAddress();
    await wallet.sendBtcOnchain({ address, amount: spendable - 1_500 });
    console.log(`[faucet] returned ${spendable - 1_500} sats from ${name}`);
  } catch (err) {
    console.log(`[faucet] could not return ${name}'s BTC: ${String(err).slice(0, 200)}`);
  } finally {
    await safeDisconnect(wallet);
  }
}

/**
 * Wait until the wallet has nothing unconfirmed, vanilla or colored. A run
 * that starts while an earlier attempt's transaction is still in the mempool
 * builds its rgb-lib state from a half-spent UTXO set, and its first RGB send
 * then fails with "UTXO not found in the internal database".
 */
type BtcBucket = { settled: number; future: number };

export async function waitForRgbWalletSettled(
  adapter: RgbLibWasmAdapter,
  { timeoutMs = 300_000, intervalMs = 10_000 } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let pending = "";
  while (Date.now() < deadline) {
    await adapter.refreshBalances().catch(() => undefined);
    const { vanilla, colored } = await (
      adapter as unknown as {
        detailedBtcBalance(): Promise<Record<"vanilla" | "colored", BtcBucket>>;
      }
    ).detailedBtcBalance();
    if (vanilla.future === vanilla.settled && colored.future === colored.settled) return;
    pending = `vanilla ${vanilla.settled}->${vanilla.future}, colored ${colored.settled}->${colored.future}`;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Wallet still has unconfirmed transactions after ${timeoutMs} ms (${pending})`);
}

/** Send on-chain BTC (RGB-L1: vanilla sats; Liquid: L-BTC) from any connected adapter. */
export async function fundAddress(
  adapter: RgbLibWasmAdapter | LiquidWdkAdapter,
  address: string,
  amountSats: number,
): Promise<void> {
  await adapter.sendBtcOnchain({ address, amount: amountSats });
}

/** Poll a balance-returning fn until it reports >= minSats, or time out. */
export async function waitForBalance(
  getTotalSats: () => Promise<number>,
  minSats: number,
  { timeoutMs = 240_000, intervalMs = 5_000 } = {},
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let last = 0;
  while (Date.now() < deadline) {
    last = await getTotalSats();
    if (last >= minSats) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for balance >= ${minSats} sats (last seen: ${last})`);
}

// ---------------------------------------------------------------------------
// RGB BFA helpers — used by rgb-l1-bfa-transfer.spec.ts
// ---------------------------------------------------------------------------

/**
 * The EVM side of the BFA suite: a local anvil whose bridge is a stub that
 * reports every lock as included in block 1. It checks our wiring of mints and
 * EVM chains, not the bridge's lock matching (rgb-lib-wasm's own tests do).
 */
export const RGB_L1_EVM = {
  rpcUrl: process.env.RGB_L1_EVM_RPC_URL || "http://127.0.0.1:8545",
  chainId: Number(process.env.RGB_L1_EVM_CHAIN_ID || 31337),
  bridge: process.env.RGB_L1_EVM_BRIDGE || "0x000000000000000000000000000000000000b1fa",
};

/** The `evmChains` connect option (and VITE_RGB_L1_EVM_CHAINS entry) for RGB_L1_EVM. */
export function rgbL1EvmChains(): Record<string, unknown> {
  return {
    [String(RGB_L1_EVM.chainId)]: {
      rpcUrl: RGB_L1_EVM.rpcUrl,
      minMintLockBlocks: 2,
      maxMintLockBlocks: 1_000,
    },
  };
}

async function evmRpc(method: string, params: unknown[]): Promise<any> {
  const res = await fetch(RGB_L1_EVM.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await res.json()) as { result?: unknown; error?: unknown };
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error)}`);
  return body.result;
}

/** Put the stub bridge on anvil and finalize a block past the lock it reports. */
export async function prepareEvmBridge(): Promise<void> {
  const chainId = Number(await evmRpc("eth_chainId", []));
  if (chainId !== RGB_L1_EVM.chainId) {
    throw new Error(`EVM RPC is on chain ${chainId}, expected ${RGB_L1_EVM.chainId}`);
  }
  // PUSH1 2, PUSH1 0, MSTORE, PUSH1 32, PUSH1 0, RETURN: getFundsInBlock = block 1 (+1)
  await evmRpc("anvil_setCode", [RGB_L1_EVM.bridge, "0x600260005260206000f3"]);
  await finalizeEvm();
}

/** Mine past anvil's finality depth so the latest blocks are finalized. */
export async function finalizeEvm(): Promise<void> {
  await evmRpc("anvil_mine", ["0x50"]);
}

async function evmBlockNumber(): Promise<number> {
  return Number(await evmRpc("eth_blockNumber", []));
}

function mintRights(unspents: any[], assetId: string): number {
  return unspents
    .flatMap((u) => u?.rgbAllocations ?? u?.rgb_allocations ?? [])
    .filter(
      (a: any) =>
        (a?.assetId ?? a?.asset_id) === assetId &&
        JSON.stringify(a?.assignment ?? "").includes("MintRight"),
    ).length;
}

/**
 * Reuse a BFA of the stub bridge the faucet can still mint (a mint never
 * spends the last mint right), or issue one with three mint rights.
 */
export async function ensureBfaAsset(
  adapter: RgbLibWasmAdapter,
): Promise<{ assetId: string; ticker: string }> {
  const account = (adapter as any).account;
  await adapter.refreshBalances();
  const listed = await account.listAssets([]);
  const unspents = await account.listUnspents(false);
  for (const a of listed?.bfa ?? []) {
    const assetId = (a?.assetId ?? a?.asset_id) as string;
    if (mintRights(unspents, assetId) >= 2) {
      console.log(`[faucet] reusing BFA ${assetId}`);
      return { assetId, ticker: String(a.ticker ?? "") };
    }
  }
  if (!(await hasFreeColorableUtxo(adapter))) {
    console.log("[faucet] no free colorable UTXO — creating before BFA issuance");
    await adapter.createRgbUtxos({ num: 3, size: 3_000 });
  }
  const ticker = `B${Date.now().toString(36).toUpperCase().slice(-4)}`;
  const issued = await account.issueAssetBfa(
    ticker,
    "Kaleido e2e bridged asset",
    0,
    3,
    BigInt(RGB_L1_EVM.chainId),
    RGB_L1_EVM.bridge,
    null,
    false,
    null,
  );
  await (adapter as any).flushState?.();
  const assetId = (issued?.assetId ?? issued?.asset_id) as string;
  if (!assetId) throw new Error(`issueAssetBfa returned no asset id: ${JSON.stringify(issued)}`);
  console.log(`[faucet] issued BFA ${ticker} → ${assetId}`);
  return { assetId, ticker };
}

/**
 * Make the EVM stub (tools/evm-stub.mjs; anvil has no such call) report every
 * mint lock as recorded or not yet made.
 */
export async function setEvmLocksRecorded(recorded: boolean): Promise<void> {
  await evmRpc("stub_setLocksRecorded", [recorded]);
}

/**
 * Mint `amount` units of the faucet's BFA straight to an RGB invoice of the
 * popup. `beforeEnd` runs once the mint is posted and signed, before it ends.
 */
export async function mintBfaToInvoice(
  adapter: RgbLibWasmAdapter,
  {
    assetId,
    invoice,
    amount,
    beforeEnd,
  }: { assetId: string; invoice: string; amount: number; beforeEnd?: () => Promise<void> },
): Promise<string> {
  const account = (adapter as any).account;
  const online = (adapter as any).online;
  const parsed = new (rgbWasm as any).Invoice(invoice);
  let data: Record<string, any>;
  try {
    data = parsed.invoiceData();
  } finally {
    parsed.free?.();
  }
  if (data.assetId && data.assetId !== assetId) {
    throw new Error(`invoice pins asset ${data.assetId}, but the faucet mints ${assetId}`);
  }
  await adapter.refreshBalances();
  // a mint has no expiration of its own: before_block is its only deadline
  const recipient = {
    recipientId: data.recipientId,
    witnessData: null,
    assignment: { Fungible: amount },
    transportEndpoints: data.transportEndpoints,
    publicKey: data.publicKey ?? null,
    encryption: data.encryption ?? "Optional",
    expirationTimestamp: null,
  };
  const beforeBlock = BigInt((await evmBlockNumber()) + 500);
  const begin = await account.mintBegin(
    online,
    assetId,
    recipient,
    beforeBlock,
    2n,
    1,
    RGB_L1_DEFAULTS.transportEndpoint,
  );
  const signed = await account.signPsbt(begin?.psbt ?? begin);
  await beforeEnd?.();
  await finalizeEvm();
  const result = await account.mintEnd(online, signed);
  await (adapter as any).flushState?.();
  const txid = String(result?.txid ?? "");
  console.log(`[faucet] minted ${amount} of ${assetId} to the invoice in ${txid}`);
  return txid;
}
