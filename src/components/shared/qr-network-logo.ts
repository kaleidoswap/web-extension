/** Local artwork for the encoded rail, not the wallet/provider behind it. */
export const QR_NETWORK_LOGOS = {
  onchain: "/icons/bitcoin/bitcoin-logo.svg",
  lightning: "/icons/lightning/lightning.svg",
  rgb: "/icons/rgb/rgb-protocol.webp",
  spark: "/icons/spark/Asterisk/Spark Asterisk Black.svg",
  arkade: "/icons/arkade/arkade-icon.svg",
  liquid: "/icons/liquid/logo-liquid.svg",
  nostr: "/icons/nostr-icon.svg",
} as const;

/** Undefined deliberately retains the Kaleido mark for universal/swap QR codes. */
export function qrNetworkLogo(network?: string): string | undefined {
  return network && Object.hasOwn(QR_NETWORK_LOGOS, network)
    ? QR_NETWORK_LOGOS[network as keyof typeof QR_NETWORK_LOGOS]
    : undefined;
}
