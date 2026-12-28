import { getDefaultRgbL1EvmChains, type RgbL1EvmChain } from "@/lib/config";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";
import { readMainnetRiskAck } from "@/lib/wallet/mainnet-risk";

type RgbL1Net = Parameters<typeof getDefaultRgbL1EvmChains>[0];

/**
 * The EVM chains an RGB-L1 connect passes, gated like every other endpoint:
 * production builds drop a chain whose origin the extension holds no host
 * permission for. Development builds keep local test chains.
 */
export async function resolveRgbL1EvmChains(
  network: RgbL1Net,
  production = process.env.NODE_ENV === "production",
  permitted: (url: string) => Promise<boolean> = hasOriginPermission,
): Promise<Record<string, RgbL1EvmChain>> {
  const chains = getDefaultRgbL1EvmChains(network);
  if (!production) return chains;
  const out: Record<string, RgbL1EvmChain> = {};
  for (const [chainId, chain] of Object.entries(chains)) {
    if (await permitted(chain.rpcUrl)) out[chainId] = chain;
    else console.warn(`[RGB-L1] no host permission for the EVM chain ${chainId}; mints wait`);
  }
  return out;
}

/**
 * The BFA part of an RGB-L1 connect: its EVM chains, and on mainnet whether
 * BFA assets (UTEXO's USDT) may be opened at all, which only the user's
 * acceptance of the wallet's mainnet notice allows.
 */
export async function resolveRgbL1BfaOptions(
  network: RgbL1Net,
  mainnetAck: () => Promise<number | null> = readMainnetRiskAck,
): Promise<{ evmChains: Record<string, RgbL1EvmChain>; allowBfaOnMainnet: boolean }> {
  return {
    evmChains: await resolveRgbL1EvmChains(network),
    allowBfaOnMainnet: network === "mainnet" && (await mainnetAck()) !== null,
  };
}
