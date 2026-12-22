import { resolveArkadeServerUrl, ARKADE_SERVER_URLS } from "@/lib/config";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { sanitizeStoredProtocolConfigs } from "@/lib/wallet/networks";
import {
  accountSwapEnvironment,
  assertSameSwapEnvironment,
  makerAccountId,
  makerSwapEnvironment,
  swapEnvironment,
  type SwapEnvironment,
} from "@/lib/swap/environments";

/** Stored account networks are authoritative for local wallets. Unknown external
 * Lightning wallets are deliberately excluded: a tbs invoice cannot distinguish
 * public Signet from Mutinynet. */
export async function storedSwapEnvironment(account: string): Promise<SwapEnvironment | null> {
  const id = makerAccountId(account);
  if (!id) return null;
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.PROTOCOLS,
    STORAGE_KEYS.ARKADE_SERVER_URL,
  ]);
  const configs = sanitizeStoredProtocolConfigs(stored[STORAGE_KEYS.PROTOCOLS]);
  const keys = {
    RGB: "rgb",
    RGB_L1: "rgbL1",
    SPARK: "spark",
    ARKADE: "arkade",
    LIQUID: "liquid",
    BARK: "bark",
  } as const;
  const config = configs[keys[id]];
  // RLN's setting alone cannot establish which Signet its remote node uses.
  if (id === "RGB") {
    try {
      const client = kaleidoClientManager.getClient();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const info = await Promise.race([
        client.rln.getNetworkInfo(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 1500);
        }),
      ]).finally(() => clearTimeout(timer));
      return swapEnvironment((info as { network?: string } | null)?.network);
    } catch {
      return null;
    }
  }
  // Use the same endpoint resolution as connection; never classify a custom server by its UI label.
  if (id === "ARKADE") {
    const network = config.network === "mainnet" ? "mainnet" : "signet";
    const server = resolveArkadeServerUrl(
      network,
      stored[STORAGE_KEYS.ARKADE_SERVER_URL] || config.arkServerUrl,
    );
    if (server !== ARKADE_SERVER_URLS[network]) return null;
  }
  return accountSwapEnvironment(id, config.network);
}

export async function assertFlashnetEnvironment(): Promise<void> {
  assertSameSwapEnvironment("mainnet", await storedSwapEnvironment("SPARK"));
}

export async function assertMakerAccountEnvironment(
  makerUrl: string | null,
  ...accounts: string[]
): Promise<void> {
  assertSameSwapEnvironment(
    makerSwapEnvironment(makerUrl),
    ...(await Promise.all(accounts.map(storedSwapEnvironment))),
  );
}

export function assertRfqEnvironment(nodeNetwork: unknown, makerNetwork: unknown): void {
  assertSameSwapEnvironment(swapEnvironment(makerNetwork), swapEnvironment(nodeNetwork));
}

export async function getSwapAccountEnvironments(): Promise<
  Record<string, SwapEnvironment | null>
> {
  const ids = ["RGB", "RGB_L1", "SPARK", "ARKADE", "LIQUID", "BARK"];
  return Object.fromEntries(
    await Promise.all(ids.map(async (id) => [id, await storedSwapEnvironment(id)])),
  );
}

export async function assertArkadeSwapEnvironment(context: {
  environment: SwapEnvironment;
  account: string;
}): Promise<void> {
  assertSameSwapEnvironment(
    context.environment,
    await storedSwapEnvironment("ARKADE"),
    await storedSwapEnvironment(context.account),
  );
}
