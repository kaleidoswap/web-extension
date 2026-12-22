import { useState } from "react";
import { CopyIcon, RgbNetworkIcon } from "kaleido-ui";
import { rgbReceiveNetworkLabel } from "@/lib/transfers/rgb-receive-progress";

export function RgbAssetIdentity({
  assetId,
  network,
}: {
  assetId?: string | null;
  network: string;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  return (
    <div className="rounded-xl bg-white/5 p-3 space-y-2 text-xs" data-testid="rgb-asset-identity">
      <p className="flex items-center gap-2 text-white/80">
        <RgbNetworkIcon className="size-4" alt="" />
        RGB · {rgbReceiveNetworkLabel(network)}
      </p>
      {assetId ? (
        <>
          <p className="text-white/70">Contract ID · Verify this ID, not just the ticker.</p>
          <button
            type="button"
            aria-label="Copy RGB contract ID"
            className="flex w-full items-start gap-2 rounded-lg p-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            onClick={() => {
              void navigator.clipboard.writeText(assetId).then(
                () => {
                  setCopied(true);
                  setError(false);
                },
                () => setError(true),
              );
            }}
          >
            <span className="min-w-0 flex-1 break-all font-mono text-white/80">{assetId}</span>
            <CopyIcon copied={copied} />
          </button>
          <span role="status">
            {error ? "Could not copy. Select the ID above." : copied ? "Contract ID copied" : ""}
          </span>
        </>
      ) : (
        <p className="text-white/70">Any RGB asset</p>
      )}
    </div>
  );
}
