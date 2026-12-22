import { name as wasmPackage, version as wasmVersion } from "@utexo/rgb-lib-wasm/package.json";
import { useNodeQuery } from "@/hooks/use-node-query";
import { useRgbL1Endpoints } from "@/hooks/use-rgb-l1-endpoints";
import { RGB_LN_PROXY_ENDPOINT } from "@/lib/config";
import { getConnectedRgbNodeInfo } from "@/lib/runtime/background-api-protocol";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { getAccountNetworkLabel, type WalletAccountNetwork } from "@/lib/wallet/networks";
import type { ReactNode } from "react";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-all text-xs text-foreground">{children}</dd>
    </div>
  );
}

// The connection forms retain the editable URL, including any credentials.
function endpointLabel(endpoint: string) {
  try {
    const url = new URL(endpoint);
    if (!["http:", "https:", "rpc:", "rpcs:"].includes(url.protocol))
      return "See connection settings";
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return "See connection settings";
  }
}

export function LocalValidationDetails({ network }: { network: WalletAccountNetwork }) {
  const settings = useRgbL1Endpoints(network);
  return (
    <div className="space-y-2">
      <p className="text-xs">
        This device checks the asset’s transfer history against its contract rules and Bitcoin
        anchors. The proxy delivers the consignment to the recipient.
      </p>
      <dl className="grid gap-2">
        <Field label="Wallet library">
          <code>
            {wasmPackage} {wasmVersion}
          </code>
        </Field>
        <Field label="Bitcoin network">{getAccountNetworkLabel(network, "RGB_L1")}</Field>
        {settings.data && (
          <>
            <Field label="Bitcoin indexer (Esplora)">
              <code>{endpointLabel(settings.data.indexer)}</code>
            </Field>
            <Field label="Consignment proxies">
              {settings.data.proxies.map((url, index) => (
                <code key={index} className="block">
                  {endpointLabel(url)}
                </code>
              ))}
            </Field>
          </>
        )}
      </dl>
      {settings.isLoading && (
        <p role="status" className="text-xs text-muted-foreground">
          Reading endpoint settings…
        </p>
      )}
      {settings.error && (
        <p role="alert" className="text-xs text-warning">
          Couldn’t read the saved endpoints.{" "}
          <button type="button" className="underline" onClick={() => void settings.refetch()}>
            Try again
          </button>
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        The wallet keeps contract histories and allocations on this device. Include the RGB wallet
        state in your backup.
      </p>
    </div>
  );
}

export function NodeValidationDetails({
  network,
  connected,
}: {
  network: WalletAccountNetwork;
  connected: boolean;
}) {
  const transport = useNodeQuery(async () => {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.SAVED_RGB_TRANSPORT);
    return stored[STORAGE_KEYS.SAVED_RGB_TRANSPORT] === "nwc" ? "nwc" : "http";
  });
  const info = useNodeQuery(getConnectedRgbNodeInfo, { enabled: connected });
  return (
    <div className="space-y-2">
      <p className="text-xs">
        Your RGB Lightning Node stores the contract history and validates consignments. This
        extension reads the assets and balances the node reports.
      </p>
      <dl className="grid gap-2">
        <Field label="Validation engine">RGB Lightning Node</Field>
        <Field label="Configured network">{getAccountNetworkLabel(network, "RGB")}</Field>
        {transport.data && (
          <Field label="Node connection">
            {transport.data === "nwc" ? "Nostr Wallet Connect" : "Direct HTTP API"}
          </Field>
        )}
        {transport.data === "nwc" && (
          <Field label="Default proxy for NWC receive invoices">
            <code>{endpointLabel(RGB_LN_PROXY_ENDPOINT)}</code>
          </Field>
        )}
        {info.data?.alias && <Field label="Node alias">{info.data.alias}</Field>}
        {info.data?.pubkey && (
          <Field label="Node public key">
            <code>{info.data.pubkey}</code>
          </Field>
        )}
        {info.data?.block_height != null && (
          <Field label="Node block height">{info.data.block_height}</Field>
        )}
        {info.data?.synced_to_chain != null && (
          <Field label="Bitcoin sync">{info.data.synced_to_chain ? "Synced" : "Syncing"}</Field>
        )}
      </dl>
      {(transport.error || info.error) && (
        <p role="alert" className="text-xs text-warning">
          Some node details are unavailable.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              if (transport.error) void transport.refetch();
              if (info.error) void info.refetch();
            }}
          >
            Try again
          </button>
        </p>
      )}
    </div>
  );
}
