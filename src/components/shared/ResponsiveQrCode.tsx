import type { CSSProperties, PropsWithChildren } from "react";
import { QrCode as KaleidoQrCode, type QrCodeProps } from "kaleido-ui";

const RESPONSIVE_QR_TARGET_PX = 232;

const responsiveQrStyle = {
  "--responsive-qr-target": `${RESPONSIVE_QR_TARGET_PX}px`,
} as CSSProperties;

export function ResponsiveQrCodeScope({ children }: PropsWithChildren) {
  return (
    <div className="contents" data-responsive-qr-scope style={responsiveQrStyle}>
      {children}
    </div>
  );
}

export function ResponsiveQrCode(props: Omit<QrCodeProps, "size">) {
  return (
    <ResponsiveQrCodeScope>
      <KaleidoQrCode {...props} size={RESPONSIVE_QR_TARGET_PX} />
    </ResponsiveQrCodeScope>
  );
}
