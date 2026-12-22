import { beforeEach, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers, getWebAppSenderContext } from "@/background/messages";
import { showDappConfirmationDetailed } from "@/background/confirmations";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

vi.mock("@/background/confirmations", async (importActual) => ({
  ...(await importActual<typeof import("@/background/confirmations")>()),
  showDappConfirmationDetailed: vi.fn(),
}));

const SITE = "https://site.example";

function request(type: string) {
  const { handleWebAppRequest } = createBackgroundMessageHandlers({
    protocolManager: {} as unknown as ProtocolManager,
    getWalletMnemonic: () => null,
    ensureAdapterConnected: vi.fn(),
    isWalletLocked: vi.fn(async () => false),
    saveActiveProtocol: vi.fn(),
  });
  return handleWebAppRequest({
    type,
    params: {},
    ...getWebAppSenderContext({ origin: SITE, frameId: 0 }),
  });
}

beforeEach(async () => {
  clearStorage();
  // A wallet exists, so connect requests reach the prompt.
  await chrome.storage.local.set({ [STORAGE_KEYS.FIRST_TIME_SETUP]: true });
  vi.clearAllMocks();
  Object.assign(chrome, { windows: { onRemoved: { addListener: vi.fn() } } });
  vi.mocked(showDappConfirmationDetailed).mockResolvedValue({ approved: false });
});

it.each([
  ["WEBLN_ENABLE", "webln"],
  ["WEBBTC_ENABLE", "webbtc"],
  ["RGB_ENABLE", "webrgb"],
  ["BITCOINWALLET_CONNECT", "webbtc"],
  ["NOSTR_GET_PUBLIC_KEY", "nostr"],
  ["ENABLE", undefined],
])("%s opens the connect prompt for provider %s", async (type, provider) => {
  await expect(request(type)).rejects.toThrow("cancelled by user");
  const prompt = vi.mocked(showDappConfirmationDetailed).mock.calls[0][0];
  expect(prompt.type).toBe("CONNECT_WEBAPP");
  expect(prompt.params.provider).toBe(provider);
});
