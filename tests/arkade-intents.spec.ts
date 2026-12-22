import type { BrowserContext, Page } from "@playwright/test";
import { expect, openPopup, test } from "./fixtures/extension";

/**
 * Arkade Intents opt-in.
 *
 * The feature moves real mainnet sats through a pinned solver, so the two
 * properties worth gating a merge on are the containment ones: it is OFF
 * unless storage says otherwise, and the switch reflects what the BACKGROUND
 * reports rather than what the click optimistically implied — a failed enable
 * must never look enabled.
 *
 * Deterministic by construction: background responses are faked at the
 * `chrome.runtime.sendMessage` seam, so no relay, no solver, no wallet.
 *
 * Scope is the opt-in only. The pay and receive flows used to have dedicated
 * screens covered here; they now run inside the normal Withdraw and Deposit
 * paths, so those cases were removed rather than left pointing at deleted
 * testids. Their execution layer is still covered by
 * `tests/unit/transfer-execution.test.ts` and `tests/unit/arkade-intents-send.test.ts`,
 * but the corridor has no end-to-end cover at present — porting it onto the
 * Deposit/Withdraw route picker is outstanding work.
 */

interface IntentsState {
  config: { enabled: boolean; relays: string[]; solverPubkey: string };
  initialized: boolean;
  network?: "mainnet" | "signet";
  effectiveProvider?: "arkade-labs" | "kaleidoswap" | "none";
  solverUrl?: string;
  solvers?: { id: string; name: string; thirdParty: boolean; endpoint?: string }[];
}

const SOLVER = "66422c952f8dcb96e4d0c3f049cd1e265b8461b916d9913c65c2494b64b4e3ce";

const stateFor = (enabled: boolean, initialized = enabled): IntentsState => ({
  config: { enabled, relays: ["wss://nostr.arkade.sh"], solverPubkey: SOLVER },
  initialized,
  network: "mainnet",
  effectiveProvider: "arkade-labs",
  solvers: [
    { id: "arkade-labs", name: "Ark Labs", thirdParty: true, endpoint: "wss://nostr.arkade.sh" },
  ],
});

/** A test-network wallet: our HTTP solver, no Nostr relay, no mainnet copy. */
const signetStateFor = (enabled: boolean): IntentsState => ({
  ...stateFor(enabled),
  network: "signet",
  effectiveProvider: "kaleidoswap",
  solverUrl: "https://maker.signet.kaleidoswap.com",
  solvers: [
    {
      id: "kaleidoswap",
      name: "KaleidoSwap",
      thirdParty: false,
      endpoint: "https://maker.signet.kaleidoswap.com",
    },
  ],
});

async function seedArkadeSettingsView(context: BrowserContext) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      popupUiState: JSON.stringify({
        onboardingStep: "welcome",
        // The corridor has its own screen now — it used to be a section inside
        // Arkade Settings, which is where this seeded before.
        lastUnlockedView: "settings-arkade-intents",
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,
        selectedAssetId: null,
        selectedAsset: null,
      }),
    });
  });
}

/**
 * Open the Arkade Intents screen with the Intents background actions faked.
 * `setResult` lets a test decide what SET_CONFIG answers — including an
 * answer that disagrees with what the user clicked.
 */
async function openArkadeSettings(
  context: BrowserContext,
  extensionId: string,
  options: {
    initial: IntentsState;
    setResult?: IntentsState | { error: string };
  },
): Promise<Page> {
  await seedArkadeSettingsView(context);
  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript(
        ({ initial, setResult }) => {
          const original = chrome.runtime.sendMessage.bind(chrome.runtime);
          // The popup asks for state on mount and after every write; the
          // fake keeps one value so a rejected write reverts visibly.
          let current = initial;
          chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
            const request = message as { action?: string; data?: unknown };
            const callback = args.find(
              (arg): arg is (value: unknown) => void => typeof arg === "function",
            );
            const reply = (value: unknown) => {
              queueMicrotask(() => callback?.(value));
              return undefined;
            };
            if (request.action === "GET_WALLET_STATE") {
              return reply({
                walletStatus: "connected",
                protocols: {
                  spark: "unconfigured",
                  arkade: "connected",
                  rgb: "unconfigured",
                  rgbL1: "unconfigured",
                  liquid: "unconfigured",
                },
                rgbConfigured: false,
                rgbL1Configured: false,
                liquidConfigured: false,
                activeProtocol: "ARKADE",
              });
            }
            if (request.action === "ARK_INTENTS_GET_STATE") return reply(current);
            if (request.action === "ARK_INTENTS_SET_CONFIG") {
              const outcome = setResult ?? {
                ...current,
                config: {
                  ...current.config,
                  ...(request.data as Record<string, unknown>),
                },
                initialized:
                  (request.data as { enabled?: boolean }).enabled ?? current.config.enabled,
              };
              if ("error" in outcome) return reply(outcome);
              current = outcome as typeof current;
              return reply(current);
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65000 });
            if (request.action === "LIST_ALL_ASSETS" || request.action === "LIST_ASSETS")
              return reply([]);
            if (request.action === "GET_ARK_INFO" || request.action === "ARK_GET_VTXOS")
              return reply({});
            return Reflect.apply(original, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        },
        { initial: options.initial, setResult: options.setResult },
      );
    },
  });
  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.getByTestId("arkade-intents-settings")).toBeVisible({ timeout: 15000 });
  return page;
}

test.describe("Arkade Intents opt-in @smoke", () => {
  test("is off by default and states the cost before the control", async ({
    context,
    extensionId,
  }) => {
    const page = await openArkadeSettings(context, extensionId, {
      initial: stateFor(false),
    });

    await expect(page.getByTestId("arkade-intents-status")).toHaveAttribute("data-status", "off");
    await expect(page.getByRole("switch", { name: /Lightning ⇄ Arkade/i })).not.toBeChecked();

    // The lockup window is stated without enabling anything.
    await expect(
      page.getByText(/locked in the swap contract until that swap's refund time/i),
    ).toBeVisible();

    // The network's solver is disclosed, not hidden behind the toggle.
    await expect(page.getByText("Ark Labs (third party)")).toBeVisible();
    await expect(page.getByText("nostr.arkade.sh", { exact: true })).toBeVisible();

    // Nothing claims to be watching while the feature is off.
    await expect(page.getByText(/checked every 2 minutes/i)).toHaveCount(0);
  });

  test("enabling reports what the background actually did", async ({ context, extensionId }) => {
    const page = await openArkadeSettings(context, extensionId, {
      initial: stateFor(false),
    });

    await page.getByRole("switch", { name: /Lightning ⇄ Arkade/i }).click();

    await expect(page.getByTestId("arkade-intents-status")).toHaveAttribute(
      "data-status",
      "connected",
    );
    await expect(page.getByRole("switch", { name: /Lightning ⇄ Arkade/i })).toBeChecked();
    // The 2-minute promise is the watch alarm, stated in user language.
    await expect(page.getByText(/checked every 2 minutes/i)).toBeVisible();
  });

  test("a background that refuses the enable leaves the switch off", async ({
    context,
    extensionId,
  }) => {
    // The venue failed to initialize (no relay, wallet locked, bad card).
    // The user must not be left believing swaps are armed.
    const page = await openArkadeSettings(context, extensionId, {
      initial: stateFor(false),
      setResult: { error: "solver unreachable" },
    });

    await page.getByRole("switch", { name: /Lightning ⇄ Arkade/i }).click();

    await expect(page.getByTestId("arkade-intents-status")).toHaveAttribute("data-status", "off");
    await expect(page.getByRole("switch", { name: /Lightning ⇄ Arkade/i })).not.toBeChecked();
    // Exact match: the same copy also appears in the toaster's aria-live
    // announcement, and a loose regex matches both.
    await expect(page.getByText("Could not update Arkade Intents", { exact: true })).toBeVisible();
  });

  test("an enabled wallet whose venue has not started reads as waiting, not connected", async ({
    context,
    extensionId,
  }) => {
    // Flag on, manager cold — the honest middle state after a service-worker
    // restart, before the first alarm tick re-initializes the venue.
    const page = await openArkadeSettings(context, extensionId, {
      initial: stateFor(true, false),
    });

    await expect(page.getByTestId("arkade-intents-status")).toHaveAttribute(
      "data-status",
      "starting",
    );
    await expect(page.getByText("Waiting for Arkade", { exact: true })).toBeVisible();
  });

  test("a test-network wallet names our signet solver and never claims mainnet", async ({
    context,
    extensionId,
  }) => {
    // A legacy Signet wallet must display the test network and its solver.
    const page = await openArkadeSettings(context, extensionId, {
      initial: signetStateFor(false),
    });

    await expect(page.getByTestId("arkade-intents-network")).toHaveText(/Test network/i);
    await expect(
      page.getByText(/locked in the swap contract until that swap's refund time/i),
    ).toBeVisible();
    await expect(page.getByText("KaleidoSwap", { exact: true })).toBeVisible();
    await expect(page.getByText("maker.signet.kaleidoswap.com", { exact: true })).toBeVisible();
    await expect(page.getByText("nostr.arkade.sh", { exact: true })).toHaveCount(0);
  });

  test("the back arrow returns to the Arkade account settings it was opened from", async ({
    context,
    extensionId,
  }) => {
    const page = await openArkadeSettings(context, extensionId, {
      initial: signetStateFor(false),
    });

    await page.getByRole("button", { name: "Go back" }).first().click();

    await expect(page.getByTestId("arkade-intents-settings")).toHaveCount(0);
    await expect(page.getByTestId("arkade-network-picker")).toBeVisible();
  });
});
