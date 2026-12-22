import { expect, type Page } from "@playwright/test";
import { USDB_TOKEN_ADDRESS } from "../../../src/protocols/types/flashnet";
import type { DashboardPage } from "../../helpers/page-objects/dashboard";

export interface FlashnetBalanceSnapshot {
  balance: bigint;
  usdbBalance: bigint;
}

export interface RlnSwapRecord {
  qty_from: string | number;
  qty_to: string | number;
  from_asset?: string | null;
  to_asset?: string | null;
  payment_hash: string;
  status: string;
  requested_at: number;
  initiated_at?: number | null;
  completed_at?: number | null;
}

export interface RlnBalanceSnapshot {
  lightningSats: number;
  assetSpendable: number;
}

export interface RlnPaymentRecord {
  payment_hash: string;
  status: string;
  inbound: boolean;
  amt_msat?: number;
  asset_id?: string;
  asset_amount?: number;
  created_at?: number;
}

/**
 * Runs an irreversible primary leg and guarantees one cleanup attempt after
 * the caller explicitly proves settlement. A failure before that proof never
 * starts cleanup. If both the post-settlement primary path and cleanup fail,
 * keep both original errors so the primary regression is not hidden.
 */
export async function withCleanupAfterPrimarySettlement<T>(
  runPrimary: (markPrimarySettled: () => void) => Promise<T>,
  runCleanup: () => Promise<void>,
): Promise<T> {
  let primarySettled = false;
  let primaryFailed = false;
  let primaryFailure: unknown;
  let primaryResult: T | undefined;
  let cleanupFailed = false;
  let cleanupFailure: unknown;

  try {
    primaryResult = await runPrimary(() => {
      primarySettled = true;
    });
  } catch (error) {
    primaryFailed = true;
    primaryFailure = error;
  } finally {
    if (primarySettled) {
      try {
        await runCleanup();
      } catch (error) {
        cleanupFailed = true;
        cleanupFailure = error;
      }
    }
  }

  if (primaryFailed && cleanupFailed) {
    throw new AggregateError(
      [primaryFailure, cleanupFailure],
      "Primary settlement assertions and cleanup both failed.",
    );
  }
  if (primaryFailed) throw primaryFailure;
  if (cleanupFailed) throw cleanupFailure;
  return primaryResult as T;
}

export async function sendExtensionMessage<T>(
  page: Page,
  action: string,
  data: Record<string, unknown> = {},
): Promise<T> {
  return page.evaluate(
    ({ messageAction, messageData }) =>
      new Promise<T>((resolve, reject) => {
        chrome.runtime.sendMessage(
          { action: messageAction, data: messageData },
          (response: T & { error?: string }) => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            if (response && typeof response === "object" && response.error) {
              reject(new Error(response.error));
              return;
            }
            resolve(response);
          },
        );
      }),
    { messageAction: action, messageData: data },
  );
}

export async function readFlashnetBalance(page: Page): Promise<FlashnetBalanceSnapshot> {
  const assets = await sendExtensionMessage<Array<{ id: string; balance: { available: number } }>>(
    page,
    "LIST_ASSETS",
    { protocol: "SPARK" },
  );
  const available = (id: string) =>
    BigInt(assets.find((asset) => asset.id === id)?.balance.available ?? 0);
  return { balance: available("BTC"), usdbBalance: available(USDB_TOKEN_ADDRESS.mainnet) };
}

async function setInputWithoutPlaywrightActionParameter(
  page: Page,
  id: string,
  value: string,
): Promise<void> {
  const session = await page.context().newCDPSession(page);
  try {
    const result = await session.send("Runtime.evaluate", {
      expression: `(() => {
        const input = document.getElementById(${JSON.stringify(id)});
        if (!(input instanceof HTMLInputElement)) return false;
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set;
        setter?.call(input, ${JSON.stringify(value)});
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`,
      returnByValue: true,
    });
    if (result.result.value !== true) {
      throw new Error(`Connection field ${id} was not available.`);
    }
  } finally {
    await session.detach();
  }
}

/**
 * Connects the imported popup to a direct RLN through the actual Settings UI.
 * Environment-provided URLs/token are inserted over CDP so they are not normal
 * fill-step parameters. The funded specs also disable trace/screenshot/video;
 * JUnit and HTML retain results without serializing these values.
 */
export async function connectRlnThroughSettings(
  page: Page,
  dashboard: DashboardPage,
  params: { nodeUrl: string; makerUrl?: string; biscuit?: string },
): Promise<void> {
  await dashboard.openAccountSettings("rgb");
  await page
    .getByRole("button")
    .filter({ hasText: /RLN node/ })
    .first()
    .click();
  await page.locator("#node-url").waitFor({ state: "visible", timeout: 20_000 });

  if (params.makerUrl) {
    await setInputWithoutPlaywrightActionParameter(page, "maker-url", params.makerUrl);
  }
  await setInputWithoutPlaywrightActionParameter(page, "node-url", params.nodeUrl);
  if (params.biscuit) {
    await setInputWithoutPlaywrightActionParameter(page, "jwt", params.biscuit);
  }

  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("button", { name: /Disconnect/ }).waitFor({
    state: "visible",
    timeout: 60_000,
  });
  await dashboard.returnToDashboard(8, 60_000);
}

export async function readRlnBalance(page: Page, assetId: string): Promise<RlnBalanceSnapshot> {
  const [nodeInfo, asset] = await Promise.all([
    sendExtensionMessage<{
      outbound_balance_msat?: number | string;
      local_balance_sat?: number | string;
    }>(page, "GET_NODE_INFO", { protocol: "RGB_LN" }),
    sendExtensionMessage<{
      spendable?: number;
      offchain_outbound?: number;
      settled?: number;
    }>(page, "GET_ASSET_BALANCE", { protocol: "RGB_LN", assetId }),
  ]);
  const outboundMsat = Number(nodeInfo.outbound_balance_msat);
  const lightningSats = Number.isFinite(outboundMsat)
    ? Math.floor(outboundMsat / 1000)
    : Math.floor(Number(nodeInfo.local_balance_sat) || 0);
  return {
    lightningSats,
    assetSpendable: Math.max(
      0,
      Number(asset.offchain_outbound ?? asset.spendable ?? asset.settled ?? 0),
    ),
  };
}

export async function readRlnLightningBalance(page: Page): Promise<number> {
  const nodeInfo = await sendExtensionMessage<{
    outbound_balance_msat?: number | string;
    local_balance_sat?: number | string;
  }>(page, "GET_NODE_INFO", { protocol: "RGB_LN" });
  const outboundMsat = Number(nodeInfo.outbound_balance_msat);
  return Number.isFinite(outboundMsat)
    ? Math.floor(outboundMsat / 1000)
    : Math.floor(Number(nodeInfo.local_balance_sat) || 0);
}

export async function readRlnPayments(page: Page): Promise<RlnPaymentRecord[]> {
  const response = await sendExtensionMessage<{ payments?: RlnPaymentRecord[] }>(
    page,
    "LIST_NODE_PAYMENTS",
    { protocol: "RGB_LN" },
  );
  return response.payments ?? [];
}

export function isRlnPaymentSettled(status: string): boolean {
  return ["succeeded", "success", "completed", "settled"].includes(status.trim().toLowerCase());
}

export function assertDistinctRlnNodePubkeys(
  primaryPubkey: string,
  counterpartyPubkey: string,
): void {
  const primaryIdentity = primaryPubkey.trim().toLowerCase();
  const counterpartyIdentity = counterpartyPubkey.trim().toLowerCase();
  if (!primaryIdentity || !counterpartyIdentity) {
    throw new Error("Both RLN nodes must return a public key before settlement.");
  }
  if (primaryIdentity === counterpartyIdentity) {
    throw new Error(
      "Primary and counterparty resolve to the same RLN node identity; two distinct nodes are required.",
    );
  }
}

export async function readRlnSwaps(
  page: Page,
): Promise<{ maker: RlnSwapRecord[]; taker: RlnSwapRecord[] }> {
  const response = await sendExtensionMessage<{
    maker?: RlnSwapRecord[];
    taker?: RlnSwapRecord[];
  }>(page, "LIST_NODE_SWAPS", { protocol: "RGB_LN" });
  return { maker: response.maker ?? [], taker: response.taker ?? [] };
}

export function isRlnSwapSettled(status: string): boolean {
  return ["succeeded", "success", "completed"].includes(status.trim().toLowerCase());
}

export async function waitForAdapterState<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  options: { label: string; timeoutMs: number; intervalMs?: number },
): Promise<T> {
  const deadline = Date.now() + options.timeoutMs;
  let lastError: Error | undefined;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (accept(value)) return value;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 2_000));
  }
  const suffix = lastError ? ` Last adapter error: ${lastError.message}` : "";
  throw new Error(`Timed out waiting for ${options.label}.${suffix}`);
}

export function rawAmountFromDisplay(display: string, precision: number): bigint {
  const normalized = display.replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) {
    throw new Error("Settled popup amount was not a decimal number.");
  }
  const [whole, fraction = ""] = normalized.split(".");
  const padded = `${fraction}${"0".repeat(precision)}`.slice(0, precision);
  return BigInt(whole) * 10n ** BigInt(precision) + BigInt(padded || "0");
}

function exactPositiveRlnQuantity(quantity: string | number, field: "qty_from" | "qty_to"): bigint {
  if (typeof quantity === "number") {
    if (Number.isSafeInteger(quantity) && quantity > 0) return BigInt(quantity);
  } else if (/^\d+$/.test(quantity.trim())) {
    const exact = BigInt(quantity.trim());
    if (exact > 0n) return exact;
  }
  throw new Error(`Settled RLN ${field} must be a positive decimal string or safe integer.`);
}

export function rlnSettledMsatToSatsDisplay(qtyFrom: string | number): string {
  return (exactPositiveRlnQuantity(qtyFrom, "qty_from") / 1_000n).toLocaleString("en-US");
}

export function rlnCleanupAmountFromSettlement(qtyTo: string | number, precision: number): string {
  if (!Number.isSafeInteger(precision) || precision < 0) {
    throw new Error("RGB asset precision must be a non-negative safe integer.");
  }

  const raw = exactPositiveRlnQuantity(qtyTo, "qty_to").toString();
  if (precision === 0) return raw;
  const padded = raw.padStart(precision + 1, "0");
  const whole = padded.slice(0, -precision);
  const fraction = padded.slice(-precision).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

export async function assertActivitySearch(
  page: Page,
  searchTerm: string,
  expectedTexts: string[],
  timeoutMs = 60_000,
): Promise<void> {
  await page
    .getByRole("button", { name: "Refresh activity" })
    .click()
    .catch(() => undefined);
  const search = page.locator('input[placeholder="Search by txid, asset..."]');
  await search.waitFor({ state: "visible", timeout: timeoutMs });
  await search.fill(searchTerm);
  const list = page.locator('[data-testid="activity-list"]');
  for (const expected of expectedTexts) {
    await list.getByText(new RegExp(expected, "i")).first().waitFor({
      state: "visible",
      timeout: timeoutMs,
    });
  }
}

export async function assertSwapActivity(
  page: Page,
  expected: {
    paymentHash: string;
    inputAmount: string;
    fromTicker: string;
    toTicker: string;
  },
  timeoutMs = 60_000,
): Promise<void> {
  await page
    .getByRole("button", { name: "Refresh activity" })
    .click()
    .catch(() => undefined);
  const swapsTab = page.getByRole("tab", { name: /Swaps/i });
  await swapsTab.click();
  await expect(swapsTab).toHaveAttribute("data-state", "active", { timeout: timeoutMs });

  const search = page.locator('input[placeholder="Search by txid, asset..."]');
  await search.waitFor({ state: "visible", timeout: timeoutMs });
  await search.fill(expected.paymentHash);

  const list = page.locator('[data-testid="activity-list"]');
  const sentLabel = list.getByText("Sent", { exact: true });
  await expect(sentLabel).toHaveCount(1, { timeout: timeoutMs });
  await expect(list.getByText(`-${expected.inputAmount}`, { exact: true })).toBeVisible({
    timeout: timeoutMs,
  });
  await sentLabel.click();

  const marker = list.locator('[data-testid="activity-swap-row"]');
  await expect(marker).toBeVisible({ timeout: timeoutMs });
  await expect(marker).toHaveAttribute("data-payment-hash", expected.paymentHash);
  await expect(marker).toHaveAttribute("data-from-ticker", expected.fromTicker);
  await expect(marker).toHaveAttribute("data-to-ticker", expected.toTicker);
  await expect(marker.getByTitle(`Copy: ${expected.paymentHash}`)).toBeVisible();
  await expect(
    marker.getByText(`${expected.fromTicker} → ${expected.toTicker}`, { exact: true }),
  ).toBeVisible();
}
