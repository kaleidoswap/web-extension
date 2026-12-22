import type { BrowserContext, Page } from "@playwright/test";

import { expect, openPopup } from "../fixtures/extension";
import { ACCOUNT_META } from "../../src/lib/wallet/routing";

export type RgbFixtureMode = "l1" | "rln-ready" | "rln-node-not-ready";

export interface DashboardFixtureOptions {
  showBetaNotice?: boolean;
  includeUsdb?: boolean;
  rgbAssetCount?: number;
  rgbAssetPrecision?: number;
  rgbMode?: RgbFixtureMode;
  seedStaleRlnData?: boolean;
  /** Connect Spark even without the USDB asset fixture. */
  connectSpark?: boolean;
  /** Configure + connect Liquid so its status chip appears in the header. */
  connectLiquid?: boolean;
  /** Add a UDA and a CFA to the RGB-L1 assets, with these base64 PNGs as their media. */
  collectibles?: { udaPng: string; cfaPng: string };
}

export async function seedDashboardWallet(
  context: BrowserContext,
  { seedStaleRlnData = false, showBetaNotice = false }: DashboardFixtureOptions = {},
) {
  const [background] = context.serviceWorkers();
  await background.evaluate(
    async ({ seedStaleRlnData, showBetaNotice }) => {
      await chrome.storage.local.set({
        firstTimeSetup: true,
        password_hash: "playwright-placeholder",
        master_mnemonic_encrypted: "playwright-placeholder",
        // Most dashboard tests start after the user has accepted the terms.
        ...(showBetaNotice ? {} : { betaAckAt: Date.now() }),
        // A mainnet RGB-L1 account, so its BTC counts toward the fiat total.
        protocols: { rgbL1: { network: "mainnet" } },
        // Legacy credential-shaped values are deliberately present to prove the
        // read-only dashboard summary never renders them.
        savedNodeUrl: "https://wallet-user:dashboard-secret@example.invalid",
        savedJwt: "dashboard-secret-jwt",
        nwc_connection_string:
          "nostr+walletconnect://dashboard-secret-pubkey?relay=wss%3A%2F%2Fexample.invalid&secret=dashboard-secret",
        popupUiState: JSON.stringify({
          onboardingStep: "welcome",
          lastUnlockedView: "dashboard",
          dashboardTab: "assets",
          depositPreSelectedAssetId: null,
          withdrawPreSelectedAssetId: null,
          selectedAssetId: null,
          selectedAsset: null,
        }),
      });

      await chrome.storage.session.remove(["qcache:node-info:RGB", "qcache:balance:onchain:RGB"]);
      if (seedStaleRlnData) {
        const fetchedAt = Date.now();
        await chrome.storage.session.set({
          "qcache:node-info:RGB": {
            data: {
              alias: "Stale RLN",
              pubkey: `02${"77".repeat(32)}`,
              network: "regtest",
              local_balance_sat: 88_000,
            },
            fetchedAt,
          },
          "qcache:balance:onchain:RGB": {
            data: { confirmed: 777_777, unconfirmed: 0, total: 777_777 },
            fetchedAt,
          },
        });
      }
    },
    { seedStaleRlnData, showBetaNotice },
  );
}

/**
 * Dashboard with a selectable RGB backing plus Arkade connected. The default
 * is RGB-L1, while the two RLN variants exercise a ready node and an adapter
 * whose live node-info probe is not ready. Spark connects via `includeUsdb`
 * or `connectSpark`; Liquid via `connectLiquid`.
 */
export async function openDashboard(
  context: BrowserContext,
  extensionId: string,
  options: DashboardFixtureOptions = {},
) {
  const {
    rgbAssetCount = 0,
    includeUsdb = false,
    rgbMode = "l1",
    seedStaleRlnData = false,
    connectSpark = includeUsdb,
    connectLiquid = false,
  } = options;
  await seedDashboardWallet(context, options);
  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript(
        ({
          includeUsdb,
          rgbMode,
          seedStaleRlnData,
          connectSpark,
          connectLiquid,
          rgbAssetCount,
          rgbAssetPrecision,
          collectibles,
        }) => {
          const UDA_DIGEST = "a1".repeat(32);
          const LIQUID_FIXTURE_ADDRESS = "tlq1qqfixtureliquidaddressforplaywright";
          const CFA_DIGEST = "c3".repeat(32);
          const NOTE_DIGEST = "e5".repeat(32);
          const collectibleAssets = collectibles
            ? [
                {
                  id: "rgb:uda-playwright",
                  ticker: "KALEI",
                  name: "Kaleido Genesis #1",
                  protocol: "RGB_L1",
                  layer: "onchain",
                  precision: 0,
                  balance: { total: 1, available: 1, pending: 0, locked: 0 },
                  capabilities: { canSend: true, canReceive: true },
                  metadata: {
                    schema: "Uda",
                    collectible: true,
                    details:
                      "One of one. The first collectible minted on the node-less RGB wallet.",
                    token: {
                      index: 0,
                      media: { digest: UDA_DIGEST, mime: "image/png" },
                      attachments: {
                        0: { digest: CFA_DIGEST, mime: "image/png" },
                        1: { digest: NOTE_DIGEST, mime: "text/plain" },
                      },
                    },
                  },
                },
                {
                  id: "rgb:uda-sent-playwright",
                  ticker: "GONE",
                  name: "Sent Away #7",
                  protocol: "RGB_L1",
                  layer: "onchain",
                  precision: 0,
                  balance: { total: 0, available: 0, pending: 0, locked: 0 },
                  capabilities: { canSend: true, canReceive: true },
                  metadata: {
                    schema: "Uda",
                    collectible: true,
                    token: { index: 0, attachments: {} },
                  },
                },
                {
                  id: "rgb:cfa-playwright",
                  ticker: "rgb:cf",
                  name: "Trading Cards S1",
                  protocol: "RGB_L1",
                  layer: "onchain",
                  precision: 0,
                  balance: { total: 40, available: 40, pending: 0, locked: 0 },
                  capabilities: { canSend: true, canReceive: true },
                  metadata: {
                    schema: "Cfa",
                    collectible: true,
                    details: "A series of 100 identical cards.",
                    media: { digest: CFA_DIGEST, mime: "image/png" },
                  },
                },
              ]
            : [];
          const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
          const rlnMode = rgbMode !== "l1";
          const walletState = {
            walletStatus: "connected",
            protocols: {
              spark: connectSpark ? "connected" : "unconfigured",
              arkade: "connected",
              rgb: rlnMode ? "connected" : "unconfigured",
              rgbL1: rlnMode ? "unconfigured" : "connected",
              liquid: connectLiquid ? "connected" : "unconfigured",
            },
            rgbConfigured: rlnMode,
            rgbL1Configured: !rlnMode,
            liquidConfigured: connectLiquid,
            activeProtocol: rlnMode ? "RGB_LN" : "RGB_L1",
          };

          chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
            const request = message as {
              action?: string;
              data?: { protocol?: string };
            };
            const callback = args.find(
              (argument): argument is (response: unknown) => void => typeof argument === "function",
            );
            const reply = (response: unknown) => {
              queueMicrotask(() => callback?.(response));
              return undefined;
            };

            if (request.action === "GET_WALLET_STATE") return reply(walletState);
            if (request.action === "RGB_ISSUE_SCHEMAS") {
              return reply({ schemas: collectibles ? ["nia", "uda", "cfa"] : ["nia"] });
            }
            if (request.action === "RGB_GET_ASSET_MEDIA" && collectibles) {
              const digest = (request.data as { digest?: string } | undefined)?.digest;
              return reply({
                data:
                  digest === UDA_DIGEST
                    ? collectibles.udaPng
                    : digest === CFA_DIGEST
                      ? collectibles.cfaPng
                      : null,
              });
            }
            if (request.action === "LIST_ALL_ASSETS") return reply([]);
            if (
              request.action === "LIST_ASSETS" &&
              request.data?.protocol === "RGB_L1" &&
              rgbAssetCount
            ) {
              return reply(
                Array.from({ length: rgbAssetCount }, (_, i) => ({
                  id: `rgb:owned-contract-${i}`,
                  ticker: `T${i}`,
                  name: `Token ${i}`,
                  precision: 2,
                  icon: "https://assets.example.test/token.svg",
                  protocol: "RGB_L1",
                  layer: "onchain",
                  balance: { total: 100, available: 100, pending: 0, locked: 0 },
                  capabilities: { canSend: true, canReceive: true },
                })),
              );
            }
            if (request.action === "LIST_ASSETS") {
              return reply(
                request.data?.protocol === "SPARK" && includeUsdb
                  ? [
                      {
                        id: "spark:usdb",
                        ticker: "USDB",
                        name: "USDB on Spark",
                        protocol: "SPARK",
                        layer: "spark",
                        precision: 2,
                        balance: {
                          total: 8450,
                          available: 8450,
                          pending: 0,
                          locked: 0,
                        },
                        capabilities: {},
                      },
                    ]
                  : request.data?.protocol === "RGB_L1"
                    ? [
                        ...collectibleAssets,
                        {
                          id: "rgb:playwright-asset",
                          ticker: "TST",
                          name: "Test Asset",
                          protocol: "RGB_L1",
                          layer: "onchain",
                          precision: rgbAssetPrecision,
                          balance: {
                            total: 10,
                            available: 5,
                            pending: 5,
                            locked: 0,
                          },
                          capabilities: {},
                        },
                        ...(seedStaleRlnData
                          ? [
                              {
                                id: "rgb:stale-rln-asset",
                                ticker: "OLD",
                                name: "Stale RLN Asset",
                                protocol: "RGB_LN",
                                layer: "RGB_LN",
                                precision: 0,
                                balance: {
                                  total: 99,
                                  available: 99,
                                  pending: 0,
                                  locked: 0,
                                },
                                capabilities: {},
                              },
                            ]
                          : []),
                      ]
                    : request.data?.protocol === "RGB_LN"
                      ? [
                          {
                            id: "rgb:rln-asset",
                            ticker: "RLN",
                            name: "RLN Asset",
                            protocol: "RGB_LN",
                            layer: "RGB_LN",
                            precision: 0,
                            balance: {
                              total: 12,
                              available: 12,
                              pending: 0,
                              locked: 0,
                            },
                            capabilities: {},
                          },
                        ]
                      : [],
              );
            }
            if (request.action === "GET_NODE_INFO") {
              return reply(
                rgbMode === "rln-ready"
                  ? {
                      alias: "Playwright RLN",
                      pubkey: `02${"11".repeat(32)}`,
                      network: "regtest",
                      synced_to_chain: true,
                      local_balance_sat: 7_000,
                    }
                  : {},
              );
            }
            // Network mini-dashboard data (header chip dialog).
            const txid = (n: string) => n.repeat(64);
            if (request.action === "LIST_RGB_UNSPENTS") {
              return reply({
                unspents: [
                  {
                    utxo: { outpoint: `${txid("a")}:0`, btc_amount: 32_500, colorable: true },
                    rgb_allocations: [
                      {
                        asset_id: "rgb:playwright-asset",
                        assignment: { type: "Fungible", value: 10 },
                        settled: true,
                      },
                      {
                        asset_id: "rgb:Qk7UxhdW-RjzQ5JL-8vXOq2u-Xw3Yh1F-oZ0gPq9-mBn4kCs",
                        assignment: { type: "Fungible", value: 1_000_000_000_000 },
                        settled: true,
                      },
                    ],
                  },
                  {
                    utxo: { outpoint: `${txid("b")}:1`, btc_amount: 32_500, colorable: true },
                    rgb_allocations: [],
                  },
                  {
                    utxo: { outpoint: `${txid("c")}:2`, btc_amount: 120_000, colorable: false },
                    rgb_allocations: [],
                  },
                ],
              });
            }
            if (request.action === "GET_RGB_DETAILED_BALANCE") {
              return reply({
                vanilla: { settled: 120_000, future: 120_000, spendable: 120_000 },
                colored: { settled: 65_000, future: 65_000, spendable: 65_000 },
              });
            }
            if (request.action === "ARK_GET_VTXOS") {
              return reply([
                {
                  txid: txid("d"),
                  vout: 0,
                  value: 1_500,
                  virtualStatus: { state: "settled", batchExpiry: 1_900_000_000 },
                },
                {
                  txid: txid("e"),
                  vout: 1,
                  value: 500,
                  virtualStatus: { state: "preconfirmed" },
                },
              ]);
            }
            if (request.action === "ARK_GET_BOARDING_UTXOS") {
              return reply([{ txid: txid("f"), vout: 0, value: 10_000, confirmed: false }]);
            }
            if (request.action === "ARK_GET_EXPIRED_BOARDING_UTXOS") return reply([]);
            if (request.action === "RGB_ISSUE_ASSET_INTERNAL") {
              return reply({ assetId: "rgb:issued-by-playwright" });
            }
            if (request.action === "GET_RECEIVE_ADDRESS" && request.data?.protocol === "LIQUID") {
              return reply({ address: LIQUID_FIXTURE_ADDRESS });
            }
            if (request.action === "LIQUID_CAN_ISSUE_ASSET") return reply({ supported: true });
            if (request.action === "LIQUID_ISSUE_ASSET") {
              return reply({ assetId: "liquid:issued-by-playwright", txid: txid("8") });
            }
            if (request.action === "ARK_ISSUE_ASSET") {
              return reply({ assetId: "ark:issued-by-playwright", txid: txid("9") });
            }
            if (request.action === "ARK_GET_RECOVERABLE_BALANCE") {
              return reply({
                recoverable: "0",
                subdust: "0",
                includesSubdust: false,
                vtxoCount: 0,
              });
            }
            if (request.action === "LIST_TRANSACTIONS") {
              return reply([
                {
                  id: "liquid-tx-1",
                  type: "receive",
                  status: "confirmed",
                  timestamp: 1_760_000_000,
                  amount: 25_000,
                  amountDisplay: "+25,000 sats",
                  asset: { ticker: "L-BTC" },
                },
              ]);
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
            if (request.action === "GET_ONCHAIN_BALANCE") {
              const sats = request.data?.protocol === "ARKADE" ? 2_000 : 1_000;
              return reply({ confirmed: sats, unconfirmed: 0, total: sats });
            }
            if (request.action === "GET_ASSET_BALANCE") {
              const balanceAssetId = request.data as
                { assetId?: string; asset_id?: string } | undefined;
              if (
                (balanceAssetId?.assetId ?? balanceAssetId?.asset_id) === "rgb:uda-sent-playwright"
              ) {
                return reply({
                  settled: 0,
                  future: 0,
                  spendable: 0,
                  offchain_outbound: 0,
                  offchain_inbound: 0,
                });
              }
              if (request.data?.protocol === "RGB_LN") {
                return reply({
                  settled: 12,
                  future: 12,
                  spendable: 12,
                  offchain_outbound: 0,
                  offchain_inbound: 0,
                });
              }
              return reply({
                settled: 5,
                future: 10,
                spendable: 5,
                offchain_outbound: 0,
                offchain_inbound: 0,
              });
            }

            return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        },
        {
          includeUsdb,
          rgbMode,
          seedStaleRlnData,
          connectSpark,
          connectLiquid,
          rgbAssetCount,
          rgbAssetPrecision: options.rgbAssetPrecision ?? 0,
          collectibles: options.collectibles ?? null,
        },
      );
    },
  });

  await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible({ timeout: 15_000 });
  // Web fonts swap in after first paint and change measured label widths —
  // wait them out so geometry-dependent assertions are deterministic.
  await page.evaluate(() => document.fonts.ready);
  return page;
}

export const VIEWPORTS = [
  { name: "400x800 popup", width: 400, height: 800 },
  { name: "360x640 narrow", width: 360, height: 640 },
  { name: "320x640 compact", width: 320, height: 640 },
] as const;

/**
 * Accessible names of the header status chips, read from the same table the app
 * renders them from.
 *
 * These were hardcoded, and drifted silently: "RGB & Lightning" became
 * "Lightning node" and "RGB on-chain" became "On-chain wallet" in ACCOUNT_META,
 * which turned four header specs into ten-second timeouts on a branch that
 * merged cleanly and had been green before its base moved. Deriving them means
 * the next rename is a compile error here instead.
 */
export const NETWORK_TITLES = {
  RGB: ACCOUNT_META.RGB.title,
  RGB_L1: ACCOUNT_META.RGB_L1.title,
  SPARK: ACCOUNT_META.SPARK.title,
  ARKADE: ACCOUNT_META.ARKADE.title,
  LIQUID: ACCOUNT_META.LIQUID.title,
} as const;

export type NetworkId = keyof typeof NETWORK_TITLES;

export type ElementBox = NonNullable<
  Awaited<ReturnType<ReturnType<Page["locator"]>["boundingBox"]>>
>;

export function expectBoxesNotToOverlap(
  first: ElementBox,
  second: ElementBox,
  description: string,
) {
  const overlapWidth =
    Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x);
  const overlapHeight =
    Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y);

  expect(
    overlapWidth <= 0 || overlapHeight <= 0,
    `${description}: first=${JSON.stringify(first)}, second=${JSON.stringify(second)}`,
  ).toBe(true);
}

export function assetCardByName(page: Page, name: string) {
  return page
    .getByText(name, { exact: true })
    .locator(
      "xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' rounded-card ')][1]",
    );
}

export function networkUi(page: Page) {
  const banner = page.getByRole("banner");
  return {
    banner,
    logo: banner.getByRole("link", { name: "KaleidoSwap" }).getByRole("img"),
    chip: (id: NetworkId) =>
      banner.getByRole("button", { name: `Open ${NETWORK_TITLES[id]} details` }),
    dialog: page.getByRole("dialog"),
  };
}
