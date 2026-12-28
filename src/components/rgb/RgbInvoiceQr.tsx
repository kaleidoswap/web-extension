import { QrCode } from "kaleido-ui";
import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { trustedAssetLogo } from "@/lib/assets/known-assets";

/** An RGB invoice QR. A known asset shows its own logo, with RGB as its badge. */
export function RgbInvoiceQr({
  invoice,
  assetId,
  network,
}: {
  invoice: string;
  assetId?: string | null;
  network: string;
}) {
  const assetLogo = trustedAssetLogo("RGB_L1", network, assetId);
  return (
    <div className="relative w-fit">
      <QrCode value={invoice} size={188} logoSrc={assetLogo ?? qrNetworkLogo("rgb")} />
      {assetLogo && (
        <img
          src={qrNetworkLogo("rgb")}
          alt=""
          aria-hidden="true"
          data-testid="rgb-qr-network-badge"
          className="absolute left-1/2 top-1/2 size-3.5 translate-x-0.5 translate-y-0.5 rounded-full bg-white p-px"
        />
      )}
    </div>
  );
}
