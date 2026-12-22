export interface LightningBalanceLike {
  outbound_balance_msat?: number | string | null;
  local_balance_sat?: number | string | null;
  channelsBalanceMsat?: number | string | null;
}

function toFiniteNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function getLightningSpendableBalanceSat(
  nodeInfo: LightningBalanceLike | null | undefined,
): number {
  const outboundMsat = toFiniteNumber(nodeInfo?.outbound_balance_msat);
  if (outboundMsat !== null) return Math.floor(outboundMsat / 1000);

  const localSat = toFiniteNumber(nodeInfo?.local_balance_sat);
  if (localSat !== null) return localSat;

  const channelMsat = toFiniteNumber(nodeInfo?.channelsBalanceMsat);
  if (channelMsat !== null) return Math.floor(channelMsat / 1000);

  return 0;
}
